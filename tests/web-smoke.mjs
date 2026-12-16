#!/usr/bin/env node
// End-to-end checks for the web server API, SSE, CLI and MCP bridge against the real engine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.mkdirSync(path.join(ROOT, '.runtime'), { recursive: true });
const WORK = fs.mkdtempSync(path.join(ROOT, '.runtime', 'web-test-'));
process.env.SOUNDFRAMES_HOME = path.join(WORK, 'home');
process.env.SOUNDFRAMES_PROJECTS = path.join(WORK, 'projects');
const { startServer } = await import('../server/index.mjs');
const checks = [];
const check = (name, ok = true) => { if (!ok) throw new Error('FAIL ' + name); checks.push(name); console.log('PASS', name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FFMPEG = process.env.SOUNDFRAMES_FFMPEG || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');

const srv = await startServer({ port: 0, open: false, quiet: true });
const base = srv.url;
const api = async (method, route, body, headers = {}) => {
  const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-SoundFrames': '1', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data };
};
const ok = async (method, route, body) => { const r = await api(method, route, body); if (r.status !== 200) throw new Error(`${method} ${route} → ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const status = () => ok('GET', '/api/status');
const waitPlan = async (n, timeout = 60000) => { const t = Date.now(); while (Date.now() - t < timeout) { const s = await status(); if (s.plan && s.plan.revision === s.structuralRevision && (n === undefined || s.plan.clips.length === n) && !s.preparing) return s.plan; await sleep(150); } throw new Error('plan not ready'); };
// The server runs in this process, so the CLI must be spawned asynchronously (spawnSync would deadlock).
const cli = (args, expect = 0) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'soundframes-web.mjs'), ...args, '--json'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code) => { if (code !== expect) return reject(new Error(`cli ${args.join(' ')} → ${code}\n${out}\n${err}`)); try { resolve(JSON.parse(out)); } catch { resolve({ raw: out }); } });
});

try {
  let s = await status();
  check('server starts without a project', s.open === false && s.version);
  const projectDir = path.join(WORK, 'Session');
  s = await ok('POST', '/api/new', { dir: projectDir, name: 'Smoke', bpm: 120, bars: 2 });
  check('new project has one audio and one instrument track', s.project.lanes.map((l) => l.type).join() === 'audio,midi');
  const lane = (await ok('POST', '/api/lane', { type: 'midi', name: 'Keys 2' })).lane;
  check('track added through API', lane.id === 'm2' && lane.name === 'Keys 2');
  const r1 = (await ok('POST', '/api/region/midi', { lane: 'm1', at: 0, dur: 2 })).region;
  check('empty MIDI clip created', r1.id === 'r1' && r1.type === 'midi');
  await ok('PUT', `/api/region/${r1.id}/notes`, { notes: [{ at: 0, dur: 0.5, key: 60, velocity: 100 }, { at: 0.5, dur: 0.5, key: 64, velocity: 90 }] });
  let p = (await ok('GET', '/api/project')).project;
  check('notes written and validated', p.regions[0].notes.length === 2 && p.regions[0].notes[1].key === 64);
  await ok('PATCH', '/api/lane/m1', { gain: -6, pan: 0.25 });
  p = (await ok('GET', '/api/project')).project;
  check('track gain and pan applied', p.lanes[1].gain === -6 && p.lanes[1].pan === 0.25);
  await ok('POST', '/api/undo');
  p = (await ok('GET', '/api/project')).project;
  check('undo restores previous state', p.lanes[1].gain === 0);
  await ok('POST', '/api/redo');
  p = (await ok('GET', '/api/project')).project;
  check('redo reapplies the edit', p.lanes[1].gain === -6);
  await ok('POST', '/api/lane/m1/move', { before: 'a1' });
  p = (await ok('GET', '/api/project')).project;
  check('a track can be moved before another', p.lanes[0].id === 'm1' && p.lanes[1].id === 'a1');
  await ok('POST', '/api/undo');
  p = (await ok('GET', '/api/project')).project;
  check('undo restores the track order', p.lanes[0].id === 'a1' && p.lanes[1].id === 'm1');
  const bad = await api('PUT', '/api/project', { project: { ...p, lanes: p.lanes.map((l, i) => (i === 0 ? { ...l, gain: 999 } : l)) } });
  check('invalid whole-project write is rejected with the engine message', bad.status === 422 && /gain/i.test(bad.data.error));
  const wav = path.join(WORK, 'tone.wav');
  const ff = spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=1', '-af', 'volume=0.5', '-ac', '2', wav]);
  if (ff.status !== 0) throw new Error('ffmpeg missing: ' + ff.stderr);
  const imp = await ok('POST', '/api/import', { paths: [wav], lane: 'a1', at: 0.5 });
  check('audio import copies the file into the project assets', imp.regions[0].src.startsWith('assets/') && fs.existsSync(path.join(projectDir, imp.regions[0].src)));
  const up = await fetch(`${base}/api/upload?name=upload.wav&kind=audio&lane=a1&at=0`, { method: 'POST', headers: { 'X-SoundFrames': '1', 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(wav) });
  const upData = await up.json();
  check('browser upload imports a clip', up.status === 200 && upData.region.type === 'audio');
  const plan = await waitPlan(3);
  check('preparation produces a clip per region with peaks and URLs', plan.clips.length === 3 && plan.clips.every((c) => c.url && c.peaks.length === 1024));
  const clipRes = await fetch(base + plan.clips.find((c) => c.id === 'r1').url);
  const clipBuf = Buffer.from(await clipRes.arrayBuffer());
  check('clip WAV streams as float32 stereo 48 kHz', clipRes.status === 200 && clipBuf.toString('ascii', 0, 4) === 'RIFF' && clipBuf.readUInt16LE(22) === 2 && clipBuf.readUInt32LE(24) === 48000);
  // video: a video track, an mp4 import that demuxes its sound, range-served assets for the preview
  const mp4 = path.join(WORK, 'shot.mp4');
  const ffv = spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4]);
  if (ffv.status !== 0) throw new Error('ffmpeg video encode failed: ' + ffv.stderr);
  const vl = await ok('POST', '/api/lane', { type: 'video', name: 'Picture' });
  check('a video track can be added', vl.lane.type === 'video' && vl.lane.name === 'Picture');
  const vi = await ok('POST', '/api/import', { paths: [mp4], at: 1 });
  const vr = vi.regions[0];
  check('an mp4 import lands on the video track with its sound demuxed into the project', vr.type === 'video' && vr.lane === vl.lane.id && vr.at === 1 && vr.video.startsWith('assets/') && vr.src.endsWith('.sound.wav') && vr.poster.endsWith('.poster.jpg') && ['video', 'src', 'poster'].every((k) => fs.existsSync(path.join(projectDir, vr[k]))));
  const ranged = await fetch(`${base}/api/asset/${vr.video}`, { headers: { Range: 'bytes=0-99' } });
  check('video assets stream with range support for the preview', ranged.status === 206 && ranged.headers.get('content-type') === 'video/mp4' && ranged.headers.get('content-range')?.startsWith('bytes 0-99/') && (await ranged.arrayBuffer()).byteLength === 100);
  const outside = await fetch(`${base}/api/asset/..%2Fsoundframes.json`);
  check('asset streaming is confined to the project assets folder', outside.status === 404);
  const vplan = await waitPlan(4);
  check('the video clip is prepared like audio so it plays and exports in sync', vplan.clips.some((c) => c.id === vr.id && c.peaks.some((v) => v > 0)));
  await ok('DELETE', `/api/region/${vr.id}`);
  await ok('DELETE', `/api/lane/${vl.lane.id}`);
  await waitPlan(3);
  // SSE + transport
  const events = [];
  const ctrl = new AbortController();
  const sse = fetch(base + '/api/events', { signal: ctrl.signal }).then(async (res) => { const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''; while (true) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /event: (\S+)/.exec(chunk)?.[1]; const data = /data: (.*)/.exec(chunk)?.[1]; if (ev) events.push({ ev, data: data ? JSON.parse(data) : null }); } } }).catch(() => {});
  await sleep(300);
  check('SSE hello carries the project snapshot', events.some((e) => e.ev === 'hello' && e.data.project?.name === 'Smoke'));
  await ok('POST', '/api/transport', { action: 'play', position: 0.25 });
  await sleep(200);
  check('transport command is pushed to browsers', events.some((e) => e.ev === 'transport' && e.data.action === 'play' && e.data.position === 0.25));
  await ok('POST', '/api/transport/state', { playing: true, position: 1.25, client: 'test' });
  s = await status();
  check('browser-reported transport state is visible in status', s.transport.playing === true && s.transport.position === 1.25 && s.clients === 1);
  await ok('PATCH', '/api/lane/a1', { name: '鼓' });
  await sleep(100);
  check('state events broadcast edits with labels', events.some((e) => e.ev === 'state' && e.data.project.lanes[0].name === '鼓'));
  await ok('POST', '/api/transport', { action: 'record', position: 1 });
  await sleep(150);
  check('record command is pushed to browsers', events.some((e) => e.ev === 'transport' && e.data.action === 'record' && e.data.position === 1));
  ctrl.abort();
  // recording helpers: record transport action relays to browsers; recorded MIDI clips land in one undo step
  const undoBefore = (await status()).canUndo;
  const take = (await ok('POST', '/api/region/midi', { lane: 'm1', at: 4, dur: 2, name: '录音 1', notes: [{ at: 0.1, dur: 0.4, key: 62, velocity: 100 }, { at: 1, dur: 0.5, key: 65, velocity: 80 }] })).region;
  check('recorded take creates a clip with its notes', take.name === '录音 1' && take.notes.length === 2 && take.notes[1].key === 65);
  await ok('POST', '/api/undo');
  p = (await ok('GET', '/api/project')).project;
  check('recorded take is a single undo step', !p.regions.some((r) => r.id === take.id));
  await ok('POST', '/api/redo');
  // mono float32 WAV upload (the shape of a browser recording)
  const monoFrames = 24000, mono = Buffer.alloc(44 + monoFrames * 4);
  mono.write('RIFF', 0); mono.writeUInt32LE(36 + monoFrames * 4, 4); mono.write('WAVE', 8); mono.write('fmt ', 12); mono.writeUInt32LE(16, 16); mono.writeUInt16LE(3, 20); mono.writeUInt16LE(1, 22); mono.writeUInt32LE(48000, 24); mono.writeUInt32LE(48000 * 4, 28); mono.writeUInt16LE(4, 32); mono.writeUInt16LE(32, 34); mono.write('data', 36); mono.writeUInt32LE(monoFrames * 4, 40);
  for (let i = 0; i < monoFrames; i++) mono.writeFloatLE(Math.sin(i / 48000 * 440 * 2 * Math.PI) * 0.4, 44 + i * 4);
  const rec = await fetch(`${base}/api/upload?name=${encodeURIComponent('录音 2.wav')}&kind=audio&lane=a1&at=1.25`, { method: 'POST', headers: { 'X-SoundFrames': '1', 'Content-Type': 'application/octet-stream' }, body: mono });
  const recData = await rec.json();
  check('mono float32 recording uploads as an audio clip at the take position', rec.status === 200 && recData.region.name === '录音 2' && Math.abs(recData.region.dur - 0.5) < 1e-6 && recData.region.at === 1.25);
  await ok('DELETE', `/api/region/${recData.region.id}`);
  // region operations
  const dup = (await ok('POST', `/api/region/${r1.id}/duplicate`, {})).region;
  check('duplicate places the copy right after the original', Math.abs(dup.at - 2) < 1e-9);
  const audioRegion = imp.regions[0];
  const split = (await ok('POST', `/api/region/${audioRegion.id}/split`, { at: audioRegion.at + 0.4 })).region;
  check('split keeps source offsets', Math.abs(split.offset - 0.4) < 1e-9 && Math.abs(split.at - (audioRegion.at + 0.4)) < 1e-9);
  const loopErr = await api('POST', `/api/region/${r1.id}/split`, { at: 1 });
  await ok('PATCH', `/api/region/${r1.id}`, { loop: true });
  const loopSplit = await api('POST', `/api/region/${r1.id}/split`, { at: 1 });
  check('looping clip refuses to split with a plain-language message', loopSplit.status === 422 && /循环/.test(loopSplit.data.error));
  await ok('PATCH', `/api/region/${r1.id}`, { loop: false });
  await ok('POST', '/api/tempo', { bpm: 60 });
  p = (await ok('GET', '/api/project')).project;
  check('tempo change rescales MIDI timing', p.bpm === 60 && Math.abs(p.regions[0].notes[1].at - 1) < 1e-9);
  await ok('POST', '/api/tempo', { bpm: 120 });
  await ok('POST', '/api/loop', { enabled: true, start: 0, end: 4 });
  await ok('POST', '/api/master', { gain: -4 });
  p = (await ok('GET', '/api/project')).project;
  check('loop and master settings persist', p.loop.enabled && p.loop.end === 4 && p.master.gain === -4);
  // external edit detection
  const file = path.join(projectDir, 'soundframes.json');
  const ext = JSON.parse(fs.readFileSync(file, 'utf8')); ext.name = 'Renamed outside';
  fs.writeFileSync(file, JSON.stringify(ext, null, 2) + '\n');
  await sleep(1500);
  s = await status();
  check('external file edits are picked up', s.project.name === 'Renamed outside');
  // CSRF guard
  const csrf = await fetch(base + '/api/tempo', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{"bpm":90}' });
  check('cross-site mutations are refused', csrf.status === 403);
  // export
  await waitPlan();
  const out = path.join(WORK, 'mix.wav');
  const exp = await ok('POST', '/api/export', { output: out, stems: true });
  check('export writes a 24-bit WAV with stems and a loudness report', exp.result.bits === 24 && fs.existsSync(out) && exp.result.stems.length === 3 && 'lufs' in exp.result.analysis);
  const chk = await ok('POST', '/api/check', { output: out });
  check('check passes on the fresh export', chk.passed === true);
  // CLI against the running server
  const st = await cli(['status']);
  check('cli status sees the running server and project', st.running && st.path === file);
  const added = await cli(['lane', 'add', 'audio', '--name', 'CLI lane']);
  check('cli engine verbs route through the server', added.state && added.state.lanes.some((l) => l.name === 'CLI lane'));
  s = await status();
  check('server state follows cli edits (undoable)', s.project.lanes.some((l) => l.name === 'CLI lane') && s.canUndo);
  const tr = await cli(['seek', '2:1'], 1);
  check('cli seek accepts bar:beat positions', tr.action === 'seek' && Math.abs(tr.position - 2) < 1e-9);
  const ex2 = await cli(['export', path.join(WORK, 'cli.wav'), '--no-stems']);
  check('cli export returns the analysis', ex2.output === path.join(WORK, 'cli.wav') && ex2.stems.length === 0);
  await cli(['undo']);
  s = await status();
  check('cli undo works', !s.project.lanes.some((l) => l.name === 'CLI lane'));
  // MCP
  const mcp = spawn(process.execPath, [path.join(ROOT, 'bin', 'soundframes-web.mjs'), 'mcp'], { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const replies = [];
  let mbuf = '';
  mcp.stdout.on('data', (d) => { mbuf += d; let i; while ((i = mbuf.indexOf('\n')) >= 0) { const line = mbuf.slice(0, i); mbuf = mbuf.slice(i + 1); if (line.trim()) replies.push(JSON.parse(line)); } });
  const call = (id, method, params) => { mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); return waitReply(id); };
  const waitReply = async (id) => { const t = Date.now(); while (Date.now() - t < 60000) { const r = replies.find((x) => x.id === id); if (r) return r; await sleep(30); } throw new Error('mcp timeout ' + id); };
  const init = await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  check('mcp initialize answers with server info', init.result.serverInfo.name === 'minimal-daw' && init.result.protocolVersion === '2025-06-18');
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await call(2, 'tools/list', {});
  check('mcp lists the daw tools with schemas', list.result.tools.length >= 35 && list.result.tools.every((t) => t.inputSchema.type === 'object'));
  const stat = await call(3, 'tools/call', { name: 'daw_status', arguments: {} });
  const statJson = JSON.parse(stat.result.content[0].text);
  check('mcp daw_status reports the open project', statJson.running && statJson.project.name === 'Renamed outside');
  const add = await call(4, 'tools/call', { name: 'daw_track_add', arguments: { type: 'midi', name: 'Agent keys' } });
  const addJson = JSON.parse(add.result.content[0].text);
  const clip = await call(5, 'tools/call', { name: 'daw_clip_new', arguments: { lane: addJson.id, at: '1:1', dur: '4b', name: 'Agent clip' } });
  const clipJson = JSON.parse(clip.result.content[0].text);
  await call(6, 'tools/call', { name: 'daw_notes_set', arguments: { clip: clipJson.id, unit: 'beats', notes: [{ at: 0, dur: 1, key: 60 }, { at: 1, dur: 1, key: 64 }, { at: 2, dur: 2, key: 67, velocity: 80 }] } });
  const notes = await call(7, 'tools/call', { name: 'daw_notes_get', arguments: { clip: clipJson.id } });
  const notesJson = JSON.parse(notes.result.content[0].text);
  check('mcp writes notes in beats and reads them back', notesJson.notes.length === 3 && notesJson.notes[2].atBeats === 2 && notesJson.notes[2].velocity === 80);
  const bad2 = await call(8, 'tools/call', { name: 'daw_clip_set', arguments: { id: 'nope', at: 0 } });
  check('mcp tool errors are returned as isError content', bad2.result.isError === true && /片段|not found/i.test(bad2.result.content[0].text));
  const play = await call(9, 'tools/call', { name: 'daw_play', arguments: { at: '1:1' } });
  check('mcp play does not claim execution without a browser', play.result.isError === true && JSON.parse(play.result.content[0].text).executed === false);
  const exp3 = await call(10, 'tools/call', { name: 'daw_export', arguments: { output: path.join(WORK, 'agent.wav'), stems: false } });
  const exp3Json = JSON.parse(exp3.result.content[0].text);
  check('mcp export returns loudness and true peak from the file', fs.existsSync(exp3Json.output) && 'lufs' in exp3Json && 'truePeakDbtp' in exp3Json);
  const res = await call(11, 'resources/read', { uri: 'soundframes://project' });
  check('mcp project resource is readable', JSON.parse(res.result.contents[0].text).kind === 'minimal-daw');
  mcp.stdin.end(); mcp.kill();
  // VST3 (optional, real plugin)
  const vstLib = await ok('GET', '/api/vst/library');
  const effect = '/Library/Audio/Plug-Ins/VST3/Surge XT Effects.vst3';
  if (vstLib.host && fs.existsSync(effect)) {
    const completedFreezes = new Set();
    srv.session.on('freeze', (state) => {
      if (state.signature && !state.busy) completedFreezes.add(state.signature);
    });
    const scan = await ok('POST', '/api/vst/scan', { paths: [effect] });
    const d = scan.found.find((x) => !x.instrument);
    check('vst3 scan finds the effect through the isolated helper', !!d);
    await ok('POST', '/api/vst/chain/a1', { plugins: [`${d.path}:${d.cid}`] });
    p = (await ok('GET', '/api/project')).project;
    const inst = p.lanes[0].plugins[0];
    check('effect inserted into the track chain', p.lanes[0].plugins.length === 1 && inst.name === d.name);
    const t0 = Date.now(); let fz, st2;
    while (Date.now() - t0 < 180000) { st2 = await status(); fz = st2.freeze; if ((fz.lanes.a1 || fz.native) && !fz.busy && fz.revision === st2.structuralRevision && st2.plan?.revision === st2.structuralRevision) break; await sleep(300); }
    if (vstLib.capabilities?.play) {
      check('a project with VST3 plugins hands playback to the native player', fz.native === true && st2.player.active === true);
      const played = await ok('POST', '/api/transport', { action: 'play', position: 0.25 });
      check('transport executes natively without a browser', played.executed === true && played.native === true);
      await sleep(400);
      st2 = await status();
      check('native playback advances the transport and reports it', st2.transport.playing === true && st2.transport.position > 0.3 && st2.player.playing === true);
      await ok('PATCH', `/api/vst/plugin/${inst.id}`, { action: 'bypass' });
      p = (await ok('GET', '/api/project')).project;
      check('bypass toggles', p.lanes[0].plugins[0].bypass === true);
      await sleep(300);
      st2 = await status();
      check('playback keeps running through the bypass edit', st2.transport.playing === true && st2.freeze.native === true);
      const stopped = await ok('POST', '/api/transport', { action: 'stop' });
      check('native stop returns to the start', stopped.executed === true && (await status()).transport.position === 0);
      await ok('PATCH', `/api/vst/plugin/${inst.id}`, { action: 'bypass', value: false });
      await sleep(500);
      check('a bypassed-only chain still plays natively', (await status()).freeze.native === true);
      const off = await ok('POST', '/api/player', { enabled: false });
      const t1 = Date.now();
      while (Date.now() - t1 < 180000) { st2 = await status(); fz = st2.freeze; if (fz.lanes.a1 && !fz.busy && st2.plan?.revision === st2.structuralRevision) break; await sleep(300); }
      check('switching native playback off falls back to frozen stems', off.enabled === false && !!fz.lanes.a1 && fz.native === false);
      const stem = await fetch(base + fz.lanes.a1);
      const stemBuf = Buffer.from(await stem.arrayBuffer());
      check('frozen stem streams as WAV', stem.status === 200 && stemBuf.toString('ascii', 0, 4) === 'RIFF');
      await ok('POST', '/api/player', { enabled: true });
    } else {
      check('web playback freezes the VST3 track into a stem', !!(fz && fz.lanes.a1));
      const stem = await fetch(base + fz.lanes.a1);
      const stemBuf = Buffer.from(await stem.arrayBuffer());
      check('frozen stem streams as WAV', stem.status === 200 && stemBuf.toString('ascii', 0, 4) === 'RIFF');
      await ok('PATCH', `/api/vst/plugin/${inst.id}`, { action: 'bypass' });
      p = (await ok('GET', '/api/project')).project;
      check('bypass toggles', p.lanes[0].plugins[0].bypass === true);
    }
    check('freeze completion clears the browser busy indicator', completedFreezes.has(fz.signature));
    await ok('PATCH', `/api/vst/plugin/${inst.id}`, { action: 'remove' });
    p = (await ok('GET', '/api/project')).project;
    check('plugin removed', p.lanes[0].plugins.length === 0);
  } else console.log('SKIP vst3 checks (helper or Surge XT Effects not available)');
  fs.writeFileSync(path.join(ROOT, '.runtime', 'web-test-results.json'), JSON.stringify({ passed: true, count: checks.length, checks, workspace: WORK }, null, 2));
  console.log(`${checks.length} web checks passed.`);
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch {}
} catch (e) {
  console.error(e.stack || e.message);
  fs.writeFileSync(path.join(ROOT, '.runtime', 'web-test-results.json'), JSON.stringify({ passed: false, count: checks.length, checks, error: e.message, workspace: WORK }, null, 2));
  process.exitCode = 1;
} finally {
  srv.close();
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
