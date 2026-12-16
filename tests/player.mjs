// Native real-time player (soundframes-host --play): protocol, transport, reload continuity and,
// with Surge XT Effects installed, in-place bypass. Skips when the helper is not built.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test, after } from 'node:test';
const ROOT = path.resolve(import.meta.dirname, '..');
// The engine imports util.mjs, which captures CONFIG_DIR at module load.
fs.mkdirSync(path.join(ROOT, '.runtime'), { recursive: true });
const isolated = fs.mkdtempSync(path.join(ROOT, '.runtime', 'player-home-'));
process.env.SOUNDFRAMES_HOME = isolated;
after(() => fs.rmSync(isolated, { recursive: true, force: true }));
const { findHost, engine } = await import('../server/engine.mjs');
const { NativePlayer, mixSnapshot, bypassChanges } = await import('../server/player.mjs');
const host = findHost();
const caps = host ? JSON.parse(spawnSync(host, ['--capabilities'], { encoding: 'utf8' }).stdout || '{}') : {};
const FFMPEG = process.env.SOUNDFRAMES_FFMPEG || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function readWav(file) {
  const b = fs.readFileSync(file); let off = 12, at = 0, len = 0;
  while (off + 8 <= b.length) { const id = b.toString('ascii', off, off + 4), size = b.readUInt32LE(off + 4); if (id === 'data') { at = off + 8; len = size; break; } off += 8 + size + (size & 1); }
  const frames = Math.floor(len / 8); let peak = 0; for (let i = 0; i < frames * 2; i++) peak = Math.max(peak, Math.abs(b.readFloatLE(at + i * 4)));
  return { frames, peak };
}

test('mix snapshot and bypass diff describe live changes', () => {
  const a = { bpm: 120, bars: 4, loop: { enabled: false, start: 0, end: 16 }, master: { gain: -3 }, lanes: [{ id: 'a1', gain: -6, pan: 0.2, muted: false, solo: false, plugins: [{ id: 'p1', bypass: false }] }] };
  const b = structuredClone(a); b.lanes[0].plugins[0].bypass = true;
  assert.deepEqual(mixSnapshot(a), { bpm: 120, bars: 4, loop: a.loop, master: { gain: -3 }, lanes: [{ id: 'a1', gain: -6, pan: 0.2, muted: false, solo: false }] });
  assert.deepEqual(bypassChanges(a, b), { p1: true });
  assert.deepEqual(bypassChanges(b, b), {});
});

test('the native player runs a prepared project and follows transport commands', { skip: !caps.play && 'soundframes-host with --play not built' }, async () => {
  const work = fs.mkdtempSync(path.join(ROOT, '.runtime', 'player-'));
  const wav = path.join(work, 'tone.wav');
  const ff = spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=1.5', '-af', 'volume=0.5', '-ac', '2', wav]);
  assert.equal(ff.status, 0, 'ffmpeg');
  const file = path.join(work, 'soundframes.json');
  await engine(['init', '--name', 'Player', '--bpm', '120', '--bars', '4'], { project: file });
  await engine(['audio', 'add', wav, '--lane', 'a1', '--at', '0.25'], { project: file });
  const plan = await engine(['prepare'], { project: file });
  const project = JSON.parse(fs.readFileSync(file, 'utf8'));
  const capture = path.join(work, 'capture.wav');
  const player = new NativePlayer({ dir: path.join(work, 'player'), capture });
  const positions = [];
  player.on('position', (st) => positions.push(st));
  let ended = 0; player.on('ended', () => ended++);
  const loaded = await player.load(project, plan, { revision: 1 });
  assert.equal(loaded.ok, true); assert.equal(loaded.lanes, 2);
  assert.ok(player.active);
  player.play(0);
  await sleep(700);
  assert.ok(player.state.playing && player.state.position > 0.5 && player.state.position < 1.2, `position ${player.state.position}`);
  player.pause();
  await sleep(150);
  const paused = player.state.position;
  assert.equal(player.state.playing, false);
  await sleep(200);
  assert.equal(player.state.position, paused, 'pause holds the position');
  player.seek(0.5); player.play();
  await sleep(300);
  assert.ok(player.state.playing && player.state.position >= 0.7, `resumed at ${player.state.position}`);
  // a reload while playing keeps the transport running
  const again = await player.load(project, plan, { revision: 2 });
  assert.equal(again.ok, true);
  await sleep(200);
  assert.ok(player.state.playing, 'playback continues through a reload');
  player.update({ ...project, lanes: project.lanes.map((l) => ({ ...l, muted: true })) });
  await sleep(200);
  assert.ok(player.state.peak[0] < 1e-4 && player.state.peak[1] < 1e-4, 'muted lanes report silence');
  player.update(project);
  player.seek(7.9); player.play(7.9);
  await sleep(500);
  assert.equal(player.state.playing, false, 'reaching the end stops playback');
  assert.ok(ended >= 1, 'end of timeline is reported');
  player.close();
  await player.exited;
  const cap = readWav(capture);
  // ffmpeg's sine source is quiet (about −27 dBFS in the prepared clip); the master sits at −3 dB
  assert.ok(cap.frames > 48000 && cap.peak > 0.015 && cap.peak < 0.1, `capture ${cap.frames} frames, peak ${cap.peak}`);
  assert.ok(positions.length > 10 && positions.every((p) => Number.isFinite(p.cpu)), 'position reports carry a cpu load');
  fs.rmSync(work, { recursive: true, force: true });
});

