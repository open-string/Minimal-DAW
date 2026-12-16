#!/usr/bin/env node
// OpenSound VST3 through the web studio API: scan the installed bundles, put an OpenSound instrument
// on an instrument track and an OpenSound effect on an audio track, and check that the frozen stems
// the browser would play are real audio. Skips (exit 0) when no OpenSound bundle is installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VST3_DIR = process.env.OPENSOUND_VST3_DIR || path.join(os.homedir(), 'Library/Audio/Plug-Ins/VST3');
const bundles = fs.existsSync(VST3_DIR) ? fs.readdirSync(VST3_DIR).filter((n) => n.startsWith('OpenSound ') && n.endsWith('.vst3')).map((n) => path.join(VST3_DIR, n)) : [];
if (!bundles.length) { console.log(`SKIP no OpenSound bundles in ${VST3_DIR}`); process.exit(0); }
fs.mkdirSync(path.join(ROOT, '.runtime'), { recursive: true });
const WORK = fs.mkdtempSync(path.join(ROOT, '.runtime', 'opensound-web-'));
const installedHost = path.join(process.env.SOUNDFRAMES_HOME || path.join(os.homedir(), '.minimal-daw'), 'bin/soundframes-host');
if (!process.env.SOUNDFRAMES_HOST && !fs.existsSync(path.join(ROOT, '.runtime/soundframes-host')) && fs.existsSync(installedHost)) process.env.SOUNDFRAMES_HOST = installedHost;
process.env.SOUNDFRAMES_HOME = path.join(WORK, 'home');
process.env.SOUNDFRAMES_PROJECTS = path.join(WORK, 'projects');
process.env.SOUNDFRAMES_LIVE_CAPTURE = path.join(WORK, 'live');
process.env.SOUNDFRAMES_NATIVE_PLAY = '0';   // this test covers the frozen-stem path; native playback has tests/player.mjs and web-smoke
const { startServer } = await import('../server/index.mjs');
const checks = [];
const check = (name, ok = true) => { if (!ok) throw new Error('FAIL ' + name); checks.push(name); console.log('PASS', name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FFMPEG = process.env.SOUNDFRAMES_FFMPEG || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const srv = await startServer({ port: 0, open: false, quiet: true });
const base = srv.url;
const api = async (method, route, body) => {
  const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-SoundFrames': '1' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (res.status !== 200) throw new Error(`${method} ${route} → ${res.status} ${JSON.stringify(data)}`);
  return data;
};
const status = () => api('GET', '/api/status');
const waitFreeze = async (laneId, timeout = 120000) => {
  const t = Date.now();
  while (Date.now() - t < timeout) {
    const s = await status();
    if (s.freeze && !s.freeze.busy && s.freeze.lanes && s.freeze.lanes[laneId] && s.freeze.revision === s.structuralRevision && !s.preparing) return s.freeze;
    await sleep(200);
  }
  throw new Error('freeze not ready for ' + laneId);
};
const wavFloats = async (url) => {
  const res = await fetch(base + url);
  if (res.status !== 200) throw new Error('stem fetch ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not a WAV');
  let off = 12, data = null;
  while (off + 8 <= buf.length) { const id = buf.toString('ascii', off, off + 4); const size = buf.readUInt32LE(off + 4); if (id === 'data') { data = buf.subarray(off + 8, off + 8 + size); break; } off += 8 + size + (size & 1); }
  const out = new Float32Array(data.length >> 2);
  for (let i = 0; i < out.length; i++) out[i] = data.readFloatLE(i * 4);
  return out;
};
const energy = (a, from = 0, to = a.length) => { let e = 0; for (let i = from; i < to; i++) e += a[i] * a[i]; return e / Math.max(1, to - from); };
const wavFile = (file) => {
  const buf = fs.readFileSync(file);
  let off = 12, data = null;
  while (off + 8 <= buf.length) { const id = buf.toString('ascii', off, off + 4); const size = buf.readUInt32LE(off + 4); if (id === 'data') { data = buf.subarray(off + 8, off + 8 + size); break; } off += 8 + size + (size & 1); }
  const out = new Float32Array(data.length >> 2);
  for (let i = 0; i < out.length; i++) out[i] = data.readFloatLE(i * 4);
  return out;
};

try {
  const lib = await api('GET', '/api/vst/library');
  check('VST3 host helper is available to the web app', lib.host === true);
  check('installed-plugin listing sees the OpenSound bundles', bundles.every((b) => lib.installed.includes(b)));
  const scan = await api('POST', '/api/vst/scan', { paths: bundles });
  const found = scan.found.filter((d) => d.vendor === 'OpenSound');
  // Pin each of the 105 original classes by name and type. New bundles can
  // extend this catalog, but cannot mask a missing or misclassified class.
  const baselineInstruments = [
    'Ambience', 'Clav', 'Cowbell', 'Dembow Kit', 'Drum Kit', 'Dust Bass', 'EPiano', 'Electric Bass', 'Electric Guitar',
    'Water', 'Ensemble', 'FM Bell', 'FM Piano', 'FM Pluck', 'Ghost Choir', 'Ghost Voice', 'Grain', 'Harp',
    'Orchestral Hit', 'Braam', 'Hook', 'KIT-909', 'KIT-CORE', 'LOFIKIT SP-90', 'Vibes', 'Celesta', 'Music Box',
    'Modal', 'String Ensemble', 'Brass', 'Woodwinds', 'Timpani', 'Organ', 'Pad', 'Percussion', 'World Percussion',
    'Phonk Kit', 'Pipe Organ', 'Pop', 'Reese Bass', 'Riser', 'Shatter', 'Stab', 'Nylon Guitar', 'Felt Piano',
    'Steel Guitar', 'Upright Bass', 'Synth Basics', 'Synth Lead', 'Synth Bass', 'Synth Pad', 'Synth Pluck',
    'Synth Chord', 'Synth Strings', 'Synth Brass', 'Synth Arp', 'T-808 Trap', 'Tick', 'Tron Strings', 'Tron Flute',
    'Tron Choir', 'Koto', 'Sitar', 'Kalimba', 'Steel Drum', 'Whoosh', 'Motion Whoosh', 'Sub Drop', '8-Bit',
    'Shutter', 'Foley Kit', 'Friction', 'Spark', 'Bubble', 'Scribble', 'Chart Plink',
  ];
  const baselineEffects = [
    'Amp & Cab', 'BBD Chorus', 'Chorus', 'Delay', 'Compressor', 'Limiter', 'Gate', 'De-esser', 'Multiband',
    'Transient', 'EQ', 'Filter', 'Phaser', 'Flanger', 'Tremolo', 'Rotary', 'Patina', 'Pitch Shifter', 'Doubler',
    'Cistern', 'Cloister', 'Pergola', 'Saturator', 'Dub Echo', 'Utility', 'Glitch', 'Tape Stop', 'Spatializer', 'Granulate',
  ];
  check(`all ${bundles.length} OpenSound bundles scanned without failures`, scan.failures.length === 0 && bundles.every((b) => found.some((d) => d.path === b)));
  check('every class has a unique ID and name', new Set(found.map((d) => d.cid)).size === found.length && new Set(found.map((d) => d.name)).size === found.length);
  const instruments = found.filter((d) => d.instrument), effects = found.filter((d) => !d.instrument);
  check(`classified all ${found.length} classes (${instruments.length} instruments, ${effects.length} effects)`,
    instruments.every((d) => d.instrument === true && d.category.startsWith('Instrument|')) &&
    effects.every((d) => d.instrument === false && d.category.startsWith('Fx|')));
  for (const name of baselineEffects) check(`OpenSound ${name} is scanned as an effect`, effects.some((d) => d.name === 'OpenSound ' + name));
  for (const name of baselineInstruments) check(`OpenSound ${name} is scanned as an instrument`, instruments.some((d) => d.name === 'OpenSound ' + name));
  check('classes carry library category tokens', found.every((d) => /\|[^|]+ \/ [^|]+$/.test(d.category)));
  for (const [name, token] of [['OpenSound Koto', 'Guitar & Plucked / World Strings'], ['OpenSound Steel Drum', 'Piano & Keys / Mallet'], ['OpenSound Rotary', 'Modulation / Rotary'], ['OpenSound Doubler', 'Modulation / Pitch & Doubler'], ['OpenSound De-esser', 'Dynamics / De-esser'], ['OpenSound 8-Bit', 'Synthesizer / Chiptune'], ['OpenSound Glitch', 'Lo-fi & Character / Glitch'], ['OpenSound Tape Stop', 'Lo-fi & Character / Tape Stop'], ['OpenSound Spatializer', 'Reverb & Space / Spatializer'], ['OpenSound Granulate', 'Delay & Echo / Granular'], ['OpenSound Whoosh', 'Texture & SFX / Riser & Transition']]) check(`${name} sits under ${token}`, found.some((d) => d.name === name && d.category.endsWith(token)));
  // The library's sounds: every class's factory .vstpreset files, keyed by path:cid (Step 11 browser).
  const soundsRes = await api('GET', '/api/vst/sounds');
  const sounds = soundsRes.sounds || {};
  check('sounds listing covers every scanned OpenSound class', found.every((d) => Array.isArray(sounds[`${d.path}:${d.cid}`])));
  // The class IDs stored in factory files give us an independent inventory
  // for newer multi-class bundles. Some new STK models ship a single preset.
  const factory = new Map();
  for (const bundle of bundles) {
    const dir = path.join(bundle, 'Contents/Resources/Presets');
    for (const relative of fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.vstpreset'))) {
      const file = path.join(dir, relative);
      const header = fs.readFileSync(file);
      if (header.toString('ascii', 0, 4) !== 'VST3') throw new Error('Invalid factory preset: ' + file);
      const key = bundle + ':' + header.toString('ascii', 8, 40).toUpperCase();
      if (!factory.has(key)) factory.set(key, new Set());
      factory.get(key).add(file);
    }
  }
  check('scan matches the class IDs in the installed factory banks', factory.size === found.length && found.every((d) => factory.has(d.path + ':' + d.cid)));
  for (const d of found) {
    const key = d.path + ':' + d.cid;
    const expected = factory.get(key);
    const listed = new Set(sounds[key].filter((p) => p.group === '出厂' && p.file && p.name).map((p) => p.file));
    const minimum = d.name.startsWith('OpenSound STK ') ? 1 : 2;
    check(`${d.name} lists all ${expected.size} factory presets`, expected.size >= minimum && [...expected].every((file) => listed.has(file)));
  }
  for (const name of ['OpenSound Koto', 'OpenSound Sitar', 'OpenSound Kalimba', 'OpenSound Steel Drum', 'OpenSound Phaser', 'OpenSound Flanger', 'OpenSound Tremolo', 'OpenSound Rotary', 'OpenSound De-esser', 'OpenSound Multiband', 'OpenSound Transient', 'OpenSound Pitch Shifter', 'OpenSound Doubler', 'OpenSound Whoosh', 'OpenSound Motion Whoosh', 'OpenSound Sub Drop', 'OpenSound 8-Bit', 'OpenSound Shutter', 'OpenSound Foley Kit', 'OpenSound Glitch', 'OpenSound Tape Stop', 'OpenSound Friction', 'OpenSound Spark', 'OpenSound Spatializer', 'OpenSound Granulate', 'OpenSound Bubble', 'OpenSound Scribble', 'OpenSound Chart Plink']) { const d = found.find((x) => x.name === name); check(`${name} ships a bank of at least five factory sounds`, !!d && sounds[`${d.path}:${d.cid}`].filter((p) => p.group === '出厂').length >= 5); }
  for (const name of ['OpenSound Impact', 'OpenSound Wind', 'OpenSound Fire', 'OpenSound Lick Gacha', 'OpenSound Crowd']) check(`${name} is retired`, !found.some((d) => d.name === name));
  const kit = found.find((d) => d.name === 'OpenSound KIT-909');
  const verb = found.find((d) => d.name === 'OpenSound Cistern');
  await api('POST', '/api/new', { dir: path.join(WORK, 'Session'), name: 'OpenSound', bpm: 120, bars: 2 });
  const region = (await api('POST', '/api/region/midi', { lane: 'm1', at: 0, dur: 4 })).region;
  await api('PUT', `/api/region/${region.id}/notes`, { notes: [{ at: 0.25, dur: 0.3, key: 36, velocity: 100 }, { at: 0.75, dur: 0.3, key: 38, velocity: 100 }, { at: 1.25, dur: 0.3, key: 42, velocity: 100 }, { at: 1.75, dur: 0.3, key: 46, velocity: 100 }] });
  const kitSounds = sounds[`${kit.path}:${kit.cid}`] || [];
  await api('POST', '/api/lane/m1/instrument', { instrument: kit, preset: kitSounds[1]?.file });
  let p = (await api('GET', '/api/project')).project;
  check('OpenSound instrument becomes slot zero of the instrument track', p.lanes[1].plugins.length === 1 && p.lanes[1].plugins[0].instrument === true && p.lanes[1].plugins[0].cid === kit.cid);
  check('picking a sound opens the class on that factory preset', kitSounds.length > 1 && p.lanes[1].plugins[0].preset?.file === kitSounds[1].file && p.lanes[1].plugins[0].presetModified === false && !!p.lanes[1].plugins[0].state?.component);
  const soundList = await api('GET', `/api/vst/presets/${p.lanes[1].plugins[0].id}`);
  check('the chain card reports that preset as current and unmodified', soundList.current?.file === kitSounds[1].file && soundList.modified === false);
  // back to the bare class: the freeze / live / editor checks below expect a plugin whose state is first written by the window
  await api('POST', '/api/lane/m1/instrument', { instrument: kit });
  p = (await api('GET', '/api/project')).project;
  check('re-assigning the bare class drops the preset state', p.lanes[1].plugins[0].cid === kit.cid && !p.lanes[1].plugins[0].preset && !p.lanes[1].plugins[0].state?.component);
  let fz = await waitFreeze('m1');
  const stem = await wavFloats(fz.lanes.m1);
  const sr = 48000;
  check('frozen instrument stem is silent before the first note and audible after it', energy(stem, 0, Math.floor(0.24 * sr) * 2) === 0 && energy(stem, Math.floor(0.25 * sr) * 2, Math.floor(2.1 * sr) * 2) > 1e-7);
  // Live audition: the browser's musical keyboard / piano-roll previews post notes here and the
  // native helper plays the track's plugin on the system output. Capture proves the audio path.
  const liveInfo = await api('GET', '/api/live');
  check('web app reports native live audition support', liveInfo.host === true);
  const on = await api('POST', '/api/live/note', { lane: 'm1', key: 36, on: true, velocity: 0.9 });
  check('live note on an OpenSound instrument track starts its native helper', on.live === true && on.name === 'OpenSound KIT-909');
  await sleep(450);
  await api('POST', '/api/live/note', { lane: 'm1', key: 36, on: false, velocity: 0 });
  await sleep(150);
  const st = await status();
  check('status lists the live track and its plugin', st.live && st.live.lanes.m1 && st.live.lanes.m1.name === 'OpenSound KIT-909');
  const other = (await api('POST', '/api/lane', { type: 'midi', name: 'Built-in' })).lane;
  const builtin = await api('POST', '/api/live/note', { lane: other.id, key: 60, on: true, velocity: 0.8 });
  check('a built-in instrument track is not routed to the helper', builtin.live === false);
  await api('POST', '/api/live/panic', { lane: 'm1' });
  const stopped = await api('POST', '/api/live/stop', { lane: 'm1' });
  const cap = stopped.stopped[0]?.capture;
  check('stopping the helper writes the captured audition audio', cap && fs.existsSync(cap));
  const live = wavFile(cap);
  const head = energy(live, 0, Math.floor(0.3 * sr) * 2), tail = energy(live, Math.max(0, live.length - Math.floor(0.1 * sr) * 2), live.length);
  check('captured live audio has the kick right after note-on, finite, decaying after note-off/panic', live.length > sr && live.every(Number.isFinite) && head > 1e-4 && tail < head);
  check('live helper is released after stop', !(await status()).live.lanes.m1);
  // Plugin window: the OpenSound factory interface opens in the helper's window, live notes for the
  // track go to that window process while it is open, and closing it stores the plugin state.
  process.env.SOUNDFRAMES_EDITOR_AUTOCLOSE = '3';
  const kitId = p.lanes[1].plugins[0].id;
  const opened = await api('POST', `/api/vst/editor/${kitId}`);
  check('OpenSound factory interface opens in the plugin window', opened.opened === true);
  const viaWindow = await api('POST', '/api/live/note', { lane: 'm1', key: 38, on: true, velocity: 0.8 });
  check('a live note while the window is open goes to the window process', viaWindow.live === true && viaWindow.editor === true);
  await sleep(120);
  await api('POST', '/api/live/note', { lane: 'm1', key: 38, on: false, velocity: 0 });
  let saved = null;
  for (const t0 = Date.now(); Date.now() - t0 < 20000 && !saved;) {
    const pl = (await api('GET', '/api/project')).project.lanes[1].plugins[0];
    if (pl.state && pl.state.component) saved = pl.state; else await sleep(250);
  }
  const component = saved ? Buffer.from(saved.component, 'base64').toString('utf8') : '';
  check('closing the window stores the plugin state with its interface layout', component.includes('"editor-state"') && component.includes('"preset"'));
  delete process.env.SOUNDFRAMES_EDITOR_AUTOCLOSE;
  const again = await api('POST', '/api/live/note', { lane: 'm1', key: 36, on: true, velocity: 0.8 });
  check('after the window closes, live notes go back to a fresh helper', again.live === true && !again.editor);
  await api('POST', '/api/live/note', { lane: 'm1', key: 36, on: false, velocity: 0 });
  await api('POST', '/api/live/stop', { lane: 'm1' });
  // Effects on a track with a built-in instrument: the helper plays the engine's voice through the chain.
  const tank = found.find((d) => d.name === 'OpenSound Cistern');
  await api('POST', `/api/vst/chain/${other.id}`, { plugins: [`${tank.path}:${tank.cid}`] });
  const viaChain = await api('POST', '/api/live/note', { lane: other.id, key: 60, on: true, velocity: 0.8, instrument: 'soft-keys' });
  check('a built-in instrument track with an OpenSound effect is auditioned natively through its chain', viaChain.live === true && viaChain.chain === 1 && viaChain.name === 'Soft Keys');
  await sleep(300);
  await api('POST', '/api/live/note', { lane: other.id, key: 60, on: false, velocity: 0 });
  await sleep(900);
  const stoppedFx = await api('POST', '/api/live/stop', { lane: other.id });
  const fxLive = wavFile(stoppedFx.stopped[0].capture);
  const fxHead = energy(fxLive, 0, Math.floor(0.3 * sr) * 2), fxTail = energy(fxLive, Math.max(0, fxLive.length - Math.floor(0.15 * sr) * 2), fxLive.length);
  check('the captured audition carries the built-in voice and the reverb tail after the note ends', fxHead > 1e-5 && fxTail > 1e-8 && fxTail < fxHead);
  process.env.SOUNDFRAMES_EDITOR_AUTOCLOSE = '3';
  const fxId = (await api('GET', '/api/project')).project.lanes.find((l) => l.id === other.id).plugins[0].id;
  await api('POST', `/api/vst/editor/${fxId}`);
  const viaWindow2 = await api('POST', '/api/live/note', { lane: other.id, key: 64, on: true, velocity: 0.8, instrument: 'soft-keys' });
  check('a live note while an effect window is open on that track goes to the window process (whole chain)', viaWindow2.live === true && viaWindow2.editor === true);
  await sleep(120);
  await api('POST', '/api/live/note', { lane: other.id, key: 64, on: false, velocity: 0 });
  for (const t0 = Date.now(); Date.now() - t0 < 20000;) { const pl = (await api('GET', '/api/project')).project.lanes.find((l) => l.id === other.id).plugins[0]; if (pl.state?.component) break; await sleep(250); }
  delete process.env.SOUNDFRAMES_EDITOR_AUTOCLOSE;
  // Presets on the chain cards: factory .vstpreset files shipped in the bundle, and the user's own snapshots.
  const kitPlugin = (await api('GET', '/api/project')).project.lanes[1].plugins[0];
  const list = await api('GET', `/api/vst/presets/${kitPlugin.id}`);
  const hard = list.presets.find((x) => /Hard Click/.test(x.name));
  check('the chain card lists the OpenSound factory presets shipped in the bundle', list.presets.filter((x) => x.group === '出厂').length >= 4 && !!hard);
  const applied = await api('PATCH', `/api/vst/plugin/${kitPlugin.id}`, { action: 'preset', file: hard.file });
  const pl2 = (await api('GET', '/api/project')).project.lanes[1].plugins[0];
  const comp = Buffer.from(pl2.state.component || '', 'base64').toString('utf8');
  check('applying a factory preset restores its state into the project', applied.preset?.name === hard.name && pl2.preset?.name === hard.name && comp.includes('"preset":{"i32":1}'));
  const snap = await api('PATCH', `/api/vst/plugin/${kitPlugin.id}`, { action: 'savePreset', name: 'Smoke Kick' });
  const list2 = await api('GET', `/api/vst/presets/${kitPlugin.id}`);
  check('saving a snapshot writes a .vstpreset under the DAW preset folder and lists it as 我的', snap.preset?.file.startsWith(process.env.SOUNDFRAMES_HOME) && fs.existsSync(snap.preset.file) && list2.presets.some((x) => x.mine && x.name === 'Smoke Kick') && list2.current?.name === 'Smoke Kick');
  await api('PATCH', `/api/vst/plugin/${kitPlugin.id}`, { action: 'deletePreset', file: snap.preset.file });
  check('deleting the snapshot removes the file', !fs.existsSync(snap.preset.file));
  await api('PATCH', `/api/vst/plugin/${fxId}`, { action: 'remove' });
  await api('DELETE', `/api/lane/${other.id}?force=1`);
  const wav = path.join(WORK, 'tone.wav');
  const ff = spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5', '-ac', '2', wav]);
  if (ff.status !== 0) throw new Error('ffmpeg missing: ' + ff.stderr);
  await api('POST', '/api/import', { paths: [wav], lane: 'a1', at: 0 });
  await api('POST', `/api/vst/chain/a1`, { plugins: [`${verb.path}:${verb.cid}`] });
  p = (await api('GET', '/api/project')).project;
  check('OpenSound effect is inserted into the audio track chain', p.lanes[0].plugins.length === 1 && p.lanes[0].plugins[0].instrument === false);
  fz = await waitFreeze('a1');
  const wet = await wavFloats(fz.lanes.a1);
  check('frozen effect stem carries a reverb tail after the half-second tone', energy(wet, Math.floor(0.8 * sr) * 2, Math.floor(1.6 * sr) * 2) > 1e-8 && energy(wet, 0, Math.floor(0.5 * sr) * 2) > 1e-4);
  const exp = await api('POST', '/api/export', { output: path.join(WORK, 'mix.wav'), stems: false, normalize: false });
  check('export with OpenSound plugins renders and passes the file check', exp.result && (await api('POST', '/api/check', { output: path.join(WORK, 'mix.wav') })).passed === true);
  const s = await status();
  check('status reports both OpenSound plugins on their tracks', s.project.lanes.some((l) => (l.plugins || []).some((x) => x.name === 'OpenSound KIT-909')) && s.project.lanes.some((l) => (l.plugins || []).some((x) => x.name === 'OpenSound Cistern')));
  fs.writeFileSync(path.join(ROOT, '.runtime', 'opensound-web-results.json'), JSON.stringify({ passed: true, checks, bundles, workspace: WORK }, null, 2));
  console.log(`${checks.length} OpenSound web checks passed.`);
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch {}
} catch (e) {
  fs.writeFileSync(path.join(ROOT, '.runtime', 'opensound-web-results.json'), JSON.stringify({ passed: false, checks, error: String(e.message || e), workspace: WORK }, null, 2));
  console.error(e.stack || e);
  process.exitCode = 1;
} finally {
  await srv.close?.();
  setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
}
