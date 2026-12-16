// Web MIDI input: enabled devices play the selected instrument track and feed the recorder.
import { S, bus, noteName } from './state.js';
import { liveNoteOn, liveNoteOff, liveSustain } from './live.js';
import { t } from './i18n.js';

let access = null;
export function midiState() { if (!S.midi) S.midi = { supported: !!navigator.requestMIDIAccess, inputs: [], last: null, error: null }; return S.midi; }
export async function initMidi() {
  const m = midiState();
  if (!m.supported || access) { refreshMidi(); return m; }
  try { access = await navigator.requestMIDIAccess({ sysex: false }); access.onstatechange = () => refreshMidi(); m.error = null; }
  catch (e) { m.error = e.message || String(e); }
  refreshMidi();
  return m;
}
export function refreshMidi() {
  const m = midiState();
  if (!access) { bus.emit('midi', m); return; }
  m.inputs = [...access.inputs.values()].map((i) => ({ id: i.id, name: i.name, manufacturer: i.manufacturer, state: i.state }));
  for (const input of access.inputs.values()) input.onmidimessage = !S.settings?.midi || S.settings?.midiInputs?.[input.id] === false ? null : (e) => onMessage(e, input);
  bus.emit('midi', m);
}
export function setMidiEnabled(id, on) { S.settings.midiInputs[id] = !!on; bus.emit('settings-save', {}); refreshMidi(); }
function onMessage(e, input) {
  const [status, d1, d2] = e.data;
  const type = status & 0xf0;
  const m = midiState();
  if (type === 0x90 && d2 > 0) { liveNoteOn(d1, d2); m.last = { name: input.name, label: t('{note} 力度 {velocity}', { note: noteName(d1), velocity: d2 }) }; bus.emit('midi-activity', m); }
  else if (type === 0x80 || (type === 0x90 && d2 === 0)) liveNoteOff(d1);
  else if (type === 0xb0 && d1 === 64) liveSustain(d2 >= 64);
  else if (type === 0xb0 && (d1 === 120 || d1 === 123)) { for (let k = 0; k < 128; k++) liveNoteOff(k); }
}