const effect = '/Library/Audio/Plug-Ins/VST3/Surge XT Effects.vst3';
test('bypass applies in place on a running chain', { skip: (!caps.play || !fs.existsSync(effect)) && 'needs the player and Surge XT Effects' }, async () => {
  const work = fs.mkdtempSync(path.join(ROOT, '.runtime', 'player-fx-'));
  const { scan } = await import('../server/vst.mjs');
  const wav = path.join(work, 'tone.wav');
  spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=2', '-af', 'volume=0.5', '-ac', '2', wav]);
  const file = path.join(work, 'soundframes.json');
  await engine(['init', '--name', 'Bypass', '--bpm', '120', '--bars', '4'], { project: file });
  await engine(['audio', 'add', wav, '--lane', 'a1', '--at', '0'], { project: file });
  const plan = await engine(['prepare'], { project: file });
  const project = JSON.parse(fs.readFileSync(file, 'utf8'));
  const found = (await scan([effect])).found.find((d) => !d.instrument);
  assert.ok(found, 'Surge XT Effects scanned');
  const plugin = { id: 'pfx', path: found.path, cid: found.cid, name: found.name, instrument: false, bypass: false, state: {} };
  project.lanes[0].plugins = [plugin];
  const player = new NativePlayer({ dir: path.join(work, 'player') });
  const acks = []; player.on('bypass', (m) => acks.push(m));
  const loaded = await player.load(project, plan, { revision: 1 });
  assert.equal(loaded.plugins, 1);
  player.play(0);
  await sleep(300);
  player.bypass('pfx', true);
  await sleep(150);
  assert.deepEqual(acks.at(-1) && { plugin: acks.at(-1).plugin, value: acks.at(-1).value, ok: acks.at(-1).ok }, { plugin: 'pfx', value: true, ok: true });
  assert.ok(player.state.playing, 'still playing after bypass');
  player.bypass('pfx', false);
  await sleep(150);
  assert.equal(acks.at(-1).value, false);
  player.bypass('missing', true);
  await sleep(150);
  assert.equal(acks.at(-1).ok, false, 'unknown plugin ids are reported');
  player.close(); await player.exited;
  fs.rmSync(work, { recursive: true, force: true });
});

const kit = path.join(os.homedir(), 'Library/Audio/Plug-Ins/VST3/OpenSound KIT-909.vst3');
test('live notes sound through the player while the transport is stopped', { skip: (!caps.play || !fs.existsSync(kit)) && 'needs the player and OpenSound KIT-909' }, async () => {
  const work = fs.mkdtempSync(path.join(ROOT, '.runtime', 'player-live-'));
  const { scan } = await import('../server/vst.mjs');
  const file = path.join(work, 'soundframes.json');
  await engine(['init', '--name', 'Live', '--bpm', '120', '--bars', '2'], { project: file });
  const plan = await engine(['prepare'], { project: file });
  const project = JSON.parse(fs.readFileSync(file, 'utf8'));
  const found = (await scan([kit])).found.find((d) => d.instrument);
  assert.ok(found, 'KIT-909 scanned');
  project.lanes.find((l) => l.type === 'midi').plugins = [{ id: 'pkit', path: found.path, cid: found.cid, name: found.name, instrument: true, bypass: false, state: {} }];
  const capture = path.join(work, 'capture.wav');
  const player = new NativePlayer({ dir: path.join(work, 'player'), capture });
  await player.load(project, plan, { revision: 1 });
  await sleep(200);
  const before = player.state.peak;
  player.note('m1', 36, true, 0.9); await sleep(250); player.note('m1', 36, false);
  await sleep(150);
  const during = player.state.peak;
  player.close(); await player.exited;
  const cap = readWav(capture);
  assert.ok(cap.peak > 0.02, `kick audible while stopped (peak ${cap.peak})`);
  assert.ok(Math.max(...during) > Math.max(...before), 'meters move on the live note');
  fs.rmSync(work, { recursive: true, force: true });
});
