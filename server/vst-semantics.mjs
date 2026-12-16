// Behavior is not part of the VST3 parameter contract. These explicit, versioned
// profiles were checked against opensound-engine c35e89e; unknown plugins stay unknown.
// Match class id + required parameter names, never infer note-off behavior from a name.
const profiles = [
  { cid: '4F70656E536F756E645469636B303031', name: 'OpenSound Tick', source: 'plugins/crates/os-tick/src/lib.rs',
    tags: ['sfx', 'tick', 'text', 'ui', 'click', '文字', '清脆'],
    trigger: { mode: 'one_shot', note_off: 'ignored', key: 'Pitch when Key From Note is on; otherwise preset pitch. Key and trigger count also vary the seed.', velocity: 'level via velocity curve' },
    roles: { preset: 'Base Preset', duration: 'Decay Scale', pitch: 'Tone Offset', key_follow: 'Key From Note', transient: 'Click Scale', noise: 'Noise', distortion: 'Grit', pan: 'Pan', seed: 'Seed' },
    guidance: ['Decay Scale multiplies the base preset decay; it is not seconds.', 'For bright text ticks retain the preset pitch by switching Key From Note off, or choose a high MIDI key.', 'Changing note duration will not shorten this one-shot. Probe the chosen preset and decay.'],
  },
  { cid: '4F70656E536F756E644D6F6E74616765', name: 'OpenSound Montage', source: 'plugins/crates/os-montage/src/lib.rs',
    tags: ['sfx', 'montage', 'text', 'tick', 'impact', 'whoosh', 'ball', '文字', '转场'],
    trigger: { mode: 'one_shot', note_off: 'ignored', key: 'Passed to the selected model for pitch/variation; choose Model to change sound family.', velocity: 'passed to the engine' },
    roles: { model: 'Model', duration: 'Duration', pitch: 'Tone', brightness: 'Brightness', noise: 'Noise', body: 'Body', width: 'Width', gain: 'Level', seed: 'Seed' },
    guidance: ['Duration is an engine time parameter in seconds; measure effective audible duration for the selected model.', 'Choose a factory preset or the enumerated Model first; then adjust duration and brightness.'],
  },
  { cid: '4F70656E536F756E6453756244726F70', name: 'OpenSound Sub Drop', source: 'plugins/crates/os-subdrop/src/lib.rs',
    tags: ['sfx', 'sub', 'drop', 'impact', 'bass', '低频', '落点'],
    trigger: { mode: 'one_shot', note_off: 'ignored', key: 'Key From Note on: start frequency follows MIDI, clamped to 50-500 Hz. Off: Start Freq controls frequency.', velocity: 'level via velocity curve' },
    roles: { pitch: 'Start Freq', key_follow: 'Key From Note', duration: 'Duration', sweep: 'Drop', curve: 'Curve', gain: 'Level', seed: 'Seed' },
    guidance: ['Disable Key From Note to set the start frequency directly.', 'A short MIDI note still plays the complete drop.'],
  },
  { cid: '4F70656E536F756E64466F6C65794B74', name: 'OpenSound Foley Kit', source: 'plugins/crates/os-foleykit/src/lib.rs',
    tags: ['sfx', 'foley', 'ui', 'tick', 'motion', '文字', '动效'],
    trigger: { mode: 'one_shot', note_off: 'ignored', key: 'Recipes wrap every sixteen keys from MIDI 60.', velocity: 'level and optional motion-speed modulation' },
    keymap: ['Pop In', 'Draw On', 'Count Tick', 'Count Ding', 'Bar Grow', 'Stagger Blip', 'Logo Converge', 'Logo Settle', 'Logo Shine', 'Keyword Pop', 'Phrase Swipe', 'Masked Reveal', 'Flip Card', 'Connect Zip', 'Connect Ding', 'Zoom Punch'].map((name, i) => ({ key: 60 + i, name })),
    roles: { size: 'Size', gain: 'Level', seed: 'Seed' },
    guidance: ['MIDI 62 selects Count Tick. The material and motion context shape the sound; key is recipe selection, not chromatic pitch.', 'Use the measured tail to place or shorten cues.'],
  },
];
export function sfxSemantics(config, parameters) {
  const p = profiles.find((p) => p.cid === config.cid.toUpperCase() && p.name === config.name);
  if (!p) return { known: false, tags: [], trigger: { mode: 'unknown', note_off: 'unknown' }, guidance: ['No verified behavior profile. Inspect parameters/presets and compare short/long MIDI probes before assuming envelope or key behavior.'] };
  const base = { ...p, known: true, schema_version: 1, provenance: { repository: 'opensound-engine', commit: 'c35e89e', source: p.source }, verification: 'source-reviewed profile; parameter names checked at describe time, not a binary version guarantee' };
  if (!parameters) return base;
  const roles = {}, missing = [];
  for (const [role, name] of Object.entries(p.roles)) {
    const matches = parameters.filter((x) => x.name === name);
    if (matches.length === 1) roles[role] = { id: matches[0].id, name }; else missing.push(name);
  }
  if (missing.length) return { known: false, tags: p.tags, missing_parameters: missing, guidance: ['Profile does not match this plugin build. Inspect parameters and probe its behavior.'] };
  return { ...base, roles };
}
