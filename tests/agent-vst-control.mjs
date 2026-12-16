// Real installed VST acceptance, using an isolated server/project and no native editor windows.
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const names = ['OpenSound Tick', 'OpenSound Montage', 'OpenSound Foley Kit', 'OpenSound Sub Drop'];
const bundles = names.map((n) => path.join(os.homedir(), 'Library/Audio/Plug-Ins/VST3', n + '.vst3'));
if (!bundles.slice(0, 2).every(fs.existsSync)) { console.log('SKIP: install OpenSound Tick and Montage'); process.exit(0); }
fs.mkdirSync(path.join(root, '.runtime'), { recursive: true });
const work = fs.mkdtempSync(path.join(root, '.runtime', 'agent-vst-control-'));
process.env.SOUNDFRAMES_HOME = path.join(work, 'home');
const { startServer } = await import('../server/index.mjs');
const { callTool } = await import('../server/agent-tools.mjs');
const { DawClient } = await import('../server/client.mjs');
const srv = await startServer({ port: 0, quiet: true });
const client = new DawClient(), call = (n, a = {}) => callTool(n, a, client);
const checks = [], evidence = {};
const pass = (name) => { checks.push(name); console.log('PASS', name); };
try {
  assert.equal((await call('daw_doctor')).capabilities.parameters, true, 'New host required');
  await call('daw_new', { dir: path.join(work, 'project'), bars: 1 });
  await call('daw_vst_scan', { paths: bundles.filter(fs.existsSync) });
  const lib = await call('daw_vst_library');
  const tick = lib.plugins.find((d) => d.name === names[0]);
  const montage = lib.plugins.find((d) => d.name === names[1]);
  const desc = await call('daw_vst_describe', { instrument: tick.id });
  assert.equal(desc.semantics.known, true); assert.equal(desc.semantics.trigger.note_off, 'ignored');
  const find = (d, name) => { const p = d.parameters.find((p) => p.name === name); assert.ok(p, name); return p; };
  const decay = find(desc, 'Decay Scale'), keyfollow = find(desc, 'Key From Note');
  assert.equal(decay.min, .25); assert.equal(decay.max, 4); assert.equal(decay.unit.trim(), 'x');
  assert.ok(Math.abs(decay.current.plain - 1) < 1e-6); assert.ok(Math.abs(decay.conversion_samples[2].plain - 2.125) > .1);
  assert.equal(keyfollow.options.length, 2); assert.ok(find(desc, 'Base Preset').options.length > 1);
  assert.equal(find(desc, 'Seed').options, undefined); // huge integer domains are bounded
  pass('real units, nonlinear range, booleans and bounded enum discovery');
  for (const d of lib.plugins) {
    const details = await call('daw_vst_describe', { instrument: d.id });
    assert.equal(details.semantics.known, true, d.name); evidence[d.name] = { parameter_count: details.parameters.length, roles: details.semantics.roles };
  }
  pass('all installed curated profiles match live controller parameter names');
  assert.ok((await call('daw_vst_library', { query: '清脆' })).plugins.some((p) => p.id === tick.id));
  pass('semantic library search finds existing stock SFX');
  await call('daw_track_instrument', { id: 'm1', instrument: tick.id });
  let snap = await call('daw_project_snapshot');
  const id = snap.project.lanes.find((p) => p.id === 'm1').plugins[0].id;
  const parameters = [{ id: decay.id, plain: .5 }, { id: keyfollow.id, normalized: 0 }];
  const before = JSON.stringify(snap);
  const preview = await call('daw_vst_parameters_set', { id, parameters, dry_run: true, expected_revision: snap.revision });
  assert.equal(preview.applied, false); assert.ok(Math.abs(preview.changes[0].after.plain - .5) < 1e-6);
  assert.equal(JSON.stringify(await call('daw_project_snapshot')), before);
  pass('dry run validates actual plugin state roundtrip without project edits');
  await assert.rejects(call('daw_vst_parameters_set', { id, parameters }), /expected_revision/);
  await assert.rejects(call('daw_vst_parameters_set', { id, parameters, expected_revision: snap.revision + 1 }), { code: 'REVISION_CONFLICT' });
  for (const invalid of [
    [{ id: decay.id, plain: 5 }], [{ id: decay.id, plain: .5 }, { id: 4294967295, plain: .1 }],
    [{ id: decay.id, plain: .5 }, { id: decay.id, plain: .6 }], [{ id: decay.id, normalized: 2 }],
    [{ id: decay.id, normalized: .5, plain: .5 }], [{ id: decay.id, text: 'nonsense' }],
  ]) await assert.rejects(call('daw_vst_parameters_set', { id, parameters: invalid, expected_revision: snap.revision }));
  assert.equal(JSON.stringify(await call('daw_project_snapshot')), before);
  pass('missing/stale revision, duplicate, unknown, invalid text and range edits fail atomically');
  srv.session.editors = new Map([[id, {}]]);
  await assert.rejects(call('daw_vst_parameters_set', { id, parameters, expected_revision: snap.revision }), /Close the plugin editor/);
  assert.equal((await call('daw_vst_describe', { id })).editor_open, true);
  srv.session.editors.clear();
  pass('editor conflict guard protects unsaved UI state (simulated editor registration)');
  const changed = await call('daw_vst_parameters_set', { id, parameters, expected_revision: snap.revision });
  assert.equal(changed.revision, snap.revision + 1);
  assert.ok(Math.abs(find(await call('daw_vst_describe', { id }), 'Decay Scale').current.plain - .5) < 1e-6);
  await call('daw_undo');
  assert.ok(Math.abs(find(await call('daw_vst_describe', { id }), 'Decay Scale').current.plain - 1) < 1e-6);
  pass('batch state persists, reloads and undoes in one step');
  snap = await call('daw_project_snapshot');
  const stockTick = (scale) => call('daw_vst_probe', { instrument: tick.id, parameters: [{ id: decay.id, plain: scale }, { id: keyfollow.id, normalized: 0 }], notes: [{ at: .1, dur: .01, key: 60, velocity: 96 }], duration: 2 });
  const tickShort = await stockTick(.25), tickLong = await stockTick(4);
  assert.equal(tickShort.metrics.silent, false);
  assert.ok(tickLong.metrics.effective_duration_s > tickShort.metrics.effective_duration_s * 2);
  evidence.stock_tick = { short: tickShort, long: tickLong };
  pass('pre-existing OpenSound Tick DSP renders and responds to decay control');
  const mdl = await call('daw_vst_describe', { instrument: montage.id });
  const duration = find(mdl, 'Duration'), model = find(mdl, 'Model'), bright = find(mdl, 'Brightness');
  const probe = (dur, brightness, noteDur = .02) => call('daw_vst_probe', { instrument: montage.id,
    parameters: [{ id: model.id, text: 'Text Tick' }, { id: duration.id, plain: dur }, { id: bright.id, plain: brightness }],
    notes: [{ at: .1, dur: noteDur, key: 60, velocity: 100 }], duration: 1 });
  const short = await probe(.04, .9), long = await probe(.2, .9), held = await probe(.04, .9, .4), dark = await probe(.04, .1);
  assert.equal(short.bpm, snap.project.bpm);
  assert.ok(short.metrics.onset_s >= .1 && short.metrics.onset_s < .12);
  assert.ok(long.metrics.effective_duration_s > short.metrics.effective_duration_s * 2);
  assert.equal(short.metrics.effective_duration_s, held.metrics.effective_duration_s);
  assert.ok(short.metrics.energy_above_4khz_ratio > dark.metrics.energy_above_4khz_ratio);
  assert.equal(short.metrics.frames, 48000); assert.equal(short.metrics.clipped_samples, 0);
  assert.equal(short.metrics.tail_may_be_truncated, false); assert.ok(fs.statSync(short.audio).size > 1000);
  assert.ok(fs.existsSync(short.manifest));
  assert.equal(JSON.stringify(await call('daw_project_snapshot')), JSON.stringify(snap));
  evidence.probes = { short, long, held, dark };
  pass('actual VST audio proves duration and brightness control, note-off behavior and exact sample count');
  const truncated = await call('daw_vst_probe', { instrument: montage.id, duration: .2,
    parameters: [{ id: duration.id, plain: 1 }], notes: [{ at: .1, dur: .01, key: 60 }] });
  assert.equal(truncated.metrics.tail_may_be_truncated, true);
  pass('probe flags insufficient tail window and preserves the project');
  await assert.rejects(client.api('POST', '/api/vst/parameters', { id, parameters }), /If-Match/);
  await assert.rejects(call('daw_vst_describe', { id, instrument: tick.id }), /exactly one/);
  await assert.rejects(call('daw_vst_probe', { instrument: tick.id, duration: .1, notes: [{ at: 0, dur: .2, key: 60 }] }), /within duration/);
  pass('direct HTTP and probe selector/window validation');
  fs.writeFileSync(path.join(work, 'report.json'), JSON.stringify({ checks, evidence }, null, 2));
  console.log(`${checks.length} checks passed; ${work}`);
} finally { await srv.session.closeProject(); srv.close(); }
