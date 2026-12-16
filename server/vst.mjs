// VST3 support for the web app: scanning through the isolated helper process, a persistent
// plugin library, frozen (offline-rendered) lane stems for browser playback, and the native editor bridge.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { CONFIG_DIR, readJSON, writeJSON, sha1, exists } from './util.mjs';
import { findHost } from './engine.mjs';

const LIBRARY_FILE = path.join(CONFIG_DIR, 'vst3-library.json');
export function loadLibrary() { return (readJSON(LIBRARY_FILE, []) || []).filter((p) => exists(p.path)); }
export function saveLibrary(list) { writeJSON(LIBRARY_FILE, list); }
export function hostAvailable() { return !!findHost(); }

export function installedPaths() {
  const roots = ['/Library/Audio/Plug-Ins/VST3', path.join(os.homedir(), 'Library/Audio/Plug-Ins/VST3')];
  const out = [];
  for (const root of roots) {
    const walk = (dir, depth) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        if (e.name.toLowerCase().endsWith('.vst3')) out.push(full);
        else if (e.isDirectory() && depth < 3) walk(full, depth + 1);
      }
    };
    walk(root, 0);
  }
  return out.sort();
}

export function runHost(args, { timeout = 20000, stdio = 'ignore' } = {}) {
  const host = findHost();
  if (!host) return Promise.reject(new Error('VST3 宿主助手不可用：请先运行 scripts/install-web.sh 构建 soundframes-host。'));
  return new Promise((resolve, reject) => {
    const child = spawn(host, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', () => {});
    const timer = timeout ? setTimeout(() => { child.kill('SIGKILL'); reject(new Error('超时')); }, timeout) : null;
    child.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || `退出码 ${code}`)); });
  });
}

/** Scan .vst3 bundles one process at a time; failures are reported per bundle and never abort the scan. */
export async function scan(paths, onStatus) {
  const list = loadLibrary();
  const failures = [];
  const found = [];
  for (const p of paths) {
    onStatus?.(`扫描 ${path.basename(p, '.vst3')}…`);
    const result = path.join(os.tmpdir(), `sf-scan-${crypto.randomUUID()}.json`);
    try {
      await runHost(['--scan', p, '--result', result], { timeout: 20000 });
      const rows = readJSON(result, []);
      for (let i = list.length - 1; i >= 0; i--) if (list[i].path === p) list.splice(i, 1);
      for (const row of rows) { list.push(row); found.push(row); }
    } catch (e) {
      failures.push(`${path.basename(p)}：${e.message === '超时' ? '扫描超时，已跳过' : '无法扫描（插件可能不兼容此 Mac）'}`);
    } finally { try { fs.unlinkSync(result); } catch {} }
  }
  list.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  saveLibrary(list);
  return { library: list, found, failures };
}

export function descriptorId(d) { return `${d.path}:${d.cid}`; }
export function pluginConfig(d) {
  return { id: 'p' + crypto.randomUUID().replace(/-/g, ''), path: d.path, cid: d.cid, name: d.name, instrument: !!d.instrument, bypass: false, state: {} };
}
export function activePlugins(chain) { return (chain || []).filter((p) => !p.bypass); }
export function lanesWithPlugins(project) { return (project.lanes || []).filter((l) => activePlugins(l.plugins).length > 0).map((l) => l.id); }
export function masterHasPlugins(project) { return activePlugins(project.master?.plugins).length > 0; }

export function freezeSignature(project, plan) {
  return sha1(JSON.stringify({
    v: 1, bpm: project.bpm, bars: project.bars, regions: project.regions,
    lanes: project.lanes.map((l) => ({ id: l.id, type: l.type, plugins: l.plugins || [] })),
    clips: (plan.clips || []).map((c) => c.file),
  }));
}

/**
 * Render post-plugin, pre-fader stems for lanes that carry active VST3 plugins so the browser can
 * play them while lane gain/pan/mute/solo stay live. Returns {signature, lanes:{id:file}}.
 */
