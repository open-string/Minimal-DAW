// Exercise the helper-process lifecycle without depending on an installed third-party plugin.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, after } from 'node:test';
import { act, connect } from '../web/js/api.js';
import { S, fmtTime } from '../web/js/state.js';
import { patchProject } from '../web/js/timeline.js';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-editor-test-'));
const helper = path.join(work, 'host.mjs');
fs.writeFileSync(helper, `#!${process.execPath}
import fs from 'node:fs';
const args = process.argv;
const config = JSON.parse(fs.readFileSync(args[args.indexOf('--editor') + 1]));
const result = args[args.indexOf('--result') + 1];
const finish = (value, code = 0) => { fs.writeFileSync(result, JSON.stringify(value)); process.exit(code); };
if (config.name === 'fail') finish({ error: 'Editor attachment failed' }, 2);
if (config.name === 'legacy') finish({ component: 'old-state' });
if (config.name === 'timeout') setInterval(() => {}, 1000);
else {
  // Third-party plugins may print their own logs and split the readiness message across chunks.
  console.log('plugin initialization log');
  setTimeout(() => process.stdout.write('soundframes-editor-'), 30);
  setTimeout(() => process.stdout.write('ready\\n'), 60);
  setTimeout(() => config.name === 'crash' ? process.exit(2) : finish({ component: 'edited-state' }), 250);
}
`, { mode: 0o755 });
process.env.SOUNDFRAMES_HOST = helper;
const { openEditor } = await import('../server/vst.mjs');
after(() => fs.rmSync(work, { recursive: true, force: true }));

test('scoring cues round across minute boundaries without displaying 60 seconds', () => {
  assert.equal(fmtTime(59.994), '00:59.99');
  assert.equal(fmtTime(59.999), '01:00.00');
  assert.equal(fmtTime(3599.999), '60:00.00');
});
test('startup failures reject instead of reporting an opened editor', async () => {
  await assert.rejects(openEditor({ name: 'fail' }), /Editor attachment failed/);
});
test('readiness and saved state are separate lifecycle events', async () => {
  const editor = await openEditor({ name: 'success' });
  const pending = await Promise.race([editor.closed.then(() => false), new Promise(r => setTimeout(() => r(true), 25))]);
  assert.equal(pending, true);
  assert.deepEqual(await editor.closed, { component: 'edited-state' });
});
test('a crash after readiness rejects the state promise', async () => {
  const editor = await openEditor({ name: 'crash' });
  await assert.rejects(editor.closed, /插件窗口异常退出/);
});
test('an unresponsive helper has a bounded startup timeout', async () => {
  await assert.rejects(openEditor({ name: 'timeout' }, { startupTimeout: 100 }), /启动超时/);
});
test('legacy helpers cannot claim that a responsive window opened', async () => {
  await assert.rejects(openEditor({ name: 'legacy' }), /未能完成启动/);
});

// Exercise both possible orderings of the HTTP acknowledgement and the SSE snapshot.

function simulatedBrowser(t) {
  const handlers = new Map(), requests = [];
  const previous = globalThis.EventSource;
  globalThis.EventSource = class { addEventListener(name, handle) { handlers.set(name, handle); } };
  t.after(() => { globalThis.EventSource = previous; });
  t.mock.method(globalThis, 'fetch', (route, { headers, body }) => new Promise(resolve => {
    requests.push({ route, headers, body: JSON.parse(body || '{}'), reply: (data, status = 200) => resolve(Response.json(data, { status })) });
  }));
  connect();
  const project = '/tmp/作品 100%/soundframes.json';
  const state = (revision, gain, file = project) => handlers.get('state')({ data: JSON.stringify({
    path: file, revision, project: { lanes: [{ id: 'a1', gain }], regions: [{ id: 'r1' }], master: {}, loop: {} },
  }) });
  state(1, 0);
  return { state, requests, project, close: () => handlers.get('closed')({ data: '{}' }) };
}

test('timeline replacement sends the gesture revision and the encoded project path', async t => {
  const { requests, state, project } = simulatedBrowser(t);
  state(2, -3);
  const edit = patchProject('Move', p => { p.regions[0].at = 3; }, 1);
  assert.equal(requests[0].headers['If-Match'], '1');
  assert.equal(requests[0].headers['X-SoundFrames-Project-Encoding'], 'uri');
  assert.equal(decodeURIComponent(requests[0].headers['X-SoundFrames-Project']), project);
  assert.equal(requests[0].body.project.regions[0].at, 3);
  assert.equal(S.project.regions[0].at, undefined);
  requests[0].reply({ revision: 3 });
  await edit;
});

test('an immediate undo wins over a local fader preview regardless of response order', async t => {
  const { requests, state } = simulatedBrowser(t);
  const first = act.setLane('a1', { gain: -8 });
  state(2, -8); state(3, 0);
  requests[0].reply({ revision: 2 });
  await first;
  assert.equal(S.project.lanes[0].gain, 0);
  const second = act.setLane('a1', { gain: -4 });
  requests[1].reply({ revision: 4 });
  await second;
  state(3, 0);
  assert.equal(S.project.lanes[0].gain, -4);
  state(4, -4); state(5, 0);
  assert.equal(S.project.lanes[0].gain, 0);
  assert.equal(S.overrides.size, 0);
});

test('switching projects cancels queued faders and clears stale clip selection', async t => {
  const { requests, state, close } = simulatedBrowser(t);
  S.sel.region = 'r1'; S.sel.regions.add('r1'); S.sel.notes.add(0);
  act.setLane('a1', { gain: -4 }, 'Gain', { live: true });
  act.setLane('a1', { gain: -9 }, 'Gain', { live: true });
  state(3, -1, '/tmp/second/soundframes.json');
  requests[0].reply({ revision: 2 });
  await new Promise(resolve => setTimeout(resolve, 170));
  assert.equal(requests.length, 1);
  assert.equal(S.project.lanes[0].gain, -1);
  assert.equal(S.sel.region, null);
  assert.equal(S.sel.regions.size + S.sel.notes.size, 0);
  close();
  assert.equal(S.sel.lane, null);
  assert.equal(S.project, null);
});
