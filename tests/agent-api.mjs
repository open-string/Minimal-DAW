// Real-engine regression for agent correctness: concurrency, atomicity, targeting and protocol.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test, after } from 'node:test';
const ROOT = path.resolve(import.meta.dirname, '..');
fs.mkdirSync(path.join(ROOT, '.runtime'), { recursive: true });
const WORK = fs.mkdtempSync(path.join(ROOT, '.runtime', 'agent-api-'));
process.env.SOUNDFRAMES_HOME = path.join(WORK, 'home');
process.env.SOUNDFRAMES_PROJECTS = path.join(WORK, 'projects');
const { startServer } = await import('../server/index.mjs');
const { DawClient, parsePosition } = await import('../server/client.mjs');
const { TOOLS, callTool } = await import('../server/agent-tools.mjs');
const { engine } = await import('../server/engine.mjs');
const { BrowserBridge } = await import('../server/browser.mjs');
const { liveSignature } = await import('../server/vst.mjs');
const srv = await startServer({ port: 0, quiet: true });
const client = new DawClient();
const call = (name, a = {}, c = client) => callTool(name, a, c);
const api = (m, r, b, o) => client.api(m, r, b, o);
const newProject = async () => { await api('POST', '/api/new', { dir: path.join(WORK, `project-${Date.now()}-${Math.random()}`), bars: 2 }); };
const disk = () => fs.readFileSync(srv.session.file, 'utf8');
const cli = (args, input, env = process.env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/soundframes-web.mjs'), ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => stdout += d); child.stderr.on('data', (d) => stderr += d);
  child.on('error', reject); child.on('close', (code) => resolve({ code, stdout, stderr })); child.stdin.end(input);
});
after(() => srv.close());

test('all tools are uniquely discoverable through CLI with schemas and annotations', async () => {
  const r = await cli(['--json', 'tools']); assert.equal(r.code, 0);
  const tools = JSON.parse(r.stdout).tools; assert.equal(tools.length, TOOLS.length);
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
  assert.ok(tools.length >= 70); assert.ok(tools.every((t) => t.inputSchema.additionalProperties === false && t.annotations));
});

test('all tools reject unknown fields before any side effect', async () => {
  const bomb = { ensureServer() { throw new Error('side effect before validation'); } };
  for (const tool of TOOLS) await assert.rejects(callTool(tool.name, { unrecognized: true }, bomb), (e) => e.code === 'INVALID_ARGUMENTS');
});

test('MIDI writes enforce the same 10,000-note clip limit as the engine', async () => {
  const notes = Array(10001).fill({ at: 0, dur: 0.1, key: 60 });
  const client = { ensureServer() { throw new Error('side effect before validation'); } };
  for (const name of ['daw_clip_new', 'daw_notes_set']) {
    const args = name === 'daw_clip_new' ? { notes } : { clip: 'r1', notes };
    await assert.rejects(callTool(name, args, client), e => e.code === 'INVALID_ARGUMENTS' && /too many items/.test(e.message));
  }
});

test('MCP starts in the background unless live review is requested', async () => {
  const mock = { ensureServer: async ({ open }) => ({ url: open ? 'visible' : 'background' }) };
  assert.deepEqual(await callTool('daw_serve', {}, mock), { url: 'background', opened: false });
  assert.deepEqual(await callTool('daw_serve', { open_browser: true }, mock), { url: 'visible', opened: true });
});

test('malformed CLI targeting flags never silently edit the default project', async () => {
  await newProject();
  const before = disk();
  for (const flags of [['--project'], ['--project='], ['--project', '   '], ['--port', 'bad'], ['--port', '0']]) {
    const result = await cli(['track', 'add', 'midi', ...flags, '--json']);
    assert.equal(result.code, 2);
    assert.match(JSON.parse(result.stdout).error, /--project|--port/);
    assert.equal(disk(), before);
  }
  for (const flag of ['-h', '--help', 'version', '--version']) {
    const result = await cli([flag, '--json']);
    assert.equal(result.code, 0);
    assert.ok(JSON.parse(result.stdout)[flag.endsWith('version') ? 'version' : 'help']);
  }
});

test('serve respects project pins and failed startup leaves the running session discoverable', async () => {
  await newProject();
  const missing = path.join(WORK, 'missing-project');
  const original = srv.session.file;
  const again = await cli(['serve', '--project', missing, '--no-open', '--json']);
  assert.equal(again.code, 2);
  assert.match(JSON.parse(again.stdout).error, /PROJECT_MISMATCH/);
  await assert.rejects(startServer({ project: missing, port: 0, quiet: true }));
  assert.equal((await client.status()).path, original);
});

