//! Standard MIDI file import (SMF 0/1) and a deterministic local keys instrument.
use crate::model::*;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    path::Path,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Note {
    pub at: f64,
    pub dur: f64,
    pub key: u8,
    pub velocity: u8,
    pub channel: u8,
}
#[derive(Clone, Debug, Serialize)]
pub struct MidiInfo {
    pub notes: Vec<Note>,
    pub duration: f64,
    pub format: u16,
    pub tracks: u16,
    pub ppq: u16,
}
#[derive(Clone)]
enum Event {
    Tempo(u32),
    On(u8, u8, u8),
    Off(u8, u8),
    Pedal(u8, bool),
}
fn take<'a>(bytes: &'a [u8], pos: &mut usize, n: usize) -> Result<&'a [u8]> {
    let end = pos.checked_add(n).ok_or("MIDI length overflow")?;
    let out = bytes.get(*pos..end).ok_or("Truncated MIDI file")?;
    *pos = end;
    Ok(out)
}
fn vlq(bytes: &[u8], pos: &mut usize) -> Result<u32> {
    let mut value = 0u32;
    for _ in 0..4 {
        let byte = take(bytes, pos, 1)?[0];
        value = (value << 7) | u32::from(byte & 127);
        if byte & 128 == 0 {
            return Ok(value);
        }
    }
    Err("Invalid MIDI variable-length quantity".into())
}
pub fn parse(path: &Path) -> Result<MidiInfo> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("MIDI file exceeds 16 MB".into());
    }
    let mut pos = 0usize;
    if take(&bytes, &mut pos, 4)? != b"MThd" {
        return Err("Not a Standard MIDI File".into());
    }
    let header_len = u32::from_be_bytes(take(&bytes, &mut pos, 4)?.try_into().unwrap()) as usize;
    let header = take(&bytes, &mut pos, header_len)?;
    if header.len() < 6 {
        return Err("Invalid MIDI header".into());
    }
    let format = u16::from_be_bytes([header[0], header[1]]);
    let tracks = u16::from_be_bytes([header[2], header[3]]);
    let ppq = u16::from_be_bytes([header[4], header[5]]);
    if format > 1 || tracks == 0 || tracks > 256 || ppq == 0 || ppq & 0x8000 != 0 {
        return Err(
            "Supported MIDI: SMF 0/1, 1–256 tracks, PPQ timebase (SMPTE not supported)".into(),
        );
    }
    let mut events = Vec::<(u64, usize, Event)>::new();
    let mut last_tick = 0u64;
    for _ in 0..tracks {
        if take(&bytes, &mut pos, 4)? != b"MTrk" {
            return Err("Missing MIDI track chunk".into());
        }
        let size = u32::from_be_bytes(take(&bytes, &mut pos, 4)?.try_into().unwrap()) as usize;
        let data = take(&bytes, &mut pos, size)?;
        let mut p = 0;
        let mut tick = 0u64;
        let mut running = 0u8;
        while p < data.len() {
            tick = tick
                .checked_add(vlq(data, &mut p)? as u64)
                .ok_or("MIDI timestamp overflow")?;
            last_tick = last_tick.max(tick);
            let first = take(data, &mut p, 1)?[0];
            let status = if first < 128 {
                if running == 0 {
                    return Err("MIDI running status without a preceding channel message".into());
                }
                p -= 1;
                running
            } else {
                first
            };
            if status == 0xff {
                let meta = take(data, &mut p, 1)?[0];
                let length = vlq(data, &mut p)? as usize;
                let body = take(data, &mut p, length)?;
                if meta == 0x51 && body.len() == 3 {
                    let tempo = u32::from_be_bytes([0, body[0], body[1], body[2]]);
                    if tempo == 0 {
                        return Err("MIDI tempo must be positive".into());
                    }
                    events.push((tick, events.len(), Event::Tempo(tempo)));
                }
                if meta == 0x2f {
                    break;
                }
            } else if status == 0xf0 || status == 0xf7 {
                let n = vlq(data, &mut p)? as usize;
                take(data, &mut p, n)?;
                running = 0;
            } else if status < 0xf0 {
                running = status;
                let channel = status & 15;
                let kind = status >> 4;
                let length = if kind == 0xc || kind == 0xd { 1 } else { 2 };
                let body = take(data, &mut p, length)?;
                if body.iter().any(|b| *b >= 128) {
                    return Err("Invalid MIDI channel data".into());
                }
                let event = match kind {
                    0x9 if body[1] > 0 => Some(Event::On(channel, body[0], body[1])),
                    0x8 | 0x9 => Some(Event::Off(channel, body[0])),
                    0xb if body[0] == 64 => Some(Event::Pedal(channel, body[1] >= 64)),
                    _ => None,
                };
                if let Some(event) = event {
                    events.push((tick, events.len(), event));
                }
            } else {
                return Err("Unsupported MIDI system event".into());
            }
            if events.len() > 200000 {
                return Err("MIDI has too many events".into());
            }
        }
    }
    events.sort_by_key(|(tick, index, _)| (*tick, *index));
    let mut tempo = 500000u32;
    let mut tick = 0u64;
    let mut seconds = 0.0;
    let mut active: BTreeMap<(u8, u8), VecDeque<(f64, u8)>> = BTreeMap::new();
    let mut held = Vec::<(u8, u8, f64, u8)>::new();
    let mut sustain = [false; 16];
    let mut notes = vec![];
    for (event_tick, _, event) in events {
        seconds += (event_tick - tick) as f64 * tempo as f64 / (ppq as f64 * 1_000_000.0);
        tick = event_tick;
        if seconds > 14400.0 {
            return Err("MIDI duration exceeds 4 hours".into());
        }
        match event {
            Event::Tempo(value) => tempo = value,
            Event::On(ch, key, vel) => active
                .entry((ch, key))
                .or_default()
                .push_back((seconds, vel)),
            Event::Off(ch, key) => {
                if let Some((start, velocity)) =
                    active.get_mut(&(ch, key)).and_then(|q| q.pop_front())
                {
                    if sustain[ch as usize] {
                        held.push((ch, key, start, velocity));
                    } else {
                        notes.push(Note {
                            at: start,
                            dur: (seconds - start).max(0.001),
                            key,
                            velocity,
                            channel: ch,
                        });
                    }
                }
            }
            Event::Pedal(ch, down) => {
                sustain[ch as usize] = down;
                if !down {
                    held.retain(|(channel, key, start, velocity)| {
                        if *channel == ch {
                            notes.push(Note {
                                at: *start,
                                dur: (seconds - *start).max(0.001),
                                key: *key,
                                velocity: *velocity,
                                channel: ch,
                            });
                            false
                        } else {
                            true
                        }
                    });
                }
            }
        }
    }
    seconds += (last_tick - tick) as f64 * tempo as f64 / (ppq as f64 * 1_000_000.0);
    for ((ch, key), queue) in active {
        for (start, velocity) in queue {
            notes.push(Note {
                at: start,
                dur: (seconds - start).max(0.1),
                key,
                velocity,
                channel: ch,
            });
        }
    }
    for (ch, key, start, velocity) in held {
        notes.push(Note {
            at: start,
            dur: (seconds - start).max(0.1),
            key,
            velocity,
            channel: ch,
        });
    }
    notes.sort_by(|a, b| a.at.total_cmp(&b.at).then(a.key.cmp(&b.key)));
    if notes.is_empty() {
        return Err("MIDI contains no playable notes".into());
    }
    let duration = notes
        .iter()
        .map(|n| n.at + n.dur + 0.2)
        .fold(seconds, f64::max);
    Ok(MidiInfo {
        notes,
        duration,
        format,
        tracks,
        ppq,
    })
}
pub fn freeze_notes(
    root: &Path,
    notes: Vec<Note>,
    duration: f64,
    instrument: &str,
) -> Result<String> {
    let key = hash(&json!({"notes":notes,"duration":duration,"instrument":instrument,"version":2}));
    let relative = format!(".soundframes/sources/midi-{}.wav", &key[..24]);
    let mut notes = notes;
    notes.sort_by(|a, b| a.at.total_cmp(&b.at));
    let info = MidiInfo {
        notes,
        duration,
        format: 0,
        tracks: 1,
        ppq: 480,
    };
    let output = root.join(&relative);
    if output.is_file() {
        return Ok(relative);
    }
    fs::create_dir_all(root.join(".soundframes/sources")).map_err(|e| e.to_string())?;
    let temp = output.with_extension(format!("{}.wav", std::process::id()));
    let mut writer = hound::WavWriter::create(
        &temp,
        hound::WavSpec {
            channels: 2,
            sample_rate: 48000,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        },
    )
    .map_err(|e| e.to_string())?;
    let mut next = 0usize;
    let mut active = Vec::<&Note>::new();
    for sample in 0..(info.duration * 48000.0).ceil() as usize {
        let t = sample as f64 / 48000.0;
        while next < info.notes.len() && info.notes[next].at <= t {
            active.push(&info.notes[next]);
            next += 1;
        }
        active.retain(|n| t < n.at + n.dur + 0.2);
        if active.len() > 256 {
            return Err("MIDI polyphony exceeds 256 notes".into());
        }
        let mut left = 0.0;
        let mut right = 0.0;
        for note in &active {
            let dt = t - note.at;
            let freq = 440.0 * 2f64.powf((note.key as f64 - 69.0) / 12.0);
            let release = if dt > note.dur {
                ((note.dur + 0.2 - dt) / 0.2).max(0.0).powi(2)
            } else {
                1.0
            };
            let attack = if instrument == "warm-pad" {
                0.12
            } else {
                0.008
            };
            let decay = if instrument == "warm-pad" {
                0.22
            } else if instrument == "round-bass" {
                0.9
            } else {
                1.8
            };
            let env = (dt / attack).min(1.0)
                * (-dt * decay).exp()
                * release
                * (note.velocity as f64 / 127.0).powf(1.5)
                * 0.18;
            let phase = std::f64::consts::TAU * freq * dt;
            let value = match instrument {
                "round-bass" => phase.sin() + 0.12 * (phase * 2.0).sin(),
                "warm-pad" => {
                    phase.sin() * 0.7 + (phase * 1.003).sin() * 0.3 + (phase * 2.0).sin() * 0.15
                }
                _ => phase.sin() + 0.28 * (phase * 2.0).sin() + 0.10 * (phase * 3.0).sin(),
            } * env;
            let pan = (note.key as f64 - 60.0) / 80.0;
            left += value * (1.0 - pan).clamp(0.6, 1.4);
            right += value * (1.0 + pan).clamp(0.6, 1.4);
        }
        for v in [left, right] {
            writer
                .write_sample(v.tanh() as f32)
                .map_err(|e| e.to_string())?;
        }
    }
    writer.finalize().map_err(|e| e.to_string())?;
    fs::rename(temp, output).map_err(|e| e.to_string())?;
    Ok(relative)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_vlq_is_rejected() {
        let mut p = 0;
        assert!(vlq(&[255, 255, 255, 255, 0], &mut p).is_err());
    }
    #[test]
    fn truncated_chunk_is_rejected() {
        let mut p = 0;
        assert!(take(&[0], &mut p, 2).is_err());
    }
}
