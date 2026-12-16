// Agent control uses the plugin's controller and DSP, never reimplements its synthesis.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR, writeJSON, readJSON } from './util.mjs';
import { EngineError } from './engine.mjs';
import { runHost, hostCapabilities } from './vst.mjs';
import { validate } from './schema.mjs';
import { sfxSemantics } from './vst-semantics.mjs';

const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const string = { type: 'string', minLength: 1 };
const number = { type: 'number' };
const parameterId = { type: 'integer', minimum: 0, maximum: 4294967295 };
export const parameterEditsSchema = { type: 'array', minItems: 1, maxItems: 256, items: { anyOf: [
  object({ id: parameterId, plain: number }, ['id', 'plain']),
  object({ id: parameterId, normalized: { ...number, minimum: 0, maximum: 1 } }, ['id', 'normalized']),
  object({ id: parameterId, text: { ...string, maxLength: 127 } }, ['id', 'text']),
] } };
const target = { id: { ...string, description: 'Saved plugin instance id; choose exactly one of id and instrument' }, instrument: { ...string, description: 'Scanned VST3 descriptor id, from daw_vst_library' }, preset: { ...string, description: 'Optional listed preset file or id; used only in the isolated instance' } };
export const describeSchema = object(target);
export const parametersSchema = object({ id: string, parameters: parameterEditsSchema, dry_run: { type: 'boolean' } }, ['id', 'parameters']);
export const probeSchema = object({ ...target, parameters: parameterEditsSchema,
  bpm: { ...number, minimum: 30, maximum: 300, description: 'Host tempo; defaults to open project tempo or 120' },
  duration: { ...number, minimum: .05, maximum: 20, description: 'Render window in seconds including tail, default 2. No normalization.' },
  notes: { type: 'array', minItems: 1, maxItems: 128, items: object({
    at: { ...number, minimum: 0 }, dur: { ...number, exclusiveMinimum: 0 },
    key: { type: 'integer', minimum: 0, maximum: 127 }, velocity: { type: 'integer', minimum: 1, maximum: 127 }, channel: { type: 'integer', minimum: 0, maximum: 15 },
  }, ['at', 'dur', 'key']) },
}, ['notes']);

function resolveTarget(session, a) {
  if (!!a.id === !!a.instrument) throw new EngineError('Choose exactly one of id and instrument', { code: 'INVALID_TARGET' });
  let config;
  if (a.id) { config = session.findPlugin(a.id)?.config; if (!config) throw new EngineError('Unknown plugin instance'); }
  else {
    const d = session.library.find((p) => `${p.path}:${p.cid}` === a.instrument);
    if (!d) throw new EngineError('Unknown VST3 descriptor; use daw_vst_library');
    config = session.presetConfig(d);
  }
  if (a.preset) config = { ...config, ...session.presetConfig(session.pluginDescriptor(config), a.preset), id: config.id };
  return structuredClone(config);
}