test('stop-server refuses to signal a reused PID in stale metadata', async () => {
  const dir = path.join(WORK, 'stale-home');
  fs.mkdirSync(dir);
  const other = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
  try {
    fs.writeFileSync(path.join(dir, 'web.json'), JSON.stringify({ ...client.server(), pid: other.pid }));
    const result = await cli(['stop-server', '--json'], undefined, { ...process.env, SOUNDFRAMES_HOME: dir });
    assert.equal(result.code, 2);
    assert.match(JSON.parse(result.stdout).error, /No process was stopped/);
    assert.equal(other.signalCode, null);
  } finally { other.stdin.end(); }
});

test('a missing browser launcher keeps the CLI alive and prints the local URL', async () => {
  const result = await cli(['serve', '--json'], undefined, { ...process.env, PATH: WORK });
  assert.equal(result.code, 0);
  assert.equal(JSON.parse(result.stdout).url, srv.url);
  assert.ok(result.stderr.includes(srv.url), result.stderr);
});

test('Codex install bundles a runnable plugin and preserves existing commands and skills', async () => {
  const home = path.join(WORK, 'mock-home'), bin = path.join(home, '.local', 'bin');
  const skills = path.join(home, '.codex', 'skills', 'soundframes-daw');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(skills, { recursive: true });
  const env = { HOME: home, PATH: bin, SOUNDFRAMES_HOME: path.join(home, '.minimal-daw') };
  const market = path.join(env.SOUNDFRAMES_HOME, 'marketplace');
  fs.writeFileSync(path.join(bin, 'codex'), '#!' + process.execPath + '\n' + [
    "import fs from 'node:fs'; const args = process.argv.slice(2);",
    "fs.appendFileSync(process.env.HOME + '/codex.log',args.join(' ') + '\\n');",
    "const root = process.env.SOUNDFRAMES_HOME + '/marketplace';",
    "if (args[1] === 'marketplace') console.log(JSON.stringify({marketplaceName:'minimal-daw-local',installedRoot:root}));",
    "if (args[1] === 'add') { if (process.env.FAIL_INSTALL) process.exit(1);",
    "console.log(JSON.stringify({pluginId:args[2],version:JSON.parse(fs.readFileSync(root + '/plugin/runtime/package.json')).version,installedPath:root + '/plugin'})); }",
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'minimal-daw'), 'my own command');
  fs.writeFileSync(path.join(skills, 'SKILL.md'), 'customized skill');
  const install = () => cli(['install', '--codex', '--no-build', '--json'], undefined, env);
  const result = await install();
  assert.equal(result.code, 2);
  assert.ok(JSON.parse(result.stdout).steps?.some(step => !step.ok && step.detail.includes('/minimal-daw')), result.stdout);
  assert.equal(fs.readFileSync(path.join(bin, 'minimal-daw'), 'utf8'), 'my own command');
  assert.equal(fs.readFileSync(path.join(skills, 'SKILL.md'), 'utf8'), 'customized skill');
  assert.deepEqual(fs.readdirSync(path.dirname(skills)), ['soundframes-daw']);
  fs.renameSync(path.join(bin, 'minimal-daw'), path.join(bin, 'my-command'));
  assert.equal((await install()).code, 0);
  assert.equal(fs.readlinkSync(path.join(bin, 'minimal-daw')), path.join(market, 'plugin/runtime/bin/minimal-daw.mjs'));
  const log = fs.readFileSync(path.join(home, 'codex.log'), 'utf8');
  assert.match(log, /plugin add minimal-daw@minimal-daw-local/);
  assert.doesNotMatch(log, /mcp (add|remove)/);
  const previous = fs.statSync(market).ino;
  env.FAIL_INSTALL = '1';
  assert.equal((await install()).code, 2);
  assert.equal(fs.statSync(market).ino, previous);
});

test('musical positions accept numbers, bars and beats and reject negative/non-finite coordinates', () => {
  assert.equal(parsePosition(1.5), 1.5); assert.equal(parsePosition('3:1', 120), 4); assert.equal(parsePosition('8b', 120), 4);
  for (const value of [-1, NaN, Infinity, '-1', '0:1', '1:0', '1:5', '1:1:100']) assert.throws(() => parsePosition(value));
});

