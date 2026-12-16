use crate::{midi, model::*};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::{BufReader, Write},
    path::{Path, PathBuf},
    process::Command,
};

pub struct ProjectLock(PathBuf);
impl ProjectLock {
    pub fn acquire(root: &Path) -> Result<Self> {
        let path = root.join(".soundframes/render.lock");
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        if path.exists() {
            let pid = fs::read_to_string(&path)
                .ok()
                .and_then(|s| s.parse::<i32>().ok())
                .unwrap_or(0);
            if pid > 0 && unsafe { libc::kill(pid, 0) } == 0 {
                return Err("Project audio is being prepared by another process".into());
            }
            fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| e.to_string())?;
        write!(f, "{}", std::process::id()).map_err(|e| e.to_string())?;
        Ok(Self(path))
    }
}
impl Drop for ProjectLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
pub fn spec() -> hound::WavSpec {
    hound::WavSpec {
        channels: 2,
        sample_rate: SR,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    }
}
pub fn writer(path: &Path) -> Result<hound::WavWriter<std::io::BufWriter<fs::File>>> {
    hound::WavWriter::create(path, spec()).map_err(|e| e.to_string())
}
pub fn media_info(path: &Path) -> Result<Value> {
    probe(path, false, false)
}
/// Only scan MP3 frames when importing a clip, never on every playback preparation.
pub fn audio_clip_info(path: &Path) -> Result<Value> {
    probe(path, false, true)
}