async function inspect(config, parameters) {
  if (!(await hostCapabilities()).parameters) throw new EngineError('Rebuild the native host with scripts/install-web.sh for parameter control', { code: 'HOST_CAPABILITY_MISSING' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-parameters-'));
  try {
    writeJSON(path.join(dir, 'plugin.json'), { ...config, parameterEdits: parameters });
    await controlHost(['--inspect', path.join(dir, 'plugin.json'), '--result', path.join(dir, 'result.json')]);
    const result = readJSON(path.join(dir, 'result.json'));
    if (!Array.isArray(result?.parameters) || !result.state) throw new EngineError('Host returned invalid parameter result');
    return result;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function controlHost(args, options) {
  try { await runHost(args, options); }
  catch (e) { throw new EngineError(e.message, { code: 'VST_CONTROL_FAILED' }); }
}

function publicDescription(session, config, report) {
  const { state, ...value } = report; // Opaque native state stays internal, never ask an agent to edit base64.
  return { ...value, plugin: { id: config.id, name: config.name, cid: config.cid, instrument: config.instrument },
    revision: session.revision, state_scope: 'persisted project state or isolated preset/default',
    editor_open: !!session.editors?.has(config.id), semantics: sfxSemantics(config, report.parameters),
    presets: session.soundList().sounds[`${config.path}:${config.cid}`] || [],
    limits: ['Only parameters published by the VST3 controller are accessible.', 'automatable describes plugin capability; this API sets static state, not timeline automation.', 'Display text parsing is plugin-defined; prefer plain numbers and enumerated options.'],
  };
}
export async function describeVst(session, args) {
  validate(describeSchema, args); const a = args, config = resolveTarget(session, a);
  return publicDescription(session, config, await inspect(config));
}
export async function setVstParameters(session, args) {
  validate(parametersSchema, args); const a = args, config = resolveTarget(session, { id: a.id });
  if (session.editors?.has(a.id)) throw new EngineError('Close the plugin editor to save its edits before changing parameters', { code: 'EDITOR_OPEN' });
  const result = await inspect(config, a.parameters);
  // Also instantiate the resulting saved state: verify round-trip values, not just setter acknowledgement.
  const restored = await inspect({ ...config, state: result.state });
  for (const change of result.changes) {
    const actual = restored.parameters.find((p) => p.id === change.id)?.current;
    if (!actual || Math.abs(actual.normalized - change.after.normalized) > 1e-5) throw new EngineError('Plugin did not persist parameter changes', { code: 'STATE_ROUNDTRIP_FAILED' });
    change.after = actual;
  }
  if (!a.dry_run) await session.storePluginState(a.id, result.state);
  return { id: a.id, dry_run: !!a.dry_run, applied: !a.dry_run, revision: session.revision, changes: result.changes, parameters: restored.parameters };
}

// 2048-point Hann-window power spectrum. Sum channel powers to avoid stereo phase cancellation.
function spectrum(samples, offset, stride, size = 2048) {
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let k = 0; k < size; k++) re[k] = (samples[offset + k * stride] || 0) * (.5 - .5 * Math.cos(2 * Math.PI * k / (size - 1)));
  for (let i = 1, j = 0; i < size; i++) { let bit = size >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) [re[i], re[j]] = [re[j], re[i]]; }
  for (let len = 2; len <= size; len <<= 1) for (let i = 0; i < size; i += len) for (let j = 0; j < len / 2; j++) {
    const angle = -2 * Math.PI * j / len, c = Math.cos(angle), s = Math.sin(angle), a = i + j, b = a + len / 2;
    const r = re[b] * c - im[b] * s, v = re[b] * s + im[b] * c;
    re[b] = re[a] - r; im[b] = im[a] - v; re[a] += r; im[a] += v;
  }
  return re.slice(0, size / 2 + 1).map((r, k) => r * r + im[k] * im[k]);
}
export function measureProbe(pcm, sampleRate = 48000) {
  if (!pcm.length || pcm.length % 8) throw new EngineError('Invalid stereo float32 probe data');
  const frames = pcm.length / 8, samples = new Float32Array(frames * 2);
  let peak = 0, peakFrame = 0, energy = 0, clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = pcm.readFloatLE(i * 4); if (!Number.isFinite(v)) throw new EngineError('Non-finite probe output'); samples[i] = v;
    const a = Math.abs(v); if (a > peak) { peak = a; peakFrame = i >> 1; } energy += v * v; if (a >= 1) clipped++;
  }
  const threshold = Math.max(1e-6, peak * .001);
  let first = -1, last = -1;
  for (let i = 0; i < frames; i++) if (Math.max(Math.abs(samples[i * 2]), Math.abs(samples[i * 2 + 1])) >= threshold) { if (first < 0) first = i; last = i; }
  let total = 0, weighted = 0, high = 0;
  // Include leading padding so an onset at frame zero receives a complete analysis window.
  for (let offset = -1024; offset < frames; offset += 1024) for (let channel = 0; channel < 2; channel++) {
    const powers = spectrum(samples, offset * 2 + channel, 2);
    for (let k = 1; k < powers.length; k++) { const hz = k * sampleRate / 2048, p = powers[k]; total += p; weighted += p * hz; if (hz >= 4000) high += p; }
  }
  const db = (a) => a > 0 ? 20 * Math.log10(a) : null;
  return { sample_rate: sampleRate, channels: 2, frames, duration_s: frames / sampleRate,
    silent: first < 0, onset_s: first < 0 ? null : first / sampleRate, peak_time_s: peak ? peakFrame / sampleRate : null,
    last_active_s: last < 0 ? null : last / sampleRate, effective_duration_s: first < 0 ? 0 : (last - first + 1) / sampleRate,
    tail_may_be_truncated: last >= frames - Math.min(960, frames),
    sample_peak_dbfs: db(peak), rms_dbfs: db(Math.sqrt(energy / samples.length)), clipped_samples: clipped,
    spectral_centroid_hz: total ? weighted / total : null, energy_above_4khz_ratio: total ? high / total : null,
    method: { activity_threshold_dbfs: db(threshold), activity: 'sample amplitude >= max(-120 dBFS, peak - 60 dB)', spectrum: '2048 Hann, 1024 hop, stereo power sum, DC excluded', peak: 'sample peak, not true peak; no LUFS claim' },
  };
}
export async function probeVst(session, args) {
  validate(probeSchema, args); const a = args, config = resolveTarget(session, a), duration = a.duration ?? 2;
  if (!config.instrument) throw new EngineError('Probe currently supports MIDI instruments; audio-input effects require a source clip');
  if (a.notes.some((n) => n.at + n.dur > duration)) throw new EngineError('Probe notes must end within duration');
  if (!(await hostCapabilities()).probe) throw new EngineError('Rebuild the native host for VST probe', { code: 'HOST_CAPABILITY_MISSING' });
  const root = path.join(CONFIG_DIR, 'sfx-probes'); fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'probe-'));
  try {
    const bpm = a.bpm ?? session.project?.bpm ?? 120;
    const request = { ...config, parameterEdits: a.parameters, notes: a.notes, duration, bpm };
    writeJSON(path.join(dir, 'plugin.json'), request);
    await controlHost(['--probe', path.join(dir, 'plugin.json'), '--result', path.join(dir, 'result.json')], { timeout: 60000 });
    const report = readJSON(path.join(dir, 'result.json'));
    const metrics = measureProbe(fs.readFileSync(path.join(dir, 'probe.f32')));
    if (metrics.frames !== Math.round(duration * 48000)) throw new EngineError('Probe frame count mismatch');
    fs.unlinkSync(path.join(dir, 'probe.f32'));
    const result = { ...publicDescription(session, config, report), metrics, notes: a.notes, bpm, project_modified: false,
      scope: 'isolated instrument only; excludes track effects, faders and master', manifest: path.join(dir, 'recipe.json') };
    writeJSON(result.manifest, { plugin: { ...config, state: report.state }, parameters: a.parameters || [], notes: a.notes, duration, bpm, metrics });
    return result;
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
}