test('concurrent HTTP track additions preserve every edit with unique IDs and undo entries', async () => {
  await newProject();
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => api('POST', '/api/lane', { type: 'audio', name: `Concurrent ${i}` })));
  assert.equal(new Set(results.map((r) => r.lane.id)).size, 12);
  assert.equal(srv.session.project.lanes.length, 14); assert.equal(srv.session.undoStack.length, 12);
  assert.equal(JSON.parse(disk()).lanes.length, 14);
});

test('explicit save persists queued edits without adding undo history or overwriting external changes', async () => {
  await newProject();
  await srv.session.setLane('m1', { gain: -9 });
  const revision = srv.session.revision, undo = srv.session.undoStack.length;
  const saved = await api('POST', '/api/save');
  assert.equal(saved.saved, true);
  assert.equal(saved.path, srv.session.file);
  assert.equal(JSON.parse(disk()).lanes.find((l) => l.id === 'm1').gain, -9);
  assert.equal(srv.session.revision, revision);
  assert.equal(srv.session.undoStack.length, undo);
  assert.equal(srv.session.status, '项目已保存');
  await srv.session.exclusive(async () => {
    const before = disk();
    const external = JSON.stringify({ ...JSON.parse(before), name: 'External edit' });
    fs.writeFileSync(srv.session.file, external);
    try {
      await assert.rejects(srv.session.saveProject(), (e) => e.status === 409);
      assert.equal(disk(), external);
    } finally { fs.writeFileSync(srv.session.file, before); }
  });
});

test('invalid recorded notes leave disk, state, revision and history unchanged even without a MIDI lane', async () => {
  await newProject(); await call('daw_track_remove', { id: 'm1' });
  const before = disk(), revision = srv.session.revision, undo = srv.session.undoStack.length;
  await assert.rejects(api('POST', '/api/region/midi', { notes: [{ at: 0, dur: 1, key: 999, velocity: 90 }] }));
  assert.equal(disk(), before); assert.equal(srv.session.revision, revision); assert.equal(srv.session.undoStack.length, undo);
});

test('autosave, undo, redo and staged edits never replace an unseen external edit', async () => {
  await newProject();
  const s = srv.session;
  await s.setLane('m1', { gain: -2 });
  await s.setLane('m1', { gain: -4 });
  await s.undo();
  await s.exclusive(async () => {
    const before = disk(), revision = s.revision;
    const external = JSON.stringify({ ...s.project, name: 'External' });
    const conflict = (e) => e.status === 409 && e.code === 'REVISION_CONFLICT';
    await assert.rejects(s.stage('race', async (file) => {
      await engine(['lane', 'add', 'midi'], { project: file });
      fs.writeFileSync(s.file, external);
    }), conflict);
    await assert.rejects(s.setLane('m1', { gain: -6 }), conflict);
    await assert.rejects(s.command(['lane', 'add', 'audio']), conflict);
    await assert.rejects(s.replace({ ...s.project, name: 'Stale' }), conflict);
    await assert.rejects(s.undo(), conflict);
    await assert.rejects(s.redo(), conflict);
    const output = path.join(WORK, 'stale-export.wav');
    await assert.rejects(s.exportMix(output), conflict);
    await assert.rejects(s.exportMix(output, { normalize: true }), conflict);
    await assert.rejects(s.check(output), conflict);
    assert.equal(fs.existsSync(output), false);
    assert.equal(disk(), external);
    assert.equal(s.revision, revision);
    assert.deepEqual([s.undoStack.length, s.redoStack.length], [1, 1]);
    assert.ok(!fs.readdirSync(s.root).some((name) => name.startsWith('.sf-transaction-')));
    await s.checkExternal();
    assert.equal(s.project.name, 'External');
    await s.setLane('m1', { gain: -5 });
    assert.equal(JSON.parse(disk()).name, 'External');
    await s.undo();
    await s.undo();
    assert.deepEqual(JSON.parse(disk()), JSON.parse(before));
  });
});

test('a missing notes array cannot accidentally clear a MIDI clip', async () => {
  await newProject();
  const clip = await call('daw_clip_new', { lane: 'm1', dur: 1, notes: [{ at: 0, dur: 0.5, key: 60 }] });
  const before = disk();
  await assert.rejects(api('PUT', `/api/region/${clip.id}/notes`, { label: 'Edit' }), (e) => e.status === 400);
  assert.equal(disk(), before);
  await api('PUT', `/api/region/${clip.id}/notes`, { notes: [] });
  assert.deepEqual(srv.session.region(clip.id).notes, []);
});

