// Browser-owned features expose state and acknowledge effects only after they have run.
import { S, bus, save } from './state.js';
import { api } from './api.js';
import { engine } from './audio.js';
import { saveSettings, applyTheme } from './settings.js';
import { initMidi, refreshMidi } from './midi.js';
import { selectLane, selectRegion, setZoom } from './timeline.js';
import { showTab, setVideoDock } from './deck.js';
import { liveNoteOn, liveNoteOff, liveAllOff } from './live.js';

export async function agentSnapshot() {
  const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) || [];
  return { project: S.path, revision: S.revision, settings: { ...S.settings }, ui: { ...S.ui }, selection: { lane: S.sel.lane, region: S.sel.region }, transport: { playing: !!engine.playing, recording: !!engine.recording, position: engine.position(), audioBlocked: !!S.audioBlocked }, capabilities: { microphone: !!navigator.mediaDevices?.getUserMedia, midi: !!navigator.requestMIDIAccess, outputSelection: typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype }, devices: devices.map(({ kind, deviceId, label }) => ({ kind, deviceId, label })), midi: S.midi };
}
export async function acknowledge(command, error) {
  if (!command.commandId || command.clientId !== S.clientId) return;
  await api('POST', '/api/browser/ack', { commandId: command.commandId, clientId: S.clientId, ok: !error, error: error?.message, state: await agentSnapshot() });
}
export function initAgentBridge() {
  const report = async () => { if (S.clientId) await api('POST', '/api/browser/state', { clientId: S.clientId, state: await agentSnapshot() }).catch(() => {}); };
  bus.on('hello', report);
  bus.on('settings', report);
  bus.on('browser-command', async (command) => {
    if (command.clientId !== S.clientId) return;
    let error;
    try {
      const a = command.args;
      switch (command.kind) {
        case 'snapshot': break;
        case 'settings': {
          const patch = a.settings;
          if (patch.outputId !== undefined) { if (!(await engine.ensure())) throw new Error('Browser audio is locked'); await engine.setSink(patch.outputId); }
          if (patch.midi === true) { await initMidi(); if (!S.midi?.supported || S.midi.error) throw new Error(S.midi?.error || 'Web MIDI unsupported'); }
          saveSettings(patch); refreshMidi(); applyTheme();
          break;
        }
        case 'ui': {
          if (a.select) {
            if (S.project?.lanes.some((l) => l.id === a.select)) selectLane(a.select);
            else if (S.project?.regions.some((r) => r.id === a.select)) selectRegion(a.select, { open: true });
            else throw new Error('Track or clip not found');
          }
          if (a.deck) showTab(a.deck);
          if (a.zoom !== undefined) setZoom(a.zoom);
          if (a.leftPane !== undefined) setVideoDock(a.leftPane === 'preview');
          for (const key of ['library', 'videoRatio', 'videoFit', 'snap']) if (a[key] !== undefined) { S.ui[key] = a[key]; save(key === 'snap' ? key : 'ui.' + key, a[key]); }
          if (a.libraryWidth !== undefined) { document.documentElement.style.setProperty('--library-w', a.libraryWidth + 'px'); save('libraryW', a.libraryWidth); }
          bus.emit('ui', {}); bus.emit('layout', {});
          break;
        }
        case 'note': {
          if (!S.project?.lanes.some((l) => l.id === a.lane && l.type === 'midi')) throw new Error('MIDI track not found');
          selectLane(a.lane);
          if (a.on) { if (!(await engine.ensure())) throw new Error('Browser audio is locked'); await liveNoteOn(a.key, a.velocity ?? 96); }
          else liveNoteOff(a.key);
          break;
        }
        case 'panic': liveAllOff(); break;
        default: throw new Error('Unsupported browser command');
      }
    } catch (e) { error = e; }
    await acknowledge(command, error).catch(() => {});
  });
}
