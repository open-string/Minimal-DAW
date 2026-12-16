// Native real-time playback: one `soundframes-host --play` process runs the open project's timeline
// (audio clips, built-in-instrument clips and every VST3 chain, delay-compensated, master effects
// included) on the system output. The browser only shows the playhead and meters it reports. Edits
// reach the process as small JSON commands; structure changes reload lanes while playback continues.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { findHost } from './engine.mjs';
import { writeJSON } from './util.mjs';

/** The few project fields the player applies live (everything else needs a reload). */
export function mixSnapshot(project) {
  return {
    bpm: project.bpm, bars: project.bars, loop: project.loop,
    master: { gain: project.master?.gain ?? -3 },
    lanes: (project.lanes || []).map((l) => ({ id: l.id, gain: l.gain, pan: l.pan, muted: !!l.muted, solo: !!l.solo })),
  };
}
/** Plugin bypass flags that differ between two projects (same chains otherwise), as {id: value}. */
export function bypassChanges(previous, next) {
  const flags = (p) => { const out = new Map(); for (const chain of [...(p?.lanes || []).map((l) => l.plugins || []), p?.master?.plugins || []]) for (const x of chain) out.set(x.id, !!x.bypass); return out; };
  const a = flags(previous), b = flags(next), changes = {};
  for (const [id, value] of b) if (a.has(id) && a.get(id) !== value) changes[id] = value;
  return changes;
}

export class NativePlayer extends EventEmitter {
  constructor({ dir, capture = null, startupTimeout = 20000 } = {}) {
    super();
    this.dir = dir; this.capture = capture; this.startupTimeout = startupTimeout;
    this.child = null; this.closed = true; this.error = null; this.loads = [];
    this.state = { playing: false, position: 0, peak: [0, 0], lanes: {}, cpu: 0, updated: 0 };
    this.loadedRevision = null;
  }
  get active() { return !!this.child && !this.closed; }
  /** Spawn the helper; resolves when its audio engine runs. */
  start() {
    if (this.ready) return this.ready;
    const host = findHost();
    if (!host) return Promise.reject(new Error('VST3 宿主助手不可用：请先运行 scripts/install-web.sh 构建 soundframes-host。'));
    fs.mkdirSync(this.dir, { recursive: true });
    const configFile = path.join(this.dir, 'player.json');
    writeJSON(configFile, { sampleRate: 48000, capture: this.capture || undefined });
    const args = ['--play', configFile];
    this.child = spawn(host, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.closed = false;
    let out = '', err = '';
    this.exited = new Promise((resolve) => this.child.on('close', resolve));
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.kill(); reject(new Error('原生播放启动超时')); }, this.startupTimeout);
      this.child.stdout.on('data', (d) => {
        out += d;
        let i;
        while ((i = out.indexOf('\n')) !== -1) {
          const line = out.slice(0, i).trim(); out = out.slice(i + 1);
          if (!line) continue;
          if (line === 'soundframes-play-ready') { clearTimeout(timer); resolve(); continue; }
          let msg; try { msg = JSON.parse(line); } catch { continue; }
          this.handle(msg);
        }
        out = out.slice(-65536);
      });
      this.child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      this.child.on('error', (e) => { clearTimeout(timer); this.closed = true; this.error = e.message; reject(e); this.emit('exit', { error: e.message }); });
      this.child.on('close', (code) => {
        clearTimeout(timer); this.closed = true;
        const last = err.trim().split('\n').filter((l) => !/Audio files cannot be non-interleaved/.test(l)).pop();
        this.error = this.error || last || (code ? `退出码 ${code}` : null);
        for (const l of this.loads.splice(0)) l.reject(new Error(this.error || '原生播放已退出'));
        reject(new Error(this.error || '原生播放已退出'));
        this.emit('exit', { code, error: this.error });
      });
    });
    this.ready.catch(() => {});
    return this.ready;
  }
  handle(msg) {
    switch (msg.event) {
      case 'position': this.state = { playing: !!msg.playing, position: Number(msg.seconds) || 0, peak: msg.peak || [0, 0], lanes: msg.lanes || {}, cpu: Number(msg.cpu) || 0, updated: Date.now() }; this.emit('position', this.state); break;
      case 'ended': this.state = { ...this.state, playing: false, position: Number(msg.seconds) || 0, updated: Date.now() }; this.emit('ended', this.state); break;
      case 'loaded': { const l = this.loads.shift(); if (msg.ok) l?.resolve(msg); else l?.reject(new Error(msg.error || '原生播放无法载入项目')); this.emit('loaded', msg); break; }
      case 'error': this.error = msg.message; this.emit('error-message', msg.message); break;
      case 'bypass': this.emit('bypass', msg); break;
      default: break;
    }
  }
  send(obj) { if (this.closed || !this.child) return false; try { this.child.stdin.write(JSON.stringify(obj) + '\n'); return true; } catch { return false; } }
  /** Write the project and the prepared plan for the helper and ask it to (re)load; resolves on its report. */
  async load(project, plan, { revision = null, timeout = 10 * 60 * 1000 } = {}) {
    await this.start();
    const projectFile = path.join(this.dir, 'project.json'), planFile = path.join(this.dir, 'plan.json');
    writeJSON(projectFile, project); writeJSON(planFile, plan);
    const result = await new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      this.loads.push(entry);
      const timer = setTimeout(() => { const i = this.loads.indexOf(entry); if (i >= 0) this.loads.splice(i, 1); reject(new Error('原生播放载入超时')); }, timeout);
      entry.resolve = (v) => { clearTimeout(timer); resolve(v); };
      entry.reject = (e) => { clearTimeout(timer); reject(e); };
      if (!this.send({ cmd: 'load', project: projectFile, plan: planFile })) entry.reject(new Error(this.error || '原生播放已退出'));
    });
    this.loadedRevision = revision;
    return result;
  }
  play(at) { const cmd = { cmd: 'play' }; if (at !== undefined && at !== null) cmd.at = at; return this.send(cmd); }
  pause() { return this.send({ cmd: 'pause' }); }
  stop() { return this.send({ cmd: 'stop' }); }
  seek(at) { return this.send({ cmd: 'seek', at }); }
  update(project) { return this.send({ cmd: 'update', project: mixSnapshot(project) }); }
  metronome(on) { return this.send({ cmd: 'metronome', on: !!on }); }
  bypass(plugin, value) { return this.send({ cmd: 'bypass', plugin, value: !!value }); }
  note(lane, key, on, velocity = 0.8, channel = 0) { return this.send({ cmd: 'note', lane, key, on: !!on, velocity, channel }); }
  panic(lane) { return this.send(lane ? { cmd: 'panic', lane } : { cmd: 'panic' }); }
  close() { if (this.closed) return; this.send({ cmd: 'quit' }); try { this.child.stdin.end(); } catch {} const t = setTimeout(() => this.kill(), 3000); t.unref?.(); }
  kill() { if (!this.closed) { try { this.child.kill('SIGKILL'); } catch {} } }
}