test('watcher warns once for a persistent parse failure and resumes after repair', async () => {
  await newProject();
  const s = srv.session, errors = [];
  const report = (toast) => { if (toast.kind === 'error') errors.push(toast); };
  s.on('toast', report);
  try {
    await s.exclusive(async () => {
      const valid = disk();
      fs.writeFileSync(s.file, '{');
      await s.checkExternal();
      await s.checkExternal();
      assert.equal(errors.length, 1);
      assert.equal(disk(), '{');
      fs.writeFileSync(s.file, JSON.stringify({ ...JSON.parse(valid), name: 'Repaired' }));
      await s.checkExternal();
      assert.equal(s.project.name, 'Repaired');
    });
  } finally { s.off('toast', report); }
});

test('a targeted CLI and MCP client can edit a project with Unicode and literal escapes in its path', async () => {
  const dir = path.join(WORK, '录音 🎹 100% %2F');
  await api('POST', '/api/new', { dir, name: '录音' });
  const pinned = new DawClient({ project: dir });
  const result = await cli(['--project', dir, 'track', 'add', 'midi', '--name', '中提琴', '--json']);
  assert.equal(result.code, 0, result.stdout);
  assert.equal((await call('daw_project_snapshot', {}, pinned)).project.lanes.at(-1).name, '中提琴');
  await newProject();
  await assert.rejects(call('daw_track_add', { type: 'audio' }, pinned), /PROJECT_MISMATCH/);
});

test('demo creation leaves existing files in a partial demo directory intact', async () => {
  const dir = path.join(process.env.SOUNDFRAMES_PROJECTS, 'Sunday Sketch');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  const take = path.join(dir, 'assets', 'Dusty Kit.wav');
  fs.writeFileSync(take, 'an existing recording');
  const demo = await call('daw_demo');
  assert.equal(path.dirname(demo.path), dir + ' 2');
  assert.equal(fs.readFileSync(take, 'utf8'), 'an existing recording');
  assert.equal((await call('daw_demo')).path, demo.path);
  assert.notEqual((await call('daw_demo', { fresh: true })).path, demo.path);
});

test('missing files and explicit wrong target tracks never create fallback tracks', async () => {
  await newProject(); const before = disk();
  await assert.rejects(call('daw_import', { path: path.join(WORK, 'missing.mov') }));
  await assert.rejects(call('daw_clip_new', { lane: 'a1', at: 0, dur: 1 }));
  assert.equal(disk(), before);
});

test('built-in instrument persists on empty tracks and is inherited by CLI and MCP clips', async () => {
  await newProject(); await call('daw_track_instrument', { id: 'm1', instrument: 'warm-pad' });
  assert.equal(srv.session.project.lanes.find((l) => l.id === 'm1').instrument, 'warm-pad');
  const clip = await call('daw_clip_new', { lane: 'm1', at: 0, dur: '4b' }); assert.equal(clip.instrument, 'warm-pad');
  const r = await cli(['midi', 'new', '--lane', 'm1', '--at', '2', '--dur', '1', '--json']);
  assert.equal(r.code, 0); assert.equal(JSON.parse(r.stdout).state.regions.at(-1).instrument, 'warm-pad');
});

test('typed CLI track move and JSON call use the same validated tool behavior', async () => {
  let r = await cli(['--json', 'track', 'move', 'm1', '--before', 'a1']); assert.equal(r.code, 0);
  assert.equal(srv.session.project.lanes[0].id, 'm1');
  r = await cli(['--json', 'call', 'daw_tempo', '{"bpm":999}']); assert.equal(r.code, 2); assert.equal(JSON.parse(r.stdout).code, 'INVALID_ARGUMENTS');
  r = await cli(['--json', 'call', 'daw_master', '--args-file', '-'], '{"gain":-9}'); assert.equal(r.code, 0); assert.equal(srv.session.project.master.gain, -9);
  r = await cli(['--json', 'unknown-command']); assert.equal(r.code, 2); assert.ok(JSON.parse(r.stdout).error);
});

test('project revision guards prevent stale replacement and stale indexed-note changes', async () => {
  const snap = await call('daw_project_snapshot'); await call('daw_rename', { name: 'Changed' });
  await assert.rejects(call('daw_project_replace', { project: snap.project, expected_revision: snap.revision }), (e) => e.code === 'REVISION_CONFLICT');
  assert.equal(srv.session.project.name, 'Changed');
  const clip = await call('daw_clip_new', { lane: 'm1', dur: 1, notes: [{ at: 0, dur: 0.5, key: 60 }] });
  const notes = await call('daw_notes_get', { clip: clip.id }); await call('daw_note_add', { clip: clip.id, at: 0.5, dur: 0.5, key: 64 });
  await assert.rejects(call('daw_note_update', { clip: clip.id, index: 0, key: 70, expected_revision: notes.revision }), (e) => e.code === 'REVISION_CONFLICT');
  assert.equal(srv.session.region(clip.id).notes[0].key, 60);
});