// Earlier FFmpeg versions include encoder delay and end padding in the MP3
// stream duration. At a bar boundary even one extra frame grows the session.
fn decoded_mp3_duration(path: &Path, rate: f64) -> Result<f64> {
    if rate <= 0. {
        return Err("Missing MP3 sample rate".into());
    }
    let frames = run(Command::new(tool("ffprobe"))
        .args([
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "frame=nb_samples",
            "-of",
            "csv=p=0",
        ])
        .arg(path))?;
    let samples: u64 = String::from_utf8_lossy(&frames.stdout)
        .lines()
        .filter_map(|line| line.split(',').next()?.parse::<u64>().ok())
        .sum();
    Ok(samples as f64 / rate)
}
/// Like `media_info` for a video file: the picture stream is required, sound is optional.
pub fn video_info(path: &Path) -> Result<Value> {
    probe(path, true, false)
}
fn probe(path: &Path, video: bool, importing_audio: bool) -> Result<Value> {
    let o = run(Command::new(tool("ffprobe"))
        .args([
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
        ])
        .arg(path))?;
    let p: Value = serde_json::from_slice(&o.stdout).map_err(|e| e.to_string())?;
    let streams = p["streams"].as_array().ok_or("No media streams")?;
    let picture = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1);
    if !video && picture.is_some() {
        return Err("Only audio files can be imported into this DAW".into());
    }
    if video && picture.is_none() {
        return Err("No video stream".into());
    }
    let a = streams.iter().find(|s| s["codec_type"] == "audio");
    let format_d = number(&p["format"]["duration"], 0.);
    let d = if video {
        let vd = picture.map(|s| number(&s["duration"], 0.)).unwrap_or(0.);
        if format_d > 0. { format_d } else { vd }
    } else {
        let stream = a.ok_or("No audio stream")?;
        let estimated = number(&stream["duration"], format_d);
        if importing_audio && stream["codec_name"] == "mp3" && estimated <= 3601. {
            decoded_mp3_duration(path, number(&stream["sample_rate"], 0.))?
        } else {
            estimated
        }
    };
    if d <= 0. || d > 3600. {
        return Err(if video {
            "Video must be between 0 and 3600 seconds".into()
        } else {
            "Audio must be between 0 and 3600 seconds".into()
        });
    }
    let (w, h) = picture
        .map(|s| {
            (
                s["width"].as_u64().unwrap_or(0),
                s["height"].as_u64().unwrap_or(0),
            )
        })
        .unwrap_or((0, 0));
    Ok(json!({
        "duration": d,
        "channels": a.map(|a| a["channels"].clone()).unwrap_or(json!(0)),
        "sample_rate": a.map(|a| a["sample_rate"].clone()).unwrap_or(json!(0)),
        "has_audio": a.is_some(),
        "width": w,
        "height": h
    }))
}
/// Copy a video into the project and demux its sound into a 48 kHz stereo WAV beside it
/// (silence when the file has no audio stream) plus a small poster frame. Returns the
/// relative `video`, `src` and `poster` paths for the region.
pub fn import_video(root: &Path, src: &Path, info: &Value) -> Result<Value> {
    let video = import_asset(root, src)?;
    let stem = video
        .rsplit_once('.')
        .map(|(s, _)| s.to_string())
        .unwrap_or(video.clone());
    let wav_rel = format!("{stem}.sound.wav");
    let wav = root.join(&wav_rel);
    if !wav.is_file() {
        let temp = wav.with_extension("part.wav");
        let mut c = Command::new(tool("ffmpeg"));
        c.args(["-v", "error", "-y"]);
        if info["has_audio"] == true {
            c.arg("-i").arg(src).args([
                "-map",
                "0:a:0",
                "-vn",
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "pcm_f32le",
            ]);
        } else {
            let dur = number(&info["duration"], 1.);
            c.args(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t"])
                .arg(format!("{dur:.3}"))
                .args(["-c:a", "pcm_f32le"]);
        }
        run(c.arg(&temp))?;
        fs::rename(temp, &wav).map_err(|e| e.to_string())?;
    }
    let poster_rel = format!("{stem}.poster.jpg");
    let poster = root.join(&poster_rel);
    if !poster.is_file() {
        let at = (number(&info["duration"], 1.) * 0.1).min(1.0);
        let temp = poster.with_extension("part.jpg");
        if run(Command::new(tool("ffmpeg"))
            .args(["-v", "error", "-y", "-ss"])
            .arg(format!("{at:.3}"))
            .arg("-i")
            .arg(src)
            .args(["-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "4"])
            .arg(&temp))
        .is_ok()
        {
            fs::rename(temp, &poster).map_err(|e| e.to_string())?;
        }
    }
    Ok(json!({
        "video": video,
        "src": wav_rel,
        "poster": if poster.is_file() { json!(poster_rel) } else { Value::Null }
    }))
}
fn source(root: &Path, r: &Value) -> Result<PathBuf> {
    if r["type"] == "midi" {
        let notes: Vec<midi::Note> =
            serde_json::from_value(r["notes"].clone()).map_err(|e| e.to_string())?;
        let length = notes.iter().map(|n| n.at + n.dur).fold(
            number(&r["source_duration"], number(&r["dur"], 1.)),
            f64::max,
        );
        let s = midi::freeze_notes(
            root,
            notes,
            length,
            r["instrument"].as_str().unwrap_or("soft-keys"),
        )?;
        return Ok(root.join(s));
    }
    let src = resolve(root, r["src"].as_str().ok_or("Audio source missing")?);
    media_info(&src)?;
    let out = root.join(format!(
        ".soundframes/sources/audio-{}.wav",
        &hash_file(&src)?[..24]
    ));
    if !out.is_file() {
        fs::create_dir_all(out.parent().unwrap()).map_err(|e| e.to_string())?;
        let temp = out.with_extension("part.wav");
        run(Command::new(tool("ffmpeg"))
            .args(["-v", "error", "-y", "-i"])
            .arg(&src)
            .args([
                "-map",
                "0:a:0",
                "-vn",
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "pcm_f32le",
            ])
            .arg(&temp))?;
        fs::rename(temp, &out).map_err(|e| e.to_string())?;
    }
    Ok(out)
}
fn prepare_region(root: &Path, r: &Value) -> Result<Value> {
    let src = source(root, r)?;
    let key = hash(
        &json!({"source":hash_file(&src)?,"dur":r["dur"],"offset":r["offset"],"loop":r["loop"],"gain":r["gain"],"fade_in":r["fade_in"],"fade_out":r["fade_out"],"version":2}),
    );
    let file = root.join(format!(".soundframes/clips/{key}.wav"));
    let peaks_path = file.with_extension("peaks.json");
    if !file.is_file() || !peaks_path.is_file() {
        fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
        let mut input = hound::WavReader::open(&src).map_err(|e| e.to_string())?;
        let frames = input.duration() as usize;
        let offset = (number(&r["offset"], 0.) * SR as f64).round() as usize;
        if offset >= frames && frames > 0 && r["type"] != "midi" {
            return Err(format!("{}: source offset lies after the audio", r["name"]));
        }
        let start = offset.min(frames);
        input.seek(start as u32).map_err(|e| e.to_string())?;
        let count = (number(&r["dur"], 1.) * SR as f64).round() as usize;
        let fi = number(&r["fade_in"], 0.005) * SR as f64;
        let fo = number(&r["fade_out"], 0.01) * SR as f64;
        let gain = 10f64.powf(number(&r["gain"], 0.) / 20.);
        let temp = file.with_extension("part.wav");
        let mut w = writer(&temp)?;
        let mut peaks = vec![0f32; 1024];
        let mut pos = start;
        for f in 0..count {
            if pos >= frames && r["loop"] == true && start < frames {
                input.seek(start as u32).map_err(|e| e.to_string())?;
                pos = start;
            }
            let env = (if fi > 0. { (f as f64 / fi).min(1.) } else { 1. })
                * (if fo > 0. {
                    ((count - f) as f64 / fo).min(1.)
                } else {
                    1.
                });
            for _ in 0..2 {
                let sample = if pos < frames {
                    input
                        .samples::<f32>()
                        .next()
                        .transpose()
                        .map_err(|e| e.to_string())?
                        .unwrap_or(0.)
                } else {
                    0.
                };
                let v = (sample as f64 * gain * env) as f32;
                peaks[(f * 1024 / count.max(1)).min(1023)] =
                    peaks[(f * 1024 / count.max(1)).min(1023)].max(v.abs());
                w.write_sample(v).map_err(|e| e.to_string())?;
            }
            pos += 1;
        }
        w.finalize().map_err(|e| e.to_string())?;
        fs::rename(temp, &file).map_err(|e| e.to_string())?;
        write_json(&peaks_path, &json!(peaks))?;
    }
    let peaks: Value = serde_json::from_slice(&fs::read(peaks_path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    Ok(json!({"id":r["id"],"lane":r["lane"],"at":r["at"],"dur":r["dur"],"file":file,"peaks":peaks}))
}
pub fn prepare(p: &Value, root: &Path) -> Result<Value> {
    validate(p)?;
    let _lock = ProjectLock::acquire(root)?;
    let items = p["regions"].as_array().unwrap();
    let mut clips = vec![];
    for (i, r) in items.iter().enumerate() {
        eprintln!(
            "progress:{:.3}:Preparing {}",
            i as f64 / items.len().max(1) as f64,
            r["name"]
        );
        clips.push(prepare_region(root, r)?);
    }
    eprintln!("progress:1:Ready");
    Ok(
        json!({"clips":clips,"duration":duration(p),"sample_rate":SR,"project_hash":project_hash(p,root)?}),
    )
}
pub fn project_hash(p: &Value, root: &Path) -> Result<String> {
    let mut content = vec![hash(p), env!("CARGO_PKG_VERSION").into()];
    for r in p["regions"].as_array().unwrap() {
        if let Some(s) = r["src"].as_str() {
            content.push(hash_file(&resolve(root, s))?);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        content.push(hash_file(&exe)?);
    }
    let mut vst = false;
    for lane in p["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .chain(std::iter::once(&p["master"]))
    {
        for plugin in lane["plugins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["bypass"] != true)
        {
            vst = true;
            let bundle = Path::new(plugin["path"].as_str().unwrap());
            if !bundle.is_dir() {
                return Err(format!("Missing VST3 plugin: {}", bundle.display()));
            }
            let info = bundle.join("Contents/Info.plist");
            if info.is_file() {
                content.push(hash_file(&info)?);
            }
            let mut files = fs::read_dir(bundle.join("Contents/MacOS"))
                .map_err(|e| e.to_string())?
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.is_file())
                .collect::<Vec<_>>();
            files.sort();
            for file in files {
                content.push(hash_file(&file)?);
            }
        }
    }
    if vst {
        let helper = std::env::var_os("SOUNDFRAMES_HOST")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                std::env::current_exe()
                    .unwrap()
                    .with_file_name("soundframes-host")
            });
        if helper.is_file() {
            content.push(hash_file(&helper)?);
        }
        if let Some(dir) = helper.parent() {
            for bridge in [
                dir.join("../Frameworks/libSoundFramesVST.dylib"),
                dir.join("vst-build/libSoundFramesVST.dylib"),
            ] {
                if bridge.is_file() {
                    content.push(hash_file(&bridge)?);
                    break;
                }
            }
        }
    }
    Ok(hash(&json!(content)))
}
pub fn pan_gains(pan: f64) -> (f32, f32) {
    ((1. - pan.max(0.)) as f32, (1. + pan.min(0.)) as f32)
}
struct Voice {
    start: usize,
    end: usize,
    lane: usize,
    reader: hound::WavReader<BufReader<fs::File>>,
}
// A project can refer to a stem from a previous render. Check the whole
// destination set before replacing even the first file of the new export.
fn check_destinations(p: &Value, root: &Path, output: &Path, stems: bool) -> Result<()> {
    if !output
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("wav"))
    {
        return Err("Mixdown output must be WAV".into());
    }
    let sources: HashSet<_> = p["regions"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|r| ["src", "video", "poster"].map(|field| r[field].as_str()))
        .flatten()
        .filter_map(|s| fs::canonicalize(resolve(root, s)).ok())
        .collect();
    let check = |path: &Path| -> Result<()> {
        match fs::canonicalize(path) {
            Ok(real) if sources.contains(&real) => Err(format!(
                "Cannot overwrite an imported source: {}",
                path.display()
            )),
            Ok(real) if !real.is_file() => Err(format!("Not a file: {}", path.display())),
            Ok(_) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("{}: {e}", path.display())),
        }
    };
    check(output)?;
    check(&output.with_extension("wav.soundframes.json"))?;
    if stems {
        let folder = output.with_extension("stems");
        check(&folder.join("manifest.json"))?;
        // The native host and Rust renderer both write mix-float.wav next
        // to <lane-id>.wav. Keep filenames distinct on case-insensitive disks.
        let mut ids = HashSet::from([String::from("mix-float")]);
        for lane in p["lanes"].as_array().unwrap() {
            let id = lane["id"].as_str().unwrap();
            if !ids.insert(id.to_ascii_lowercase()) {
                return Err(format!(
                    "Stem filename conflict: {id}.wav. Change the lane ID or export without stems."
                ));
            }
            check(&folder.join(format!("{id}.wav")))?;
        }
    }
    Ok(())
}
pub fn render(p: &Value, root: &Path, output: &Path, stems: bool) -> Result<Value> {
    validate(p)?;
    check_destinations(p, root, output, stems)?;
    let plan = prepare(p, root)?;
    let _lock = ProjectLock::acquire(root)?;
    let lanes = p["lanes"].as_array().unwrap();
    let frames = (duration(p) * SR as f64).round() as usize;
    let hash = project_hash(p, root)?;
    let cache = root.join(format!(".soundframes/mixes/{hash}"));
    fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let raw = cache.join("mix-float.wav");
    let mut peak = 0f32;
    let has_plugins = lanes.iter().chain(std::iter::once(&p["master"])).any(|l| {
        l["plugins"]
            .as_array()
            .is_some_and(|ps| ps.iter().any(|p| p["bypass"] != true))
    });
    if has_plugins {
        let helper = std::env::var_os("SOUNDFRAMES_HOST")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                std::env::current_exe()
                    .unwrap()
                    .with_file_name("soundframes-host")
            });
        if !helper.is_file() {
            return Err("VST3 export requires the bundled soundframes-host helper; set SOUNDFRAMES_HOST for CLI development".into());
        }
        let snapshot = cache.join("host-project.json");
        let plan_path = cache.join("host-plan.json");
        let result_path = cache.join("host-result.json");
        write_json(&snapshot, p)?;
        write_json(&plan_path, &plan)?;
        let mut command = Command::new(helper);
        command
            .arg("--render")
            .arg(&snapshot)
            .arg("--plan")
            .arg(&plan_path)
            .arg("--cache")
            .arg(&cache)
            .arg("--result")
            .arg(&result_path);
        if stems {
            command.arg("--stems");
        }
        run(&mut command)?;
        let rendered: Value =
            serde_json::from_slice(&fs::read(&result_path).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        if rendered["frames"].as_u64() != Some(frames as u64) {
            return Err("VST3 render returned an incomplete mix".into());
        }
        peak = number(&rendered["peak"], 0.) as f32;
        let file = hound::WavReader::open(&raw).map_err(|e| e.to_string())?;
        if file.duration() != frames as u32 || file.spec() != spec() {
            return Err("VST3 mix has an invalid audio format".into());
        }
    } else {
        let mut voices = vec![];
        for clip in plan["clips"].as_array().unwrap() {
            let l = lanes.iter().position(|l| l["id"] == clip["lane"]).unwrap();
            let start = (number(&clip["at"], 0.) * SR as f64).round() as usize;
            let reader = hound::WavReader::open(clip["file"].as_str().unwrap())
                .map_err(|e| e.to_string())?;
            voices.push(Voice {
                start,
                end: start + reader.duration() as usize,
                lane: l,
                reader,
            });
        }
        let mut master = writer(&raw)?;
        let mut tracks = if stems {
            lanes
                .iter()
                .map(|l| writer(&cache.join(format!("{}.wav", l["id"].as_str().unwrap()))))
                .collect::<Result<Vec<_>>>()?
        } else {
            vec![]
        };
        let master_gain = 10f32.powf(number(&p["master"]["gain"], -3.) as f32 / 20.);
        for base in (0..frames).step_by(256) {
            let n = 256.min(frames - base);
            let mut lane_buffers = vec![vec![0f32; n * 2]; lanes.len()];
            for v in &mut voices {
                let from = base.max(v.start);
                let to = (base + n).min(v.end);
                if to <= from {
                    continue;
                }
                for f in from..to {
                    for ch in 0..2 {
                        lane_buffers[v.lane][(f - base) * 2 + ch] += v
                            .reader
                            .samples::<f32>()
                            .next()
                            .transpose()
                            .map_err(|e| e.to_string())?
                            .unwrap_or(0.);
                    }
                }
            }
            let mut mix = vec![0f32; n * 2];
            for (li, l) in lanes.iter().enumerate() {
                let gain = if audible(p, l) {
                    10f32.powf(number(&l["gain"], 0.) as f32 / 20.)
                } else {
                    0.
                };
                let (left, right) = pan_gains(number(&l["pan"], 0.));
                for f in 0..n {
                    for (ch, pan) in [(0, left), (1, right)] {
                        let sample = lane_buffers[li][f * 2 + ch] * gain * pan;
                        mix[f * 2 + ch] += sample;
                        if stems {
                            tracks[li].write_sample(sample).map_err(|e| e.to_string())?;
                        }
                    }
                }
            }
            for sample in mix {
                let v = sample * master_gain;
                peak = peak.max(v.abs());
                master.write_sample(v).map_err(|e| e.to_string())?;
            }
            if base % (SR as usize) == 0 {
                eprintln!(
                    "progress:{:.3}:Mixing audio",
                    0.3 + 0.6 * base as f64 / frames.max(1) as f64
                );
            }
        }
        master.finalize().map_err(|e| e.to_string())?;
        for w in tracks {
            w.finalize().map_err(|e| e.to_string())?;
        }
    }
    let normalized = p["master"]["normalize"] == true;
    // Dots are not valid in lane IDs, so a lane called "mix" keeps its float stem.
    let final_cache = cache.join("mix.final.wav");
    let mut cmd = Command::new(tool("ffmpeg"));
    cmd.args(["-v", "error", "-y", "-i"]).arg(&raw);
    if normalized {
        let measure = loudness(
            &raw,
            number(&p["master"]["target_lufs"], -14.),
            number(&p["master"]["ceiling"], -1.),
        )?;
        if measure["input_i"]
            .as_str()
            .is_some_and(|s| s.parse::<f64>().is_ok_and(|n| n.is_finite()))
        {
            let filter = format!(
                "loudnorm=I={}:TP={}:LRA=11:measured_I={}:measured_TP={}:measured_LRA={}:measured_thresh={}:offset={}:linear=true:print_format=json",
                p["master"]["target_lufs"],
                p["master"]["ceiling"],
                measure["input_i"].as_str().unwrap_or("-14"),
                measure["input_tp"].as_str().unwrap_or("-1"),
                measure["input_lra"].as_str().unwrap_or("0"),
                measure["input_thresh"].as_str().unwrap_or("-24"),
                measure["target_offset"].as_str().unwrap_or("0")
            );
            cmd.arg("-af").arg(filter);
        }
    }
    cmd.args([
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "pcm_s24le",
        "-map_metadata",
        "-1",
        "-fflags",
        "+bitexact",
    ])
    .arg(&final_cache);
    run(&mut cmd)?;
    let analysis = analyze(&final_cache)?;
    let mut stem_files = vec![];
    if stems {
        let folder = output.with_extension("stems");
        for l in lanes {
            let name = format!("{}.wav", l["id"].as_str().unwrap());
            let dest = folder.join(&name);
            atomic_copy(&cache.join(name), &dest)?;
            stem_files.push(json!({"lane":l["id"],"name":l["name"],"file":dest}));
        }
        write_json(
            &folder.join("manifest.json"),
            &json!({"sample_rate":SR,"format":"stereo float32","processing":"post lane gain/pan/mute/solo, pre master","stems":stem_files}),
        )?;
    }
    atomic_copy(&final_cache, output)?;
    let result = json!({"output":output,"frames":frames,"duration":duration(p),"sample_rate":SR,"bits":24,"channels":2,"hash":hash,"audio_hash":hash_file(output)?,"pre_export_peak_dbfs":if peak>0.{json!(20.*peak.log10())}else{Value::Null},"normalized":normalized,"analysis":analysis,"stems":stem_files});
    write_json(&output.with_extension("wav.soundframes.json"), &result)?;
    eprintln!("progress:1:Export complete");
    Ok(result)
}
pub fn loudness(path: &Path, target: f64, ceiling: f64) -> Result<Value> {
    let o = Command::new(tool("ffmpeg"))
        .args(["-hide_banner", "-i"])
        .arg(path)
        .arg("-af")
        .arg(format!(
            "loudnorm=I={target}:TP={ceiling}:LRA=11:print_format=json"
        ))
        .args(["-f", "null", "-"])
        .output()
        .map_err(|e| e.to_string())?;
    if !o.status.success() {
        return Err(String::from_utf8_lossy(&o.stderr).into());
    }
    let text = String::from_utf8_lossy(&o.stderr);
    let a = text.rfind('{').ok_or("No loudness measurement")?;
    let b = text.rfind('}').ok_or("Incomplete loudness measurement")?;
    serde_json::from_str(&text[a..=b]).map_err(|e| e.to_string())
}
pub fn analyze(path: &Path) -> Result<Value> {
    let m = loudness(path, -14., -1.)?;
    let finite = |k: &str| {
        m[k].as_str()
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .map(|v| json!(v))
            .unwrap_or(Value::Null)
    };
    Ok(
        json!({"lufs":finite("input_i"),"true_peak":finite("input_tp"),"lra":finite("input_lra"),"media":media_info(path)?}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stereo_balance() {
        assert_eq!(pan_gains(-1.), (1., 0.));
        assert_eq!(pan_gains(0.), (1., 1.));
        assert_eq!(pan_gains(1.), (0., 1.));
    }
}
