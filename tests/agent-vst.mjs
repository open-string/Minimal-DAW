// Optional real-plugin acceptance of the new agent VST tools; uses only isolated test presets.
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '..');
const bundle = path.join(os.homedir(), 'Library/Audio/Plug-Ins/VST3/OpenSound KIT-909.vst3');
if (!fs.existsSync(bundle)) { console.log('SKIP agent VST: OpenSound KIT-909 is not installed'); process.exit(0); }
fs.mkdirSync(path.join(ROOT, '.runtime'), { recursive: true });
const WORK = fs.mkdtempSync(path.join(ROOT, '.runtime', 'agent-vst-'));
process.env.SOUNDFRAMES_HOME = path.join(WORK, 'home');
process.env.SOUNDFRAMES_LIVE_CAPTURE = path.join(WORK, 'live');
const { startServer } = await import('../server/index.mjs');
const { callTool } = await import('../server/agent-tools.mjs');
const { DawClient } = await import('../server/client.mjs');
const srv = await startServer({ port: 0, quiet: true });
const client = new DawClient(); const call = (name, args = {}) => callTool(name, args, client);
const checks = []; const pass = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log('PASS', name); };
try {
  const doc = await call('daw_doctor');
  if (!doc.capabilities?.live) { console.log('SKIP agent VST: native helper unavailable'); process.exitCode = 0; }
  else {
    await call('daw_new', { dir: path.join(WORK, 'project'), bars: 1 });
    const scan = await call('daw_vst_scan', { paths: [bundle] });
    const instrument = scan.found.find((d) => d.instrument); pass('agent scan finds installed instrument', instrument);
    await call('daw_track_instrument', { id: 'm1', instrument: instrument.id });
    const p = await call('daw_project'); const id = p.lanes.find((l) => l.id === 'm1').plugins[0].id;
    const presets = await call('daw_vst_presets', { id }); pass('agent lists factory presets', presets.presets.length > 0);
    const preset = presets.presets[0]; await call('daw_vst_preset_apply', { id, file: preset.file });
    pass('agent applies factory state', (await call('daw_vst_presets', { id })).current.file === preset.file);
    const saved = await call('daw_vst_preset_save', { id, name: 'Agent regression' }); pass('agent writes isolated user preset', saved.preset.file.startsWith(WORK) && fs.existsSync(saved.preset.file));
    await call('daw_vst_preset_delete', { id, file: saved.preset.file }); pass('agent deletes only its own test preset', !fs.existsSync(saved.preset.file));
    const opened = await call('daw_vst_editor', { id }); pass('agent opens real native editor after readiness', opened.opened);
    const closed = await call('daw_vst_editor_close', { id }); pass('agent closes editor and waits for persisted state', closed.closed && closed.saved);
    await call('daw_vst_relocate', { id, path: bundle });
    const note = await call('daw_live_note', { lane: 'm1', key: 36, on: true, velocity: .8 }); pass('agent starts real live audition', note.live);
    await new Promise((r) => setTimeout(r, 150));
    await call('daw_live_note', { lane: 'm1', key: 36, on: false });
    const liveStatus = await call('daw_live_status'); pass('agent sees live helper or native routing', !!liveStatus.lanes.m1);
    await call('daw_live_panic'); const stopped = await call('daw_live_stop');
    pass('agent stops helper and receives completed recording path', liveStatus.lanes.m1.native ? stopped.stopped.length === 0 : stopped.stopped.length === 1 && fs.existsSync(stopped.stopped[0].capture));
    await call('daw_clip_new', { lane: 'm1', dur: 1, notes: [{ at: 0, dur: .2, key: 36, velocity: 90 }] });
    const ready = await call('daw_wait_ready', { timeout_ms: 30000 }); pass('agent waits for real VST playback (native player or frozen stem)', ready.ready && (ready.freeze.native || ready.freeze.lanes.m1));
    const output = path.join(WORK, 'mix.wav'); await call('daw_export', { output, stems: true });
    pass('agent VST export passes provenance check', (await call('daw_check', { output })).passed);
    await call('daw_close'); pass('agent closes session', !srv.session.open);
  }
  fs.writeFileSync(path.join(WORK, 'report.json'), JSON.stringify({ count: checks.length, checks }, null, 2));
  console.log(`${checks.length} agent VST checks passed. ${WORK}`);
} finally { srv.close(); }