test('concurrent note additions either commit or report a conflict, never silently lose a note', async () => {
  const clip = await call('daw_clip_new', { lane: 'm1', dur: 1 });
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => call('daw_note_add', { clip: clip.id, at: 0, dur: 0.2, key: 60 + i })));
  const successes = results.filter((r) => r.status === 'fulfilled').length;
  assert.equal(srv.session.region(clip.id).notes.length, successes);
  assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'REVISION_CONFLICT'));
});

test('atomic batch rollback, dry run and one-step undo preserve exact state', async () => {
  await newProject(); const before = disk(), rev = srv.session.revision;
  await assert.rejects(call('daw_batch', { commands: [['lane', 'add', 'audio'], ['lane', 'set', 'missing', 'gain', '-3']] }), /Batch command 1 failed/);
  assert.equal(disk(), before); assert.equal(srv.session.revision, rev);
  const preview = await call('daw_batch', { commands: [['lane', 'add', 'video']], dry_run: true }); assert.equal(preview.project.lanes.length, 3); assert.equal(disk(), before);
  await call('daw_batch', { commands: [['lane', 'add', 'video'], ['lane', 'add', 'midi']], label: 'Two tracks' });
  assert.equal(srv.session.undoStack.length, 1); assert.equal(srv.session.project.lanes.length, 4);
  await call('daw_undo'); assert.equal(srv.session.project.lanes.length, 2);
  await call('daw_redo'); assert.equal(srv.session.project.lanes.length, 4);
  await assert.rejects(call('daw_batch', { commands: [['render', '--output', path.join(WORK, 'bad.wav')]] }));
});

test('explicit project targeting cannot mutate another open session or bypass undo', async () => {
  const current = srv.session.file;
  const other = path.join(WORK, 'other', 'soundframes.json'); await engine(['init'], { project: other });
  const pinned = new DawClient({ project: other }); const before = disk();
  await assert.rejects(call('daw_track_add', { type: 'audio' }, pinned), /PROJECT_MISMATCH/);
  await assert.rejects(pinned.command(['lane', 'add', 'audio']), /PROJECT_MISMATCH/); assert.equal(disk(), before);
  const matching = new DawClient({ project: current }); const undo = srv.session.undoStack.length;
  await matching.command(['lane', 'add', 'audio']); assert.equal(srv.session.undoStack.length, undo + 1);
  await assert.rejects(api('POST', '/api/command', { args: ['lane', 'add', 'audio', '--project', other] }), /flags/);
});

test('headers cannot override cross-origin guard and asset symlinks cannot escape root', async () => {
  const r = await fetch(srv.url + '/api/tempo', { method: 'POST', headers: { Origin: 'http://evil.example', 'X-SoundFrames': '1', 'Content-Type': 'application/json' }, body: '{"bpm":91}' }); assert.equal(r.status, 403);
  const read = await fetch(srv.url + '/api/status', { headers: { Origin: 'http://evil.example' } }); assert.equal(read.status, 403);
  const assets = path.join(srv.session.root, 'assets'); fs.mkdirSync(assets, { recursive: true }); fs.symlinkSync(srv.session.file, path.join(assets, 'outside.json'));
  assert.equal((await fetch(srv.url + '/api/asset/assets/outside.json')).status, 404);
});

test('no-browser transport and settings explicitly report no execution', async () => {
  const play = await call('daw_play', { at: 0 }); assert.equal(play.ok, false); assert.equal(play.executed, false); assert.equal(play.reason, 'NO_BROWSER');
  const settings = await call('daw_settings_get'); assert.equal(settings.executed, false);
});

test('browser acknowledgements are bound to controller identity and disconnects resolve waiters', async () => {
  const b = new BrowserBridge(() => {}), first = b.attach(), second = b.attach();
  b.report(first, { ready: true }); b.report(second, { ready: true });
  const sent = b.send('ui', {}); assert.equal(sent.clientId, first);
  assert.equal(b.ack(sent.commandId, second, { ok: true }), false);
  const wait = b.wait(sent.commandId); b.ack(sent.commandId, first, { ok: true, state: { theme: 'dark' } }); assert.equal((await wait).executed, true);
  const next = b.send('settings', {}); const disconnected = b.wait(next.commandId); b.detach(first); assert.equal((await disconnected).executed, false); assert.equal(b.controller, second);
});