export async function freeze(projectFile, project, plan, { onProgress } = {}) {
  const ids = lanesWithPlugins(project);
  if (!ids.length) return { signature: null, lanes: {} };
  const root = path.dirname(projectFile);
  const signature = freezeSignature(project, plan);
  const dir = path.join(root, '.soundframes', 'freeze', signature);
  const done = path.join(dir, 'done.json');
  const lanes = {};
  for (const id of ids) lanes[id] = path.join(dir, `${id}.wav`);
  if (exists(done) && ids.every((id) => exists(lanes[id]))) return { signature, lanes };
  fs.mkdirSync(dir, { recursive: true });
  const snapshot = structuredClone(project);
  for (const l of snapshot.lanes) { l.gain = 0; l.pan = 0; l.muted = false; l.solo = false; }
  snapshot.master = { ...snapshot.master, gain: 0, plugins: [] };
  snapshot.loop = { enabled: false, start: 0, end: 16 };
  writeJSON(path.join(dir, 'project.json'), snapshot);
  writeJSON(path.join(dir, 'plan.json'), plan);
  onProgress?.(0, '正在渲染 VST3 音轨…');
  await runHost(['--render', path.join(dir, 'project.json'), '--plan', path.join(dir, 'plan.json'), '--cache', dir, '--result', path.join(dir, 'result.json'), '--stems'], { timeout: 20 * 60 * 1000 });
  const result = readJSON(path.join(dir, 'result.json'), {});
  if (result.error) throw new Error(result.error);
  for (const id of ids) if (!exists(lanes[id])) throw new Error(`VST3 冻结渲染缺少音轨 ${id} 的输出`);
  writeJSON(done, { at: new Date().toISOString(), plugins: result.plugins || [] });
  pruneFreezes(root, signature);
  onProgress?.(1, 'VST3 音轨已就绪');
  return { signature, lanes };
}
/** Frozen stems are full-length WAVs per lane; keep only the newest few signatures so edits do not fill the disk. */
export function pruneFreezes(root, keepSignature, keep = 2) {
  const dir = path.join(root, '.soundframes', 'freeze');
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== keepSignature); } catch { return; }
  const dated = entries.map((e) => { let t = 0; try { t = fs.statSync(path.join(dir, e.name)).mtimeMs; } catch {} return { name: e.name, t }; }).sort((a, b) => b.t - a.t);
  for (const e of dated.slice(Math.max(0, keep - 1))) { try { fs.rmSync(path.join(dir, e.name), { recursive: true, force: true }); } catch {} }
}

