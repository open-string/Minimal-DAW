// Locate and run the Rust engine (soundframes) and the VST3 helper (soundframes-host).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { APP_NAME, ROOT, CONFIG_DIR, exists } from './util.mjs';

export class EngineError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

function candidates(name) {
  const env = process.env['SOUNDFRAMES_' + (name === 'soundframes' ? 'ENGINE' : 'HOST')];
  const list = [];
  if (env) list.push(env);
  if (name === 'soundframes') list.push(path.join(ROOT, 'core', 'target', 'release', 'soundframes'));
  if (name === 'soundframes-host') list.push(path.join(ROOT, '.runtime', 'soundframes-host'));
  list.push(path.join(CONFIG_DIR, 'bin', name));
  for (const dir of (process.env.PATH || '').split(path.delimiter)) if (dir) list.push(path.join(dir, name));
  return list;
}
function firstExecutable(list) {
  for (const p of list) { try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch {} }
  return null;
}
let enginePath, hostPath;
export function findEngine() { if (!enginePath) enginePath = firstExecutable(candidates('soundframes')); return enginePath; }
export function findHost() {
  if (hostPath === undefined) {
    hostPath = null;
    for (const p of candidates('soundframes-host')) {
      try { fs.accessSync(p, fs.constants.X_OK); } catch { continue; }
      // The helper must find its VST bridge dylib next to it or in ../Frameworks.
      const dir = path.dirname(p);
      const bridge = ['../Frameworks/libSoundFramesVST.dylib', 'libSoundFramesVST.dylib', 'vst-build/libSoundFramesVST.dylib'].map((r) => path.join(dir, r));
      if (bridge.some(exists) || p === process.env.SOUNDFRAMES_HOST) { hostPath = p; break; }
    }
  }
  return hostPath;
}
export function engineEnv() {
  const env = { ...process.env };
  const host = findHost();
  if (host && !env.SOUNDFRAMES_HOST) env.SOUNDFRAMES_HOST = host;
  return env;
}

/**
 * Run an engine verb. Resolves {code, json, stderr}. Progress lines on stderr look like
 * `progress:0.35:Preparing drums` and are forwarded to onProgress.
 */
export function runEngine(args, { project, input, onProgress, timeout = 15 * 60 * 1000 } = {}) {
  const exe = findEngine();
  if (!exe) return Promise.reject(new EngineError(`找不到 ${APP_NAME} 引擎。请先运行 \`cargo build --release --manifest-path core/Cargo.toml\`，或设置 SOUNDFRAMES_ENGINE。`, { code: 'ENGINE_MISSING' }));
  const full = [...args.map(String), '--json'];
  if (project) full.push('--project', project);
  return new Promise((resolve, reject) => {
    const child = spawn(exe, full, { env: engineEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', pending = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new EngineError('引擎超时，已中止。')); }, timeout);
    // A multibyte character in a clip name can span two pipe chunks.
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => {
      err += d; pending += d;
      let i;
      while ((i = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, i); pending = pending.slice(i + 1);
        const m = /^progress:([\d.]+):(.*)$/.exec(line);
        if (m && onProgress) onProgress(Number(m[1]), m[2]);
      }
    });
    child.on('error', (e) => { clearTimeout(timer); reject(new EngineError(`无法启动引擎：${e.message}`)); });
    child.stdin.on('error', (e) => {
      // If validation failed before reading stdin, preserve the engine's error.
      if (e.code !== 'EPIPE') reject(new EngineError(e.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      let json = null;
      try { json = JSON.parse(out); } catch { json = null; }
      resolve({ code, json, stderr: err.trim(), stdout: out });
    });
    if (input !== undefined) child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
    else child.stdin.end();
  });
}

/** Run a verb and throw on failure (exit 2). Exit 1 (check failed) resolves with passed:false. */
export async function engine(args, opts = {}) {
  const r = await runEngine(args, opts);
  if (r.code === 0 || (r.code === 1 && r.json && r.json.passed === false)) return r.json ?? {};
  const message = (r.json && r.json.error) || lastLine(r.stderr) || `引擎退出码 ${r.code}`;
  throw new EngineError(message, { code: r.code, stderr: r.stderr });
}
function lastLine(text) { const lines = String(text || '').trim().split('\n').filter(Boolean); return lines[lines.length - 1] || ''; }

export async function putProject(projectFile, project, { dryRun = false } = {}) {
  const args = ['put'];
  if (dryRun) args.push('--dry-run');
  const r = await engine(args, { project: projectFile, input: project });
  if (!r.state) throw new EngineError('Engine returned no validated project state.');
  return r.state;
}

export async function doctor() {
  const info = { engine: findEngine(), host: findHost(), node: process.version, platform: `${os.platform()} ${os.arch()}` };
  if (info.engine) {
    try { const d = await engine(['doctor']); info.tools = d.tools; info.ready = d.ready; const h = await engine(['help']); info.engineVersion = h.version; }
    catch (e) { info.ready = false; info.error = e.message; }
  } else info.ready = false;
  return info;
}