test('live chain survives non-structural edits and stops when its settings change', async () => {
  await newProject(); const s = srv.session, lane = s.project.lanes.find((l) => l.id === 'm1');
  const config = { name: 'Soft Keys', builtin: 'soft-keys', plugins: [] }; let stopped = 0;
  s.hostCaps = { ...s.hostCaps, chain: true };
  s.live.set(lane.id, { name: config.name, signature: liveSignature(config, s.project.bpm), helper: { close() { stopped++; }, exited: Promise.resolve() } });
  await call('daw_track_set', { id: lane.id, name: 'Renamed' }); assert.equal(stopped, 0);
  await call('daw_track_instrument', { id: lane.id, instrument: 'warm-pad' }); assert.equal(stopped, 1);
});

test('MCP drains piped requests at EOF, supports structured results, parse errors and unknown methods', async () => {
  const messages = [
    '{',
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'daw_track_add', arguments: { type: 'video', name: 'Piped MCP' } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'daw_project', arguments: {} } }),
    JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'bogus' }),
    JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'daw_track_add', arguments: { type: 'banana' } } }),
  ];
  const r = await cli(['mcp'], messages.join('\n') + '\n'); assert.equal(r.code, 0, r.stderr);
  const replies = r.stdout.trim().split('\n').map(JSON.parse); assert.equal(replies.length, messages.length);
  assert.equal(replies[0].error.code, -32700); assert.equal(replies[1].result.protocolVersion, '2025-11-25');
  assert.ok(replies[3].result.structuredContent.lanes.some((l) => l.name === 'Piped MCP'));
  assert.equal(replies[4].error.code, -32601); assert.equal(replies[5].result.isError, true);
});

test('export reports a closed project or invalid path without an internal server error', async () => {
  await newProject();
  await assert.rejects(api('POST', '/api/export', { output: 1 }), e => e.status === 400);
  await call('daw_close');
  await assert.rejects(api('POST', '/api/export', {}), e => e.status === 422);
});

test('a failed export does not commit normalization settings', async () => {
  await newProject(); const before = disk();
  const blocker = path.join(WORK, 'not-a-folder'); fs.writeFileSync(blocker, 'file');
  await assert.rejects(call('daw_export', { output: path.join(blocker, 'mix.wav'), normalize: true }));
  assert.equal(disk(), before);
});

test('export/check/analyze use the actual output; failed checks exit 1 from CLI', async () => {
  await newProject(); await call('daw_clip_new', { lane: 'm1', dur: 1, notes: [{ at: 0, dur: 0.5, key: 60, velocity: 90 }] });
  await call('daw_wait_ready', { timeout_ms: 10000 });
  const output = path.join(WORK, 'mix.wav'); const result = await call('daw_export', { output, stems: true }); assert.ok(fs.existsSync(result.output)); assert.equal(typeof result.lufs, 'number');
  assert.equal((await call('daw_check', { output })).passed, true); assert.ok(await call('daw_analyze', { path: output }));
  await call('daw_master', { gain: -20 }); const r = await cli(['--json', 'check', '--output', output]); assert.equal(r.code, 1); assert.equal(JSON.parse(r.stdout).passed, false);
});

test('video scoring demo works through both CLI and MCP, without reusing an edited project', async () => {
  const first = await cli(['demo', '--video', '--no-browser', '--json']);
  assert.equal(first.code, 0, first.stderr);
  const file = JSON.parse(first.stdout).path;
  assert.equal(file, srv.session.file);
  const initial = JSON.parse(disk());
  assert.equal(initial.lanes.length, 5);
  assert.equal(initial.bars, 8);
  assert.equal(initial.bpm, 100);
  const picture = initial.regions.find(r => r.type === 'video');
  assert.equal(picture.dur, 19.2);
  const firstNote = lane => initial.regions.find(r => r.lane === lane).notes[0].at;
  assert.equal(firstNote('m1'), 4.8);
  assert.equal(firstNote('m2'), 9.6);
  for (const asset of [picture.video, picture.poster, picture.src]) {
    assert.ok(fs.existsSync(path.join(path.dirname(file), asset)), asset);
  }
  await call('daw_track_set', { id: 'm2', gain: -8 });
  const edited = disk();
  const second = await call('daw_demo', { video: true });
  assert.notEqual(second.path, file);
  assert.equal(fs.readFileSync(file, 'utf8'), edited);
  assert.deepEqual(JSON.parse(disk()), initial);
  const audio = await cli(['demo', '--no-browser', '--json']);
  assert.equal(audio.code, 0);
  assert.equal(srv.session.project.lanes.length, 4);
});

