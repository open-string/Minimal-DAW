// The bundled "Sunday Sketch" session, generated offline with no third-party material.
// Generates the original Sunday Sketch audio/MIDI demo directly in Node.
import fs from 'node:fs';
import path from 'node:path';

const sr = 48000, bpm = 100, bars = 8, beat = 60 / bpm, length = bars * 4 * beat;
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 * 2 - 1; }; }
function wav(file, dur, synth) {
  const frames = Math.round(dur * sr);
  const buf = Buffer.alloc(44 + frames * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + frames * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    const v = Math.max(-0.98, Math.min(0.98, synth(i / sr)));
    const s = Math.round(v * 32767);
    buf.writeInt16LE(s, 44 + i * 4); buf.writeInt16LE(s, 46 + i * 4);
  }
  fs.writeFileSync(file, buf);
}
export function writeDemo(dir, { scored = false } = {}) {
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  const noise = rng(7);
  wav(path.join(dir, 'assets', 'Dusty Kit.wav'), beat * 8, (t) => {
    const b = t / beat;
    const kt = (b % 2) * beat;
    const kick = Math.sin(2 * Math.PI * (47 * kt + 28 * 0.023 * (1 - Math.exp(-kt / 0.023)))) * Math.exp(-kt * 15) * 0.43;
    const st = ((b - 1 + 2) % 2) * beat;
    const n = noise();
    const snare = (n * 0.75 + Math.sin(2 * Math.PI * 180 * st) * 0.25) * Math.exp(-st * 28) * 0.22;
    const ht = (b % 0.5) * beat;
    const hat = n * Math.exp(-ht * 115) * 0.065;
    return kick + snare + hat;
  });
  const air = rng(11);
  let water = 0;
  wav(path.join(dir, 'assets', 'Air Texture.wav'), beat * 16, (t) => {
    const phase = 2 * Math.PI * t;
    const swell = 0.5 - 0.5 * Math.cos(phase / (beat * 16));
    if (!scored) return (air() * 0.013 + Math.sin(phase * 392) * 0.012) * swell;
    // A low, gently beating open fifth under the water sound before the piano enters.
    water += 0.065 * (air() - water);
    const pad = Math.sin(phase * 196) + 0.65 * Math.sin(phase * 196.19) + 0.6 * Math.sin(phase * 293.665);
    return (water * 0.08 + pad * 0.024) * Math.sqrt(swell);
  });
  const lane = (id, type, name, gain = 0, pan = 0) => ({ id, type, name, gain, pan, muted: false, solo: false });
  const clip = (id, lane, type, name, dur, extra) => ({ id, lane, type, name, at: 0, dur, offset: 0, gain: 0, loop: false, fade_in: 0.005, fade_out: 0.06, ...extra });
  const note = (at, dur, key, velocity) => ({ at: +(at * beat).toFixed(4), dur: +(dur * beat).toFixed(4), key, velocity, channel: 0 });
  const chords = [], bass = [];
  if (scored) {
    // The birds cross the sun at bar 3. The boat reaches mid-frame at bar 5.
    const voicings = [[60, 67, 71, 76], [57, 64, 67, 72], [53, 60, 64, 69],
      [57, 64, 67, 72], [55, 62, 65, 71], [60, 64, 67, 74]];
    voicings.forEach((keys, i) => {
      const at = 8 + 4 * i;
      const roll = i < 2 ? 0.5 : 0.08;
      keys.forEach((key, j) => chords.push(note(at + j * roll, 3.7 - j * roll, key, 69 - j * 3)));
      if (i < 5) chords.push(note(at + 3, 0.8, [74, 71, 72, 76, 74][i], 50));
      if (i < 2) return;
      bass.push(note(at, i === 5 ? 3.6 : 1.4, keys[0] - 24, 83));
      if (i < 5) bass.push(note(at + 2.5, 0.85, keys[0] - 17, 68));
    });
  } else {
    const progression = [[60, 64, 67, 71], [57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 65]];
    for (let bar = 0; bar < 8; bar++) {
      const keys = progression[bar % 4];
      keys.forEach((k, j) => chords.push(note(bar * 4 + j * 0.055, 3.6, k, 75 - j * 4)));
      for (const b of [0, 1.5, 2.5]) bass.push(note(bar * 4 + b, 0.85, keys[0] - 24, 86));
    }
  }
  const project = {
    kind: 'minimal-daw', version: 1, name: 'Sunday Sketch', sr, bpm, beats_per_bar: 4, bars,
    lanes: [lane('a1', 'audio', 'Dusty Kit', -3), lane('m1', 'midi', 'Soft Keys', -2, -0.15), lane('m2', 'midi', 'Round Bass', -1), lane('a2', 'audio', 'Air & Texture', -9, 0.3)],
    regions: [
      clip('r1', 'a1', 'audio', 'Dusty Kit', scored ? 7.2 : length, { at: scored ? 9.6 : 0, loop: true, src: 'assets/Dusty Kit.wav', source_duration: beat * 8 }),
      clip('r2', 'm1', 'midi', 'Late morning chords', length, { notes: chords, instrument: 'soft-keys', source_duration: length, fade_out: scored ? 1.8 : 0.06 }),
      clip('r3', 'm2', 'midi', 'Round bass', length, { notes: bass, instrument: 'round-bass', source_duration: length, fade_out: scored ? 1.8 : 0.06 }),
      { ...clip('r4', 'a2', 'audio', 'Air & texture', length, { src: 'assets/Air Texture.wav', source_duration: beat * 16 }), loop: true },
    ],
    master: { gain: -3, normalize: false, target_lufs: -14, ceiling: scored ? -1.5 : -1 },
    loop: { enabled: false, start: 0, end: 16 },
  };
  fs.writeFileSync(path.join(dir, 'soundframes.json'), JSON.stringify(project, null, 2) + '\n');
  return path.join(dir, 'soundframes.json');
}