/** Helper capability probe: newer builds print JSON for --capabilities. */
let capabilities;
export async function hostCapabilities() {
  if (capabilities !== undefined) return capabilities;
  const host = findHost();
  if (!host) return (capabilities = { available: false });
  capabilities = await new Promise((resolve) => {
    const child = spawn(host, ['--capabilities'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => resolve({ available: true, editor: false, scan: true, render: true }));
    child.on('close', () => { try { resolve({ available: true, scan: true, render: true, ...JSON.parse(out) }); } catch { resolve({ available: true, editor: false, scan: true, render: true }); } });
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('close', () => clearTimeout(timer));
  });
  return capabilities;
}

/**
 * Resolve only after AppKit starts the editor event loop. The returned closed promise provides
 * the new {component, controller} state when the user closes that editor window.
 */
export function openEditor(config, { sampleRate = 48000, startupTimeout = 20000 } = {}) {
  const host = findHost();
  if (!host) return Promise.reject(new Error('VST3 宿主助手不可用'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-editor-'));
  const configFile = path.join(dir, 'plugin.json');
  const result = path.join(dir, 'result.json');
  writeJSON(configFile, { ...config, sampleRate });
  return new Promise((resolve, reject) => {
    let resolveClosed, rejectClosed, ready = false, out = '', err = '';
    const closed = new Promise((res, rej) => { resolveClosed = res; rejectClosed = rej; });
    closed.catch(() => {}); // Startup can fail before the caller receives this promise.
    const args = ['--editor', configFile, '--result', result, '--notes-stdin'];
    if (process.env.SOUNDFRAMES_EDITOR_AUTOCLOSE) args.push('--auto-close', process.env.SOUNDFRAMES_EDITOR_AUTOCLOSE);
    const child = spawn(host, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const cleanup = () => { clearTimeout(timer); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
    const fail = (error) => { reject(error); rejectClosed(error); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail(new Error('插件窗口启动超时，请重试。')); }, startupTimeout);
    child.stderr.on('data', (d) => { err = (err + d).slice(-16000); });
    child.stdout.on('data', (d) => {
      out += d;
      let index;
      while ((index = out.indexOf('\n')) !== -1) {
        const line = out.slice(0, index).trim(); out = out.slice(index + 1);
        if (!ready && line === 'soundframes-editor-ready') {
          ready = true; clearTimeout(timer);
          // The window process also plays the plugin: notes can be sent to it like a live helper.
          const send = (obj) => { try { child.stdin.write(JSON.stringify(obj) + '\n'); return true; } catch { return false; } };
          resolve({ closed, send, note: (key, on, velocity = 0.8, channel = 0) => send({ note: key, on: !!on, velocity, channel }), panic: () => send({ panic: true }), close: () => send({ quit: true }) });
        }
      }
      out = out.slice(-16000);
    });
    child.on('error', (e) => { cleanup(); fail(e); });
    child.on('close', (code) => {
      const value = readJSON(result, null);
      cleanup();
      if (code !== 0 || !value || value.error) return fail(new Error(value?.error || err.trim().split('\n').pop() || '插件窗口异常退出'));
      if (!ready) return fail(new Error('插件窗口未能完成启动。请重新构建宿主助手。'));
      resolveClosed(value);
    });
  });
}

/** Signature of everything a live audition instance depends on: the chain (bundles, classes, saved states), the built-in voice and the tempo. */
export function liveSignature(config, bpm = 120) {
  const plugins = (config.plugins || [config]).map((p) => ({ path: p.path, cid: p.cid, state: p.state || {} }));
  return sha1(JSON.stringify({ builtin: config.builtin || null, plugins, bpm }));
}
/** The state a plugin reports right after loading `config` (its defaults when the config has none). */
export async function pluginState(config, { timeout = 20000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-state-'));
  const configFile = path.join(dir, 'plugin.json'), result = path.join(dir, 'result.json');
  writeJSON(configFile, { ...config, sampleRate: 48000 });
  try {
    await runHost(['--state', configFile, '--result', result], { timeout });
    const value = readJSON(result, null);
    if (!value || value.error) throw new Error(value?.error || '插件没有返回状态');
    return value;
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}

/**
 * One `soundframes-host --live` process keeping a track's VST3 instrument running on the system output
 * so the browser can audition it while playback uses frozen stems. Notes are JSON lines on stdin.
 */
export class LivePlugin {
  constructor(config, { bpm = 120, capture = null, startupTimeout = 20000 } = {}) {
    const host = findHost();
    if (!host) throw new Error('VST3 宿主助手不可用：请先运行 scripts/install-web.sh 构建 soundframes-host。');
    this.name = config.name; this.closed = false; this.error = null; this.capture = capture;
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-live-'));
    const configFile = path.join(this.dir, 'plugin.json');
    writeJSON(configFile, { ...config, sampleRate: 48000, bpm });
    const args = ['--live', configFile, '--bpm', String(bpm)];
    if (capture) args.push('--capture', capture);
    this.child = spawn(host, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    this.exited = new Promise((resolve) => this.child.on('close', resolve));
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.kill(); reject(new Error('实时试听启动超时')); }, startupTimeout);
      this.child.stdout.on('data', (d) => { out = (out + d).slice(-4000); if (out.includes('soundframes-live-ready')) { clearTimeout(timer); resolve(); } });
      this.child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      this.child.on('error', (e) => { clearTimeout(timer); this.closed = true; reject(e); });
      this.child.on('close', (code) => {
        clearTimeout(timer); this.closed = true;
        const last = err.trim().split('\n').filter((l) => !/Audio files cannot be non-interleaved/.test(l)).pop();
        this.error = last || (code ? `退出码 ${code}` : null);
        reject(new Error(this.error || '实时试听已退出'));
        try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch {}
      });
    });
    this.ready.catch(() => {});
  }
  send(obj) { if (this.closed) return false; try { this.child.stdin.write(JSON.stringify(obj) + '\n'); return true; } catch { return false; } }
  note(key, on, velocity = 0.8, channel = 0) { return this.send({ note: key, on: !!on, velocity, channel }); }
  panic() { return this.send({ panic: true }); }
  close() { if (this.closed) return; this.send({ quit: true }); try { this.child.stdin.end(); } catch {} const t = setTimeout(() => this.kill(), 1500); t.unref?.(); }
  kill() { if (!this.closed) { try { this.child.kill('SIGKILL'); } catch {} } }
}