test('a bad video cannot leave a blank project or replace an active score', async () => {
  const request = data => fetch(srv.url + '/api/score?name=' + encodeURIComponent('雪山.mp4'), {
    method: 'POST', headers: { 'X-SoundFrames': '1', 'Content-Type': 'application/octet-stream' }, body: data,
  });
  await call('daw_close');
  const files = () => fs.readdirSync(process.env.SOUNDFRAMES_PROJECTS).sort();
  const before = files();
  assert.equal((await request(Buffer.from('invalid video'))).status, 422);
  assert.deepEqual(files(), before);
  assert.equal(srv.session.open, false);
  const data = fs.readFileSync(path.join(ROOT, 'docs/media/sunday-sketch-scored.mp4'));
  const result = await request(data);
  assert.equal(result.status, 200);
  const { project, path: file } = await result.json();
  assert.equal(project.name, '雪山 · Score');
  assert.equal(project.bars, 8);
  assert.deepEqual(project.lanes.map(l => l.type), ['video', 'audio', 'midi']);
  assert.equal(project.regions.length, 1);
  assert.equal(project.regions[0].dur, 19.2);
  assert.deepEqual(fs.readFileSync(path.join(path.dirname(file), project.regions[0].video)), data);
  assert.equal((await request(data)).status, 409);
  assert.equal(srv.session.file, file);
  assert.equal(files().length, before.length + 1);
});

