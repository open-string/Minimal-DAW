// Routes live notes (musical typing, MIDI devices, piano-roll previews) to the selected instrument
// track and the recorder. Built-in instruments play in the browser; a track whose instrument is a VST3
// is auditioned through the native helper (`/api/live/note`) when the host supports it, and falls back
// to the browser voice for 30 s after a helper error.
import { S, bus, lane, lanes, laneInstrument, builtinInstrument } from './state.js';
import { engine } from './audio.js';
import { act } from './api.js';
import { toast } from './ui.js';
import { t } from './i18n.js';

const failedUntil = new Map(); // laneId -> time until which the browser voice substitutes
const hostHeld = new Map();    // key -> laneId of the helper that holds it
const pressed = new Map();     // press identity survives asynchronous audio initialization
const pedal = new Set();       // keys released while sustain is down (helper has no pedal)
let sustainOn = false;

/** Active effects on a track (they only sound natively: the browser voice cannot be routed through VST3). */
export function activeEffects(l) { return (l?.plugins || []).filter((p) => !p.instrument && !p.bypass); }
/** A track is auditioned through the native helper when it has a VST3 instrument, or effects the helper can chain behind the built-in voice. */
export function viaHost(l) {
  if (!l || !S.vstLive || (failedUntil.get(l.id) || 0) >= Date.now()) return false;
  return !!(laneInstrument(l) || (S.vstChain && activeEffects(l).length));
}
export function liveTarget() {
  const sel = lane(S.sel.lane);
  const l = sel?.type === 'midi' ? sel : lanes().find((x) => x.type === 'midi') || null;
  if (!l) return { lane: null, instrument: 'soft-keys', label: t('没有乐器轨：用内置音色试听'), vst: null, host: false };
  const vst = laneInstrument(l);
  const host = viaHost(l);
  const fx = activeEffects(l).length;
  const chain = fx ? t(' · 经 {n} 个效果器', { n: fx }) : '';
  const how = vst ? (host ? t('{name}（原生实时试听{chain}）', { name: vst.name, chain }) : t('{name}（网页中用内置音色代听）', { name: vst.name })) : host ? t('{name}（原生实时试听{chain}）', { name: instrumentLabel(builtinInstrument(l)), chain }) : instrumentLabel(builtinInstrument(l));
  return { lane: l.id, instrument: vst ? 'soft-keys' : builtinInstrument(l), label: `${l.name} · ${how}`, vst, host, name: l.name };
}
function instrumentLabel(id) { return S.instruments.find((i) => i.id === id)?.name || id; }
function hostFailed(laneId, e) {
  failedUntil.set(laneId, Date.now() + 30000);
  toast('error', t('实时试听不可用，30 秒内改用内置音色'), e?.message || String(e), { ms: 6000 });
}
/** Note through the native helper; on failure the browser voice takes this note. */
export function hostNote(laneId, key, on, velocity = 96, fallback = null, instrument = undefined) {
  const v = Math.max(0, Math.min(1, velocity / 127));
  if (on) hostHeld.set(key, laneId); else hostHeld.delete(key);
  const l = lane(laneId);
  return act.liveNote(laneId, key, on, v, instrument || (l && !laneInstrument(l) ? builtinInstrument(l) : undefined)).then((r) => {
    if (r && r.live === false && on) { hostHeld.delete(key); if (r.reason) failedUntil.set(laneId, Date.now() + 30000); fallback?.(); }
    return r;
  }).catch((e) => { hostHeld.delete(key); hostFailed(laneId, e); if (on) fallback?.(); return null; });
}
export async function liveNoteOn(key, velocity = 96) {
  const target = liveTarget();
  pressed.set(key, target); pedal.delete(key);
  const playBuiltin = async () => {
    if (!(await engine.ensure()) || pressed.get(key) !== target) return;
    engine.live.noteOn(key, velocity, { lane: target.lane, instrument: target.instrument });
  };
  // Capture the physical key timing even if the sound device is still waking up.
  const ready = target.host ? null : playBuiltin();
  if (target.host) hostNote(target.lane, key, true, velocity, playBuiltin, target.vst ? undefined : target.instrument);
  engine.captureNote(key, velocity, true);
  bus.emit('live-note', { key, velocity, on: true });
  await ready;
}
export function liveNoteOff(key) {
  pressed.delete(key);
  const held = hostHeld.get(key);
  if (held) { if (sustainOn) pedal.add(key); else hostNote(held, key, false, 0); }
  engine.live.noteOff(key);
  engine.captureNote(key, 0, false);
  bus.emit('live-note', { key, on: false });
}
export function liveSustain(on) {
  sustainOn = !!on;
  engine.live.setSustain(on);
  if (!on) { for (const k of [...pedal]) { const held = hostHeld.get(k); if (held) hostNote(held, k, false, 0); } pedal.clear(); }
}
export function liveAllOff() {
  for (const key of pressed.keys()) engine.captureNote(key, 0, false);
  pressed.clear(); sustainOn = false;
  engine.live.setSustain(false); engine.live.allOff();
  for (const laneId of new Set(hostHeld.values())) act.livePanic(laneId);
  hostHeld.clear(); pedal.clear();
  bus.emit('live-note', { all: true, on: false });
}
