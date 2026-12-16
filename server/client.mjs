// Shared client used by the CLI and the MCP bridge: talks to a running web server when there is one,
// otherwise drives the engine directly on a project file.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { APP_NAME, ROOT, STATE_FILE, CONFIG_DIR, runningServer, readJSON, projectFile, exists, openInBrowser, DEFAULT_PORT } from './util.mjs';
import { engine, EngineError, findEngine } from './engine.mjs';

const ENGINE_VERBS = ['state', 'project', 'lane', 'audio', 'video', 'midi', 'region', 'note', 'prepare', 'render', 'analyze', 'check', 'lint', 'doctor', 'help'];
export { ENGINE_VERBS };

export function parsePosition(value, bpm = 120) {
  // seconds (12.5), bars:beats (3:1, 1-based), or beats (8b)
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') { if (!Number.isFinite(value) || value < 0) throw new EngineError('Position must be finite and nonnegative'); return value; }
  const s = String(value).trim();
  const beat = 60 / bpm;
  let m;
  if ((m = /^(\d+):(\d+(?:\.\d+)?)(?::(\d+))?$/.exec(s))) {
    if (+m[1] < 1 || +m[2] < 1 || +m[2] >= 5 || +(m[3] || 0) > 99) throw new EngineError('Use bar >= 1, beat 1–4 and subdivision 0–99');
    return ((Number(m[1]) - 1) * 4 + (Number(m[2]) - 1) + (m[3] ? Number(m[3]) / 100 : 0)) * beat;
  }
  if ((m = /^(\d+(?:\.\d+)?)b$/i.exec(s))) return Number(m[1]) * beat;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) throw new EngineError(`无法识别的位置：${value}（可用非负秒数、小节:拍 如 3:1，或拍数 如 8b）`);
  return n;
}

export class DawClient {
  constructor({ project, port } = {}) {
    this.project = project ? projectFile(project) : null;
    this.port = port;
  }
  server() { const info = runningServer(); if (info && this.port && info.port !== this.port) return null; return info; }
  async api(method, route, body, { timeout = 30 * 60 * 1000, revision } = {}) {
    const info = this.server();
    if (!info) throw new EngineError(`${APP_NAME} 没有运行。先执行 \`minimal-daw serve\` 或 \`minimal-daw open <项目>\`。`, { code: 'NO_SERVER' });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const headers = { 'Content-Type': 'application/json', 'X-SoundFrames': '1' };
      if (method !== 'GET' && (this.expectedRevision ?? revision) !== undefined) headers['If-Match'] = String(this.expectedRevision ?? revision);
      if (this.project && !['/api/open', '/api/new', '/api/demo', '/api/score/file', '/api/doctor', '/api/recent', '/api/instruments'].includes(route)) {
        // HTTP headers cannot carry arbitrary Unicode. Preserve the original
        // header for ASCII paths and signal encoding explicitly for other paths.
        const encode = /[^\x20-\x7e]/.test(this.project);
        headers['X-SoundFrames-Project'] = encode ? encodeURIComponent(this.project) : this.project;
        if (encode) headers['X-SoundFrames-Project-Encoding'] = 'uri';
      }
      const res = await fetch(info.url + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = { error: text }; }
      if (!res.ok) throw new EngineError(data.error || `HTTP ${res.status}`, { code: data.code || res.status, status: res.status, detail: data.detail });
      return data;
    } finally { clearTimeout(timer); }
  }
  async ensureServer({ open = false, project } = {}) {
    let info = this.server();
    if (info) { if (open) openInBrowser(info.url); return info; }
    const args = [path.join(ROOT, 'bin', 'minimal-daw.mjs'), 'serve', '--quiet', open ? '--open' : '--no-open'];
    args.push('--port', String(this.port ?? 0));
    if (project || this.project) args.push('--project', project || this.project);
    // The background server keeps a log (~/.minimal-daw/web.log) so failures are diagnosable later.
    let out = 'ignore';
    try { fs.mkdirSync(CONFIG_DIR, { recursive: true }); out = fs.openSync(path.join(CONFIG_DIR, 'web.log'), 'a'); } catch {}
    const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', out, out], env: process.env });
    let failed;
    child.on('error', (e) => { failed = e; });
    child.unref();
    if (out !== 'ignore') { try { fs.closeSync(out); } catch {} }
    const started = Date.now();
    while (Date.now() - started < 15000) {
      await new Promise((r) => setTimeout(r, 150));
      info = this.server();
      if (info) { try { await this.api('GET', '/api/status'); return info; } catch (e) { if (e.status === 409) throw e; } }
      if (failed) throw new EngineError(failed.message);
      if (child.exitCode !== null || child.signalCode !== null) break;
    }
    throw new EngineError(`无法启动 ${APP_NAME} 服务。请直接运行 \`minimal-daw serve\` 查看错误。`);
  }
  async status() {
    const info = this.server();
    if (!info) return { running: false, project: this.project, engine: findEngine() };
    const s = await this.api('GET', '/api/status');
    return { running: true, ...s };
  }
  currentProject() {
    if (this.project) return this.project;
    const info = this.server();
    if (info) return null; // the server owns the project
    const env = process.env.SOUNDFRAMES_PROJECT;
    if (env) return projectFile(env);
    if (exists(path.join(process.cwd(), 'soundframes.json'))) return path.join(process.cwd(), 'soundframes.json');
    return null;
  }
  /** Engine verb: through the server (keeps UI + undo in sync) or directly on a project file. */
  async command(args, { label } = {}) {
    const info = this.server();
    if (info) {
      const status = await this.api('GET', '/api/status');
      if (!status.open) throw new EngineError('网页端还没有打开项目。先执行 `minimal-daw open <项目>`。');
      const verb = args[0];
      if (['state', 'lint', 'analyze', 'doctor', 'help', 'check'].includes(verb)) return engine(args, { project: verb === 'state' || verb === 'lint' || verb === 'check' ? status.path : undefined });
      if (verb === 'render' || verb === 'prepare') return engine(args, { project: status.path });
      const r = await this.api('POST', '/api/command', { args, label });
      return r.result;
    }
    const project = this.currentProject();
    if (!project && !['analyze', 'doctor', 'help', 'init'].includes(args[0])) throw new EngineError(`没有打开项目。用 --project 指定项目，或先在 ${APP_NAME} 中打开。`);
    return engine(args, { project });
  }
  async open(target, { browser = true } = {}) {
    const file = projectFile(target);
    if (!exists(file)) throw new EngineError(`找不到项目：${file}`);
    await this.ensureServer({ open: false });
    const r = await this.api('POST', '/api/open', { path: file });
    if (this.project) this.project = file;
    if (browser) openInBrowser(this.server().url);
    return r;
  }
  async transport(action, params = {}) {
    const r = await this.api('POST', '/api/transport', { action, ...params });
    let ack = r;
    const deadline = Date.now() + 3000;
    while (r.accepted && !r.native && !ack.completed && Date.now() < deadline) {   // native transport completes inside the server
      await new Promise((res) => setTimeout(res, 75));
      ack = await this.api('GET', `/api/browser/result/${r.commandId}`);
    }
    const s = await this.api('GET', '/api/status');
    return { ...r, ...ack, reason: ack.reason || (!ack.completed && !r.native ? 'ACK_TIMEOUT' : undefined), transport: s.transport, clients: s.clients };
  }
}