test('daw_score_video stages a local video, returns usable timing and opens a fresh project on repeat', async () => {
  await newProject();
  const prior = srv.session.file, saved = disk();
  const source = path.join(WORK, '配乐 练习.mp4');
  const bytes = fs.readFileSync(path.join(ROOT, 'docs/media/sunday-sketch-scored.mp4'));
  fs.writeFileSync(source, bytes);
  const r = await cli(['call', 'daw_score_video', JSON.stringify({ path: source }), '--json']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const score = JSON.parse(r.stdout);
  assert.equal(score.path, srv.session.file);
  assert.equal(score.name, '配乐 练习 · Score');
  assert.equal(score.url, srv.url);
  assert.equal(score.revision, srv.session.revision);
  assert.equal(fs.readFileSync(prior, 'utf8'), saved);
  assert.equal(score.bpm, 100);
  assert.equal(score.bars, 8);
  assert.equal(score.videoDurationSeconds, 19.2);
  assert.equal(score.projectDurationSeconds, score.bars * 240 / score.bpm);
  const project = JSON.parse(disk());
  const picture = project.regions.find(c => c.id === score.videoClipId);
  assert.equal(picture.lane, score.videoTrackId);
  assert.deepEqual(project.lanes.map(l => l.id), [score.videoTrackId, score.audioTrackId, score.midiTrackId]);
  assert.deepEqual(fs.readFileSync(path.join(path.dirname(score.path), picture.video)), bytes);
  await call('daw_clip_new', { lane: score.midiTrackId, at: 3, dur: 1, expected_revision: score.revision,
    notes: [{ at: 0, dur: 0.5, key: 60 }] });
  const edited = disk();
  const second = await call('daw_score_video', { path: source });
  assert.notEqual(second.path, score.path);
  assert.equal(second.path, srv.session.file);
  assert.equal(fs.readFileSync(score.path, 'utf8'), edited);
  assert.deepEqual(fs.readFileSync(source), bytes);
});

test('failed local scoring leaves the current project, original file and project list unchanged', async () => {
  await newProject();
  const active = srv.session.file, saved = disk(), revision = srv.session.revision;
  const files = () => fs.readdirSync(process.env.SOUNDFRAMES_PROJECTS).sort();
  const before = files();
  const invalid = path.join(WORK, 'bad.mp4');
  fs.writeFileSync(invalid, 'invalid video');
  await assert.rejects(call('daw_score_video', { path: 'bad.mp4' }), e => e.code === 'INVALID_ARGUMENTS');
  await assert.rejects(call('daw_score_video', { path: path.join(WORK, 'absent.mp4') }), e => e.code === 'VIDEO_NOT_FOUND');
  await assert.rejects(call('daw_score_video', { path: invalid }), e => e.status === 422);
  assert.equal(srv.session.file, active);
  assert.equal(srv.session.revision, revision);
  assert.equal(disk(), saved);
  assert.deepEqual(files(), before);
  assert.equal(fs.readFileSync(invalid, 'utf8'), 'invalid video');
});

test('score export rejects missing music, video tracks and stale revisions before writing output', async () => {
  await newProject();
  await assert.rejects(call('daw_export_score'), e => e.code === 'VIDEO_REQUIRED');
  const score = await call('daw_score_video', { path: path.join(ROOT, 'docs/media/sunday-sketch-scored.mp4') });
  const directory = path.join(WORK, 'invalid-score-exports');
  await assert.rejects(call('daw_export_score', { directory }), e => e.code === 'NO_MUSIC');
  for (const music_tracks of [[], ['unknown'], [score.midiTrackId, score.videoTrackId]]) {
    await assert.rejects(call('daw_export_score', { directory, music_tracks }), e => e.code === 'INVALID_ARGUMENTS');
  }
  await assert.rejects(call('daw_export_score', { directory, expected_revision: score.revision - 1 }),
    e => e.code === 'REVISION_CONFLICT');
  await call('daw_clip_new', { lane: score.midiTrackId, at: 0, dur: 1, notes: [{ at: 0, dur: 0.5, key: 60 }] });
  await call('daw_track_set', { id: score.midiTrackId, muted: true });
  await assert.rejects(call('daw_export_score', { directory }), e => e.code === 'NO_MUSIC');
  assert.ok(!fs.existsSync(directory));
});

test('score WAV and stems isolate music without touching the video mix, history or previous exports', async () => {
  const { midiTrackId, audioTrackId, videoTrackId } = await call('daw_score_video', {
    path: path.join(ROOT, 'docs/media/sunday-sketch-scored.mp4'),
  });
  await call('daw_clip_new', { lane: midiTrackId, at: 3, dur: 1, notes: [{ at: 0, dur: 0.5, key: 60 }] });
  const music = await call('daw_import', { path: path.join(ROOT, 'docs/media/sunday-sketch.mp3'), lane: audioTrackId });
  assert.equal(music.dur, 19.2, 'MP3 encoder padding must not add another bar');
  assert.equal(srv.session.project.bars, 8);
  await call('daw_track_set', { id: videoTrackId, solo: true });
  const { session } = srv;
  const snapshot = () => structuredClone([disk(), session.project, session.revision, session.undoStack, session.redoStack]);
  const original = snapshot();
  await assert.rejects(call('daw_export_score', { directory: './relative' }), e => e.code === 'INVALID_ARGUMENTS');
  await assert.rejects(call('daw_export_score', { directory: session.file }), e => e.code === 'OUTPUT_DIRECTORY');
  const args = { stems: true, expected_revision: session.revision };
  const cliResult = await cli(['call', 'daw_export_score', JSON.stringify(args), '--json']);
  assert.equal(cliResult.code, 0, cliResult.stdout + cliResult.stderr);
  const score = JSON.parse(cliResult.stdout);
  assert.equal(score.passed, true);
  assert.equal(score.projectPath, session.file);
  assert.equal(score.durationSeconds, 19.2);
  assert.ok(Number.isFinite(score.lufs) && score.truePeakDbtp < 0);
  assert.deepEqual(score.musicTracks, [midiTrackId]);
  assert.deepEqual(score.stems.map(s => path.basename(s)), [midiTrackId + '.wav']);
  assert.ok(fs.existsSync(score.stems[0]));
  assert.equal(path.dirname(path.dirname(score.output)), path.join(session.root, 'exports'));
  // The source video and added audio both have sound before the first MIDI note.
  const soundAtStart = bytes => {
    const start = bytes.indexOf('data') + 8;
    assert.ok(start > 8);
    return bytes.subarray(start, start + 2 * 48000 * 2 * 3).some(Boolean);
  };
  const first = fs.readFileSync(score.output);
  assert.equal(soundAtStart(first), false);
  const second = await call('daw_export_score', { music_tracks: [audioTrackId] });
  assert.equal(second.passed, true);
  assert.deepEqual(second.musicTracks, [audioTrackId]);
  assert.deepEqual(second.stems, []);
  assert.equal(soundAtStart(fs.readFileSync(second.output)), true);
  assert.notEqual(path.dirname(score.output), path.dirname(second.output));
  assert.deepEqual(fs.readFileSync(score.output), first);
  assert.deepEqual(snapshot(), original);
});
