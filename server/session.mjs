// One open project per server: validated edits, undo/redo, background sound preparation,
// external-change detection, VST3 freezing and transport bookkeeping.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { engine, putProject, EngineError } from './engine.mjs';
import { writeDemo } from './demo.mjs';
import { PROJECTS_DIR, projectFile, exists, rememberRecent, sha1, log } from './util.mjs';
import * as vst from './vst.mjs';
import * as presets from './presets.mjs';
import { NativePlayer, bypassChanges } from './player.mjs';

export const VIDEO_FILE = /\.(mp4|m4v|mov|webm|mkv|avi|mpg|mpeg|ts|mts|m2ts)$/i;
/** Import kind from a file name: MIDI, video, otherwise audio. */
export const fileKind = (name) => (/\.midi?$/i.test(name) ? 'midi' : VIDEO_FILE.test(name) ? 'video' : 'audio');
export const INSTRUMENTS = [
  { id: 'soft-keys', name: 'Soft Keys', hint: '柔和电钢琴' },
  { id: 'warm-pad', name: 'Warm Pad', hint: '温暖铺底' },
  { id: 'round-bass', name: 'Round Bass', hint: '圆润低频' },
];
const MAX_UNDO = 100;
const revisionConflict = () => new EngineError('Project changed; read it again before retrying.', { code: 'REVISION_CONFLICT', status: 409 });

function structuralSignature(p) {
  if (!p) return '';
  return sha1(JSON.stringify({
    bpm: p.bpm, bars: p.bars, regions: p.regions,
    lanes: (p.lanes || []).map((l) => ({ id: l.id, type: l.type, plugins: l.plugins || [] })),
    master: p.master?.plugins || [],
  }));
}
export function pluginsChanged(a, b) {
  const sig = (p) => JSON.stringify({ l: (p?.lanes || []).map((l) => l.plugins || []), m: p?.master?.plugins || [] });
  return sig(a) !== sig(b);
}

export class Session extends EventEmitter {
  constructor() {
    super();
    this.editContext = new AsyncLocalStorage();
    this.editQueue = Promise.resolve();
    this.audioQueue = Promise.resolve();
    this.file = null; this.project = null; this.revision = 0; this.structuralRevision = 0; this.savedText = null; this.savedAt = null;
    this.undoStack = []; this.redoStack = [];
    this.plan = null; this.planFiles = new Map();
    this.preparing = false; this.prepareTimer = null; this.prepareAgain = false;
    this.freeze = { revision: -1, signature: null, lanes: {}, masterFx: false, files: {} };
    this.freezing = false;
    this.transport = { playing: false, position: 0, updated: 0, client: null };
    this.busy = null; this.status = '准备就绪';
    this.watchTimer = setInterval(() => this.checkExternal(), 500);
    this.watchTimer.unref?.();
    this.library = vst.loadLibrary();
    this.scanning = false; this.scanStatus = ''; this.scanErrors = [];
    this.lastError = null;
    this.hostCaps = null;
    this.live = new Map(); // laneId -> { helper, signature, name, capture, timer }
    this.liveCaptureDir = process.env.SOUNDFRAMES_LIVE_CAPTURE || null;
    // Native real-time playback (soundframes-host --play) takes over whenever the project carries VST3 plugins.
    this.player = null; this.nativePlay = process.env.SOUNDFRAMES_NATIVE_PLAY !== '0'; this.playerError = null; this.playerReported = 0; this.playerReportedPlaying = false;
  }
  get open() { return !!this.file; }
  get root() { return this.file ? path.dirname(this.file) : null; }
  duration(p = this.project) { return p ? p.bars * 4 * 60 / p.bpm : 0; }
  beat(p = this.project) { return p ? 60 / p.bpm : 0.5; }

  snapshot() {
    return {
      open: this.open, path: this.file, project: this.project, revision: this.revision, structuralRevision: this.structuralRevision,
      canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0,
      undoLabel: this.undoStack.at(-1)?.label || null, redoLabel: this.redoStack.at(-1)?.label || null,
      savedAt: this.savedAt, status: this.status, busy: this.busy, preparing: this.preparing, lastError: this.lastError,
      plan: this.planSummary(), freeze: this.freezeSummary(), transport: this.transport,
      library: this.library, scanning: this.scanning, scanStatus: this.scanStatus, scanErrors: this.scanErrors,
      vst: { host: vst.hostAvailable(), editor: !!(this.hostCaps?.editor && this.hostCaps?.editorReady), live: !!this.hostCaps?.live, chain: !!this.hostCaps?.chain },
      live: this.liveSummary(),
      player: this.playerSummary(),
    };
  }
  planSummary() {
    if (!this.plan) return null;
    return { revision: this.plan.revision, duration: this.plan.duration, sampleRate: this.plan.sampleRate, clips: this.plan.clips };
  }
  freezeSummary() {
    return { revision: this.freeze.revision, signature: this.freeze.signature, lanes: this.freeze.lanes, masterFx: this.freeze.masterFx, busy: this.freezing || !!this.freeze.loading, unavailable: !!this.freeze.unavailable, native: !!this.freeze.native };
  }
  playerSummary() {
    const p = this.player;
    return { enabled: this.nativePlay, available: !!(this.hostCaps?.play && vst.hostAvailable()), active: this.playerActive, playing: !!p?.state.playing, position: p?.state.position || 0, cpu: p?.state.cpu || 0, error: this.playerError };
  }
  get playerActive() { return !!(this.player && this.player.active && this.freeze.native); }
  /** Native playback applies when the helper can play and the project carries any VST3 plugin (lane or
   *  master, bypassed or not), so a bypass toggle never flips the audio path. */
  nativeEligible(project = this.project) { return !!(this.nativePlay && this.hostCaps?.play && vst.hostAvailable() && project && ((project.lanes || []).some((l) => (l.plugins || []).length) || (project.master?.plugins || []).length)); }
  setStatus(text) { this.status = text; this.emit('status', { text, busy: this.busy, preparing: this.preparing }); }
  toast(kind, text, detail) { this.emit('toast', { kind, text, detail: detail || undefined }); }

  // ---------- opening ----------
  /** Serialize complete operations, including nested edits, with one queue per session. */
  exclusive(fn) {
    if (this.editContext.getStore()?.active) return fn();
    const result = this.editQueue.then(() => {
      const scope = { active: true };
      return this.editContext.run(scope, async () => { try { return await fn(); } finally { scope.active = false; } });
    });
    this.editQueue = result.catch(() => {});
    return result;
  }
  assertRevision(expected) {
    if (expected !== undefined && Number(expected) !== this.revision) throw revisionConflict();
  }
  audioExclusive(fn) {
    const result = this.audioQueue.then(fn);
    this.audioQueue = result.catch(() => {});
    return result;
  }
  async openProject(target) {
    const file = projectFile(target);
    if (!exists(file)) throw new EngineError(`找不到项目文件：${file}`);
    await this.withBusy('正在打开项目…', async () => {
      const text = fs.readFileSync(file, 'utf8');
      const r = await engine(['state'], { project: file });
      if (fs.readFileSync(file, 'utf8') !== text) throw revisionConflict();
      this.liveStop();
      this.closeEditors();
      this.playerRelease();
      this.file = file; this.project = r.state;
      this.lastError = null;
      this.savedText = text; this.externalError = null; this.savedAt = new Date().toISOString();
      this.undoStack = []; this.redoStack = []; this.plan = null; this.planFiles = new Map();
      this.freeze = { revision: -1, signature: null, lanes: {}, masterFx: false, files: {} };
      this.transport = { playing: false, position: 0, updated: Date.now(), client: null };
      this.revision++; this.structuralRevision = this.revision;
      rememberRecent(file);
      this.emitState('打开项目');
      this.schedulePrepare(50);
    });
    return this.snapshot();
  }
  async createProject(dir, { name, bpm = 120, bars = 16 } = {}) {
    const abs = path.resolve(dir);
    const file = path.join(abs, 'soundframes.json');
    if (exists(file)) throw new EngineError('该文件夹已经是一个项目，请打开它或换一个文件夹。');
    if (exists(abs) && fs.readdirSync(abs).some((n) => !n.startsWith('.'))) throw new EngineError('请选择一个空文件夹来存放新项目。');
    await engine(['init', '--name', name || path.basename(abs), '--bpm', bpm, '--bars', bars], { project: file });
    return this.openProject(file);
  }
  async openDemo({ fresh = false } = {}) {
    // Never regenerate audio into an occupied folder, even if its manifest is missing.
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
    for (let n = 1; ; n++) {
      const dir = path.join(PROJECTS_DIR, n === 1 ? 'Sunday Sketch' : `Sunday Sketch ${n}`);
      const file = path.join(dir, 'soundframes.json');
      if (!fresh && exists(file)) return this.openProject(file);
      try { fs.mkdirSync(dir); }
      catch (e) { if (e.code === 'EEXIST') continue; throw e; }
      return this.openProject(writeDemo(dir));
    }
  }
  closeProject() {
    this.liveStop();
    this.closeEditors();
    this.playerRelease();
    clearTimeout(this.prepareTimer);
    this.file = null; this.project = null; this.savedText = null; this.externalError = null; this.plan = null; this.undoStack = []; this.redoStack = [];
    this.planFiles.clear();
    this.freeze = { revision: -1, signature: null, lanes: {}, masterFx: false, files: {} };
    this.transport = { playing: false, position: 0, updated: Date.now(), client: null };
    this.revision++;
    this.structuralRevision = this.revision;
    this.emit('closed', { revision: this.revision });
  }

  // ---------- state changes ----------
  emitState(label) {
    if (this.live.size) this.liveRefresh();
    const s = this.snapshot();
    this.emit('state', { project: s.project, path: s.path, revision: s.revision, label, canUndo: s.canUndo, canRedo: s.canRedo, undoLabel: s.undoLabel, redoLabel: s.redoLabel, savedAt: s.savedAt, status: s.status });
  }
  commit(state, { label, previous, pushUndo = true } = {}) {
    if (pushUndo && previous) {
      this.undoStack.push({ label, text: JSON.stringify(previous) });
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
      this.redoStack = [];
    }
    const structural = structuralSignature(previous) !== structuralSignature(state);
    this.project = state; this.revision++;
    if (structural) { this.structuralRevision = this.revision; this.lastError = null; }
    this.savedAt = new Date().toISOString();
    this.status = '已自动保存';
    this.emitState(label);
    if (this.playerActive) {
      for (const [id, value] of Object.entries(bypassChanges(previous, state))) this.player.bypass(id, value);
      this.player.update(state);
    }
    if (structural) this.schedulePrepare();
    return state;
  }
  requireOpen() { if (!this.open) throw new EngineError('还没有打开项目。'); }
  assertDiskCurrent() {
    this.requireOpen();
    if (fs.readFileSync(this.file, 'utf8') !== this.savedText) throw revisionConflict();
  }
  // Let the engine validate and write a sibling manifest, then compare the original
  // immediately before rename. The watcher and revision check alone miss external
  // edits that arrive during an import, a render or engine validation.
  async withDraft(fn) {
    this.assertDiskCurrent();
    const file = path.join(this.root, `.sf-transaction-${crypto.randomUUID()}.json`);
    fs.writeFileSync(file, this.savedText, { flag: 'wx', mode: 0o600 });
    try { return await fn(file); }
    finally { fs.rmSync(file, { force: true }); }
  }
  publishDraft(file) {
    const text = fs.readFileSync(file, 'utf8');
    this.assertDiskCurrent();
    fs.renameSync(file, this.file);
    this.savedText = text;
  }
  async writeProject(project) {
    return this.withDraft(async (file) => {
      const state = await putProject(file, project);
      this.publishDraft(file);
      return state;
    });
  }
  async saveProject() {
    this.project = await this.writeProject(this.project);
    this.savedAt = new Date().toISOString();
    this.status = '项目已保存';
    this.emitState('保存项目');
    return { saved: true, path: this.file, savedAt: this.savedAt, revision: this.revision };
  }
  async withBusy(text, fn) {
    if (this.busy) throw new EngineError(`正在${this.busy}，请稍候。`);
    this.busy = text; this.setStatus(text);
    try { return await fn(); }
    finally { this.busy = null; this.setStatus(this.status === text ? '准备就绪' : this.status); }
  }
  /** Edit the in-memory project, validate through the engine, and write atomically. */
  async mutate(label, edit) {
    this.requireOpen();
    const previous = this.project;
    const next = structuredClone(previous);
    const result = await edit(next);
    if (result === false) return previous;
    if (JSON.stringify(next) === JSON.stringify(previous)) return previous;
    const state = await this.writeProject(next);
    return this.commit(state, { label, previous });
  }
  /** Run an engine verb that returns a new state (init/lane/audio/midi/region/note/project). */
  async command(args, { label } = {}) {
    this.assertDiskCurrent();
    if (!Array.isArray(args) || !args.length || args.some((a) => typeof a !== 'string')) throw new EngineError('args must be a nonempty string array');
    if (args.some((a) => /^--(?:project|dry-run|json)(?:=|$)/.test(a))) throw new EngineError('Project and transaction flags are managed by the session');
    const previous = this.project;
    const r = await engine([...args, '--dry-run'], { project: this.file });
    if (r?.state && JSON.stringify(r.state) !== JSON.stringify(previous)) {
      const state = await this.writeProject(r.state);
      this.commit(state, { label: label || args.slice(0, 2).join(' '), previous });
    }
    if (r?.state) r.dry_run = false;
    return r;
  }
  async replace(project, { label = '替换项目' } = {}) {
    this.requireOpen();
    const previous = this.project;
    const state = await this.writeProject(project);
    return this.commit(state, { label, previous });
  }
  async undo() {
    this.requireOpen();
    const entry = this.undoStack.at(-1);
    if (!entry) return this.project;
    const state = await this.writeProject(JSON.parse(entry.text));
    this.undoStack.pop();
    this.redoStack.push({ label: entry.label, text: JSON.stringify(this.project) });
    this.commit(state, { label: `撤销 · ${entry.label}`, previous: this.project, pushUndo: false });
    return state;
  }
  async redo() {
    this.requireOpen();
    const entry = this.redoStack.at(-1);
    if (!entry) return this.project;
    const state = await this.writeProject(JSON.parse(entry.text));
    this.redoStack.pop();
    this.undoStack.push({ label: entry.label, text: JSON.stringify(this.project) });
    this.commit(state, { label: `重做 · ${entry.label}`, previous: this.project, pushUndo: false });
    return state;
  }
  async checkExternal() {
    if (!this.file || this.busy) return;
    let text;
    try { text = fs.readFileSync(this.file, 'utf8'); } catch { return; }
    if (text === this.savedText) { this.externalError = null; return; }
    const file = this.file;
    try {
      const r = await engine(['state'], { project: file });
      if (file !== this.file || fs.readFileSync(file, 'utf8') !== text) return;
      const previous = this.project;
      this.savedText = text; this.externalError = null;
      this.commit(r.state, { label: '外部修改', previous, pushUndo: true });
      this.toast('info', '项目文件已在外部更新，已重新载入。');
    } catch (e) {
      // A partially saved external file may stay invalid across many polls.
      if (this.externalError !== e.message) this.toast('error', '外部修改无法载入', e.message);
      this.externalError = e.message;
    }
  }

  // ---------- preparation ----------
  schedulePrepare(delay = 250) {
    clearTimeout(this.prepareTimer);
    this.prepareTimer = setTimeout(() => this.prepare().catch((e) => log('prepare failed', e.message)), delay);
  }
  async prepare() {
    if (!this.file) return;
    if (this.preparing) { this.prepareAgain = true; return; }
    this.preparing = true;
    this.lastError = null;
    const revision = this.structuralRevision;
    const file = this.file;
    this.setStatus('正在准备声音…');
    try {
      const plan = await this.audioExclusive(() => engine(['prepare'], { project: file, onProgress: (f, m) => this.emit('progress', { task: 'prepare', fraction: f, message: m }) }));
      if (revision !== this.structuralRevision || !this.file) return;
      const files = new Map();
      const clips = (plan.clips || []).map((c) => {
        const key = path.basename(c.file, '.wav');
        files.set(key, c.file);
        return { id: c.id, lane: c.lane, at: c.at, dur: c.dur, key, url: `/api/clip/${key}.wav`, peaks: c.peaks };
      });
      this.plan = { revision, duration: plan.duration, sampleRate: plan.sample_rate, projectHash: plan.project_hash, clips, raw: plan };
      this.planFiles = files;
      this.status = '声音已准备';
      this.emit('plan', this.planSummary());
      this.emit('status', { text: this.status, busy: this.busy, preparing: false });
      if (this.nativeEligible()) this.playerLoad().catch((e) => { this.lastError = { task: 'player', message: e.message }; this.toast('error', '原生实时播放无法载入项目，改用冻结渲染', e.message); this.maybeFreeze().catch(() => {}); });
      else { this.playerRelease(); this.maybeFreeze().catch((e) => { this.lastError = { task: 'freeze', message: e.message }; this.toast('error', 'VST3 音轨无法在网页中试听', e.message); }); }
    } catch (e) {
      if (revision !== this.structuralRevision || file !== this.file) return;
      this.lastError = { task: 'prepare', message: e.message };
      this.status = '声音准备失败';
      this.toast('error', '无法准备声音', e.message);
      this.emit('plan-error', { message: e.message });
    } finally {
      this.preparing = false;
      this.emit('status', { text: this.status, busy: this.busy, preparing: false });
      if (this.prepareAgain || (this.file && revision !== this.structuralRevision)) { this.prepareAgain = false; this.schedulePrepare(0); }
    }
  }
  async maybeFreeze() {
    if (!this.file || !this.plan || this.plan.revision !== this.structuralRevision) return;
    const project = this.project;
    const masterFx = vst.masterHasPlugins(project);
    if (!vst.lanesWithPlugins(project).length) {
      this.freeze = { revision: this.structuralRevision, signature: null, lanes: {}, masterFx, files: {} };
      this.emit('freeze', this.freezeSummary());
      return;
    }
    if (!vst.hostAvailable()) {
      this.freeze = { revision: this.structuralRevision, signature: null, lanes: {}, masterFx, files: {}, unavailable: true };
      this.emit('freeze', { ...this.freezeSummary(), unavailable: true });
      return;
    }
    if (this.freezing) { this.freezeAgain = true; return; }
    this.freezing = true;
    const revision = this.structuralRevision;
    this.emit('freeze', { ...this.freezeSummary(), busy: true });
    try {
      const file = this.file, plan = this.plan.raw;
      const result = await this.audioExclusive(() => vst.freeze(file, project, plan, { onProgress: (f, m) => this.emit('progress', { task: 'freeze', fraction: f, message: m }) }));
      if (revision !== this.structuralRevision) return;
      const lanes = {};
      for (const [id, file] of Object.entries(result.lanes)) lanes[id] = `/api/freeze/${result.signature}/${id}.wav`;
      this.freeze = { revision, signature: result.signature, lanes, masterFx, files: result.lanes };
    } finally {
      this.freezing = false;
      if (this.file) this.emit('freeze', this.freezeSummary());
      if (this.freezeAgain) { this.freezeAgain = false; this.maybeFreeze().catch(() => {}); }
    }
  }
  // ---------- native real-time playback ----------
  /** Load the prepared project into the native player (starting it when needed); playback continues across reloads. */
  async playerLoad() {
    const revision = this.structuralRevision, project = this.project, plan = this.plan?.raw;
    if (!plan || !this.file) return;
    if (!this.player || this.player.closed) {
      const captureDir = process.env.SOUNDFRAMES_PLAY_CAPTURE || null;
      const player = new NativePlayer({ dir: path.join(this.root, '.soundframes', 'player'), capture: captureDir ? path.join(captureDir, `play-${Date.now()}.wav`) : null });
      this.player = player; this.playerError = null;
      player.on('position', (st) => { if (this.player === player) this.playerPosition(st); });
      player.on('ended', (st) => { if (this.player !== player) return; this.transport = { ...this.transport, playing: false, position: st.position, updated: Date.now(), client: 'native' }; this.emit('transport-state', this.transport); this.emit('player', { ...this.playerSummary(), ended: true }); });
      player.on('error-message', (m) => { if (this.player === player) { this.playerError = m; this.toast('error', '原生播放出错', m); this.emit('player', this.playerSummary()); } });
      player.on('exit', ({ error }) => {
        if (this.player !== player) return;
        this.player = null;
        if (!this.file) return;
        this.playerError = error || null;
        if (this.freeze.native) { this.freeze = { ...this.freeze, native: false, revision: -1 }; this.toast('error', '原生实时播放已停止，改用冻结渲染', error || undefined); this.emit('player', this.playerSummary()); this.maybeFreeze().catch(() => {}); }
      });
    }
    const player = this.player;
    this.freeze = { ...this.freeze, native: true, loading: true };
    this.emit('freeze', this.freezeSummary());
    try { await this.audioExclusive(() => player.load(project, plan, { revision })); }
    catch (e) { if (this.player === player) { this.playerError = e.message; player.close(); this.player = null; this.freeze = { ...this.freeze, native: false, loading: false, revision: -1 }; } throw e; }
    if (revision !== this.structuralRevision || this.player !== player) return;
    this.freeze = { revision, signature: null, lanes: {}, masterFx: vst.masterHasPlugins(project), files: {}, native: true, loading: false };
    player.update(this.project); player.metronome(!!this.transport.metronome);
    this.emit('freeze', this.freezeSummary());
    this.emit('player', this.playerSummary());
  }
  playerRelease() {
    if (!this.player) return;
    const player = this.player; this.player = null; player.close();
    if (this.freeze.native) this.freeze = { ...this.freeze, native: false, loading: false, revision: -1 };
  }
  playerPosition(st) {
    this.transport = { ...this.transport, playing: st.playing, position: st.position, updated: Date.now(), client: 'native' };
    const now = Date.now();
    if (now - this.playerReported >= 66 || st.playing !== this.playerReportedPlaying) {
      this.playerReported = now; this.playerReportedPlaying = st.playing;
      this.emit('player', { active: true, playing: st.playing, position: st.position, peak: st.peak, lanes: st.lanes, cpu: st.cpu });
    }
  }
  async setNativePlay(enabled) {
    this.nativePlay = !!enabled;
    if (!enabled) this.playerRelease();
    if (this.file) this.schedulePrepare(0);
    return this.playerSummary();
  }
  /** Transport executed by the native player (the browser only mirrors the reported state). */
  async playerTransport({ action, position, enabled, start, end }) {
    this.requireOpen();
    const p = this.player;
    switch (action) {
      case 'play': p.play(position ?? this.transport.position); break;
      case 'pause': p.pause(); break;
      case 'stop': p.stop(); break;
      case 'toggle': if (this.transport.playing) p.pause(); else p.play(this.transport.position); break;
      case 'seek': p.seek(position ?? 0); break;
      case 'metronome': this.transport.metronome = enabled !== false; p.metronome(enabled !== false); break;
      case 'loop': await this.setLoop({ enabled: enabled !== false, ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) }); break;
      default: throw new EngineError('Unknown transport action');
    }
    await new Promise((r) => setTimeout(r, 70));   // the helper reports its position within a block or two
    this.emit('transport-state', this.transport);
    return { action, position, enabled, start, end, accepted: true, executed: true, completed: true, native: true, commandId: null, transport: this.transport };
  }
  clipFile(key) { return this.planFiles.get(key) || null; }
  freezeFile(signature, lane) { return this.freeze.signature === signature ? this.freeze.files[lane] || null : null; }

  // ---------- transport (executed by the browser, mirrored here) ----------
  setTransport(state, client) {
    if (this.playerActive) {
      const { playing, position, ...rest } = state;
      if (rest.metronome !== undefined && rest.metronome !== this.transport.metronome) this.player.metronome(rest.metronome);
      this.transport = { ...this.transport, ...rest, updated: Date.now() };
    } else this.transport = { ...this.transport, ...state, updated: Date.now(), client: client || this.transport.client };
    this.emit('transport-state', this.transport);
  }
  transportCommand(action, params = {}) {
    this.requireOpen();
    this.emit('transport', { action, ...params });
    return { ok: true, action, ...params };
  }
  uiCommand(command) { this.emit('ui', command); return { ok: true }; }

  // ---------- convenience edits used by the HTTP API, CLI and MCP ----------
  laneOfKind(kind, preferred) {
    this.requireOpen();
    const lanes = this.project.lanes;
    if (preferred && !lanes.some((l) => l.id === preferred && l.type === kind)) throw new EngineError('Target track does not exist or has a different type');
    return lanes.find((l) => l.id === preferred && l.type === kind) || lanes.find((l) => l.type === kind) || null;
  }
  async addLane(kind, name) {
    this.requireOpen();
    const count = this.project.lanes.filter((l) => l.type === kind).length + 1;
    const word = { midi: '乐器', video: '视频' }[kind] || '音频';
    const r = await this.command(['lane', 'add', kind, '--name', name || `${word} ${count}`], { label: `添加${word}轨` });
    return r.state.lanes.at(-1);
  }
  /** A file under the open project's assets folder (video, poster) that the browser may stream. */
  assetFile(rel) {
    if (!this.open || !this.file || typeof rel !== 'string') return null;
    const root = path.dirname(this.file);
    const file = path.resolve(root, rel);
    if (!file.startsWith(path.join(root, 'assets') + path.sep)) return null;
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
    const assets = fs.realpathSync(path.join(root, 'assets')) + path.sep;
    return fs.realpathSync(file).startsWith(assets) ? file : null;
  }
  /** Reorder tracks: put `id` before `before` (or last when before is null). Region and lane ids do not change. */
  async moveLane(id, before) {
    return this.mutate('移动音轨', (p) => {
      const i = p.lanes.findIndex((l) => l.id === id);
      if (i < 0) throw new EngineError('找不到音轨');
      if (id === before) return false;
      const [item] = p.lanes.splice(i, 1);
      const j = before ? p.lanes.findIndex((l) => l.id === before) : -1;
      if (before && j < 0) throw new EngineError('目标音轨不存在');
      p.lanes.splice(j < 0 ? p.lanes.length : j, 0, item);
    });
  }
  async removeLane(id, { force = false } = {}) {
    const hasRegions = this.project.regions.some((r) => r.lane === id);
    if (hasRegions && !force) throw new EngineError('这条音轨还有片段。删除片段后再移除，或选择“连同片段一起删除”。');
    return this.mutate('删除音轨', (p) => {
      if (!p.lanes.some((l) => l.id === id)) throw new EngineError('找不到音轨');
      p.regions = p.regions.filter((r) => r.lane !== id);
      p.lanes = p.lanes.filter((l) => l.id !== id);
    });
  }
  /** Stage engine edits in a sibling manifest; only the validated final state becomes visible. */
  async stage(label, fn, { dryRun = false } = {}) {
    const previous = this.project;
    return this.withDraft(async (file) => {
      const result = await fn(file);
      const final = (await engine(['state'], { project: file })).state;
      if (!dryRun && JSON.stringify(final) !== JSON.stringify(previous)) {
        this.publishDraft(file);
        this.commit(final, { label, previous });
      }
      return { result, project: final, revision: this.revision, dry_run: dryRun };
    });
  }
  async batch(commands, { label = 'Agent batch', dryRun = false } = {}) {
    if (!Array.isArray(commands) || !commands.length || commands.length > 128) throw new EngineError('Use 1–128 commands per batch');
    for (const args of commands) {
      if (!Array.isArray(args) || !args.length || args.some((a) => typeof a !== 'string') || args.some((a) => /^--(?:project|dry-run|json)(?:=|$)/.test(a))) throw new EngineError('Invalid batch command or project override');
      if (!['lane', 'region', 'note', 'project'].includes(args[0]) && !(args[0] === 'midi' && args[1] === 'new')) throw new EngineError('Batches support lane, region, note, project and midi new only');
    }
    return this.stage(label, async (file) => {
      const results = [];
      for (let i = 0; i < commands.length; i++) {
        try { results.push(await engine(commands[i], { project: file })); }
        catch (e) { throw new EngineError(`Batch command ${i} failed: ${e.message}`, { code: 'BATCH_FAILED', index: i }); }
      }
      return results;
    }, { dryRun });
  }
  async importFile(src, kind, options = {}) { return (await this.importFiles([src], kind, options))[0]; }
  async importFiles(paths, kind, { lane, at = 0, name, dur } = {}) {
    if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string' || !exists(p))) throw new EngineError('Import paths must name existing files');
    const staged = await this.stage('导入素材', async (file) => {
      const regions = [];
      for (const src of paths) {
        const type = kind || fileKind(src);
        if (!['audio', 'midi', 'video'].includes(type)) throw new EngineError('只能导入音频、MIDI 或视频文件');
        let p = (await engine(['state'], { project: file })).state;
        let target = p.lanes.find((l) => l.type === type && (!lane || l.id === lane));
        if (lane && !target) throw new EngineError('Target track does not exist or has a different type');
        if (!target) { p = (await engine(['lane', 'add', type], { project: file })).state; target = p.lanes.at(-1); }
        const args = [type, 'add', src, '--lane', target.id, '--at', String(at)];
        if (name) args.push('--name', name);
        if (dur !== undefined) args.push('--dur', String(dur));
        const r = await engine(args, { project: file });
        regions.push(r.state.regions.at(-1));
      }
      return regions;
    });
    return staged.result;
  }
  async importBuffer(filename, buffer, kind, options = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-upload-'));
    const safe = path.basename(filename).replace(/[\\/:*?"<>|]/g, '_') || 'import';
    const file = path.join(dir, safe);
    fs.writeFileSync(file, buffer);
    try { return await this.importFile(file, kind, options); }
    finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  }
  async newMidi({ lane, at = 0, dur, instrument, name, notes } = {}) {
    const staged = await this.stage(notes ? '录制片段' : '新建片段', async (file) => {
      let p = (await engine(['state'], { project: file })).state;
      let target = p.lanes.find((l) => l.type === 'midi' && (!lane || l.id === lane));
      if (lane && !target) throw new EngineError('Target track does not exist or has a different type');
      if (!target) { p = (await engine(['lane', 'add', 'midi'], { project: file })).state; target = p.lanes.at(-1); }
      const inherit = target.instrument || p.regions.find((r) => r.lane === target.id)?.instrument || 'soft-keys';
      const args = ['midi', 'new', '--lane', target.id, '--at', String(at), '--dur', String(dur ?? this.beat() * 4), '--instrument', instrument || inherit, '--name', name || `${target.name} ${p.regions.filter((r) => r.lane === target.id).length + 1}`];
      const state = (await engine(args, { project: file })).state;
      const region = state.regions.at(-1);
      if (notes !== undefined) {
        region.notes = notes.map((n) => ({ ...n, velocity: n.velocity ?? 96, channel: n.channel ?? 0 }));
        await putProject(file, state);
      }
      return region;
    });
    return staged.result;
  }
  region(id) { const r = this.project?.regions.find((r) => r.id === id); if (!r) throw new EngineError('找不到片段'); return r; }
  async setRegion(id, fields, label = '编辑片段') {
    return this.mutate(label, (p) => {
      const r = p.regions.find((r) => r.id === id);
      if (!r) throw new EngineError('找不到片段');
      Object.assign(r, fields);
      if (fields.dur !== undefined) { r.fade_in = Math.min(r.fade_in, r.dur); r.fade_out = Math.min(r.fade_out, r.dur); }
      growToFit(p);
    });
  }
  async removeRegions(ids) {
    return this.mutate(ids.length > 1 ? '删除片段' : '删除片段', (p) => { p.regions = p.regions.filter((r) => !ids.includes(r.id)); });
  }
  async duplicateRegion(id, at) {
    const args = ['region', 'duplicate', id];
    if (at !== undefined) args.push('--at', String(at));
    const r = await this.command(args, { label: '复制片段' });
    return r.state.regions.at(-1);
  }
  async splitRegion(id, at) {
    const region = this.region(id);
    if (region.loop) throw new EngineError('循环片段不能拆分。先关闭该片段的“循环填充”，再拆分。');
    const r = await this.command(['region', 'split', id, '--at', String(at)], { label: '拆分片段' });
    return r.state.regions.at(-1);
  }
  async setNotes(id, notes, label = '编辑音符') {
    return this.mutate(label, (p) => {
      const r = p.regions.find((r) => r.id === id);
      if (!r || r.type !== 'midi') throw new EngineError('只有乐器片段有音符');
      r.notes = notes.map((n) => ({ at: +n.at, dur: +n.dur, key: Math.round(n.key), velocity: Math.round(n.velocity), channel: n.channel | 0 }));
    });
  }
  async setLane(id, fields, label = '调整音轨') {
    return this.mutate(label, (p) => {
      const l = p.lanes.find((l) => l.id === id);
      if (!l) throw new EngineError('找不到音轨');
      Object.assign(l, fields);
    });
  }
  async setMaster(fields, label = '调整主输出') { return this.mutate(label, (p) => { p.master = { ...p.master, ...fields }; }); }
  async setLoop(fields, label = '设置循环') { return this.mutate(label, (p) => { p.loop = { ...p.loop, ...fields }; }); }
  async setTempo(bpm) {
    const v = Number(bpm);
    if (!Number.isFinite(v) || v < 30 || v > 300) throw new EngineError('速度无效：30–300 BPM');
    return (await this.command(['project', 'set', 'bpm', String(v)], { label: '更改速度' })).state;
  }
  async setBars(value) {
    return this.mutate('项目长度', (p) => {
      const beat = 60 / p.bpm;
      const minBars = Math.ceil(Math.max(0, ...p.regions.map((r) => r.at + r.dur)) / (beat * 4));
      const next = Number(value);
      if (!Number.isInteger(next) || next < Math.max(1, minBars) || next > Math.min(512, Math.floor(3600 / (beat * 4)))) throw new EngineError('Invalid project length; cannot cut off clips or exceed one hour / 512 bars');
      p.bars = next;
      p.loop.end = Math.min(next * 4, p.loop.end);
      p.loop.start = Math.min(p.loop.start, p.loop.end - 0.25);
    });
  }
  /** A fresh chain entry for a library descriptor, optionally opened on one of its presets (file or id) — the library's "sounds". */
  presetConfig(descriptor, preset) {
    const config = vst.pluginConfig(descriptor);
    if (!preset) return config;
    const known = presets.listPresets({ path: descriptor.path, cid: descriptor.cid, name: descriptor.name, vendor: descriptor.vendor || 'VST3', instrument: !!descriptor.instrument }).find((x) => x.file === preset || x.id === preset);
    if (!known) throw new EngineError('找不到这个预设');
    const loaded = presets.loadPreset(known.file, descriptor.cid);
    config.state = loaded.state;
    config.preset = { name: known.name, file: known.file, group: known.group, mine: known.mine };
    config.presetModified = false;
    return config;
  }
  /** Every library entry's presets (factory files in the bundle / preset folders plus the user's snapshots), keyed by descriptor id. */
  soundList() {
    const cached = this._sounds;
    if (cached && cached.library === this.library && Date.now() - cached.at < 30000) return cached.value;
    const sounds = {};
    for (const d of this.library) sounds[vst.descriptorId(d)] = presets.listPresets({ path: d.path, cid: d.cid, name: d.name, vendor: d.vendor || 'VST3', instrument: !!d.instrument });
    const value = { sounds };
    this._sounds = { library: this.library, at: Date.now(), value };
    return value;
  }
  async setInstrument(laneId, instrument, preset) {
    // Built-in instrument ids apply to every region on the lane; a VST3 descriptor becomes slot zero
    // (opened on `preset` when the library picked a sound rather than the bare class).
    const config = typeof instrument === 'string' ? null : this.presetConfig(instrument, preset);
    return this.mutate('更换乐器', (p) => {
      const lane = p.lanes.find((l) => l.id === laneId);
      if (!lane || lane.type !== 'midi') throw new EngineError('只有乐器轨可以更换乐器');
      if (typeof instrument === 'string') {
        if (!INSTRUMENTS.some((i) => i.id === instrument)) throw new EngineError('未知乐器');
        lane.plugins = (lane.plugins || []).filter((x) => !x.instrument);
        lane.instrument = instrument;
        for (const r of p.regions) if (r.lane === laneId) r.instrument = instrument;
      } else {
        const chain = (lane.plugins || []).filter((x) => !x.instrument);
        if (chain.length >= 16) throw new EngineError('每条效果链最多 16 个插件。');
        chain.unshift(config);
        lane.plugins = chain;
      }
    });
  }
  chainOf(p, target) {
    if (target === 'master') { p.master.plugins = p.master.plugins || []; return p.master.plugins; }
    const lane = p.lanes.find((l) => l.id === target);
    if (!lane) throw new EngineError('找不到音轨');
    lane.plugins = lane.plugins || [];
    return lane.plugins;
  }
  async addEffects(target, descriptors, before, preset) {
    if (descriptors.some((d) => d.instrument)) throw new EngineError('这里只能添加效果器。乐器请在乐器轨的“乐器”选择器中更换。');
    // `preset` opens the first added effect on one of its presets (the library's sounds).
    const configs = descriptors.map((d, i) => this.presetConfig(d, i === 0 ? preset : undefined));
    return this.mutate('添加效果器', (p) => {
      const chain = this.chainOf(p, target);
      if (chain.length + descriptors.length > 16) throw new EngineError('每条效果链最多 16 个插件。');
      let index = before ? chain.findIndex((x) => x.id === before) : chain.length;
      if (index < 0) index = chain.length;
      const firstEffect = chain[0]?.instrument ? 1 : 0;
      chain.splice(Math.max(firstEffect, index), 0, ...configs);
    });
  }
  async editPlugin(target, id, edit, label = '编辑效果器') {
    return this.mutate(label, (p) => {
      const chain = this.chainOf(p, target);
      const i = chain.findIndex((x) => x.id === id);
      if (i < 0) throw new EngineError('找不到插件');
      edit(chain, i);
    });
  }
  async movePlugin(target, id, before) {
    return this.editPlugin(target, id, (chain, i) => {
      if (chain[i].instrument) throw new EngineError('乐器固定在链首。');
      const [item] = chain.splice(i, 1);
      let index = before ? chain.findIndex((x) => x.id === before) : chain.length;
      if (index < 0) index = chain.length;
      if (chain[index]?.instrument) index = 1;
      chain.splice(index, 0, item);
    }, '重排效果链');
  }
  async storePluginState(id, state) {
    return this.mutate('更新插件设置', (p) => {
      for (const chain of [...p.lanes.map((l) => l.plugins || []), p.master.plugins || []]) {
        const item = chain.find((x) => x.id === id);
        if (item) {
          item.state = state;
          // A selected preset stays named but shows as modified once the window changed the state.
          if (item.preset) { let same = false; try { same = presets.loadPreset(item.preset.file, item.cid).state.component === state?.component; } catch {} item.presetModified = !same; }
          return;
        }
      }
      return false;
    });
  }
  /** The library descriptor (vendor, name) behind a chain entry, falling back to the entry itself. */
  pluginDescriptor(config) {
    const d = vst.loadLibrary().find((x) => x.path === config.path && x.cid === config.cid);
    return { path: config.path, cid: config.cid, name: config.name, vendor: d?.vendor || 'VST3', instrument: !!config.instrument };
  }
  presetList(id) {
    const found = this.findPlugin(id);
    if (!found) throw new EngineError('找不到插件');
    return { presets: presets.listPresets(this.pluginDescriptor(found.config)), current: found.config.preset || null, modified: !!found.config.presetModified };
  }
  /** Restore a .vstpreset into the plugin: its state becomes the preset's component/controller state. */
  async applyPreset(id, file) {
    if (this.editors?.has(id)) throw new EngineError('Close the plugin editor before applying a preset');
    const found = this.findPlugin(id);
    if (!found) throw new EngineError('找不到插件');
    const known = presets.listPresets(this.pluginDescriptor(found.config)).find((p) => p.file === file || p.id === file);
    if (!known) throw new EngineError('找不到这个预设');
    const loaded = presets.loadPreset(known.file, found.config.cid);
    await this.mutate(`应用预设 ${known.name}`, (p) => {
      for (const chain of [...p.lanes.map((l) => l.plugins || []), p.master.plugins || []]) {
        const item = chain.find((x) => x.id === id);
        if (item) { item.state = loaded.state; item.preset = { name: known.name, file: known.file, group: known.group, mine: known.mine }; item.presetModified = false; return; }
      }
      return false;
    });
    return { preset: known };
  }
  /** Save the plugin's current settings as a user preset (asking the plugin for its default state when it was never edited). */
  async savePreset(id, name) {
    if (this.editors?.has(id)) throw new EngineError('Close the plugin editor before saving its current state');
    const found = this.findPlugin(id);
    if (!found) throw new EngineError('找不到插件');
    if (!name || !String(name).trim()) throw new EngineError('给预设起个名字');
    let state = found.config.state;
    if (!state?.component) state = await vst.pluginState(found.config);
    const descriptor = this.pluginDescriptor(found.config);
    const file = presets.saveUserPreset(descriptor, name, state);
    this._sounds = null;
    const entry = { name: path.basename(file, '.vstpreset'), file, group: '我的', mine: true };
    await this.mutate(`保存预设 ${entry.name}`, (p) => {
      for (const chain of [...p.lanes.map((l) => l.plugins || []), p.master.plugins || []]) {
        const item = chain.find((x) => x.id === id);
        if (item) { item.state = state; item.preset = entry; item.presetModified = false; return; }
      }
      return false;
    });
    return { preset: entry };
  }
  async deletePreset(id, file) {
    const found = this.findPlugin(id);
    if (!found) throw new EngineError('找不到插件');
    presets.deleteUserPreset(this.pluginDescriptor(found.config), file);
    this._sounds = null;
    if (found.config.preset?.file === file) await this.mutate('删除预设', (p) => { const item = [...p.lanes.flatMap((l) => l.plugins || []), ...(p.master.plugins || [])].find((x) => x.id === id); if (item) { delete item.preset; delete item.presetModified; } });
    return { ok: true };
  }
  findPlugin(id) {
    this.requireOpen();
    for (const l of this.project.lanes) for (const x of l.plugins || []) if (x.id === id) return { target: l.id, config: x };
    for (const x of this.project.master.plugins || []) if (x.id === id) return { target: 'master', config: x };
    return null;
  }

  // ---------- live audition of VST3 instruments ----------
  liveSummary() {
    const lanes = {};
    // Tracks whose live notes join the native player (their chain already runs in the timeline).
    if (this.playerActive) for (const l of this.project?.lanes || []) { const inst = vst.activePlugins(l.plugins).find((p) => p.instrument); if (l.type === 'midi' && inst) lanes[l.id] = { name: inst.name, native: true }; }
    for (const [id, e] of this.live) lanes[id] = { name: e.name };
    return { lanes, host: !!this.hostCaps?.live, native: this.playerActive };
  }
  /** The built-in voice a track plays when it has no VST3 instrument (its first clip's instrument). */
  builtinInstrument(lane) { return lane.instrument || this.project.regions.find((r) => r.lane === lane.id)?.instrument || 'soft-keys'; }
  /** Live chain of a track: its active VST3 instrument (or the built-in voice) followed by its active effects. */
  liveChain(lane, instrument) {
    const plugins = vst.activePlugins(lane.plugins);
    const inst = plugins.find((p) => p.instrument);
    const builtin = inst ? null : (instrument || this.builtinInstrument(lane));
    return { plugins, inst, builtin, effects: plugins.filter((p) => !p.instrument) };
  }
  /** Send one note to the track's chain (VST3 instrument or built-in voice, then its effects) through a native helper on the system output. */
  async liveNote(laneId, { key, on = true, velocity = 0.8, channel = 0, instrument } = {}) {
    this.requireOpen();
    const lane = this.project.lanes.find((l) => l.id === laneId);
    if (!lane || lane.type !== 'midi') throw new EngineError('只有乐器轨可以实时试听。');
    if (!this.hostCaps) this.hostCaps = await vst.hostCapabilities();
    const chain = this.liveChain(lane, instrument);
    // Nothing native on this track: the browser voice plays it. An old helper cannot run chains or built-in voices.
    if (!chain.inst && (!chain.effects.length || !this.hostCaps.chain)) return { live: false };
    if (!this.hostCaps.live) return { live: false, reason: '宿主助手不支持实时试听，请重新运行 scripts/install-web.sh。' };
    const name = chain.inst ? chain.inst.name : (INSTRUMENTS.find((i) => i.id === chain.builtin)?.name || chain.builtin);
    // An open window of any plugin on this track already runs the whole chain on the output: play into it.
    const editor = (lane.plugins || []).map((p) => this.editors?.get(p.id)).find(Boolean);
    if (editor) { editor.note(key, on, velocity, channel); if (this.live.has(laneId)) this.liveStop(laneId); return { live: true, name, editor: true, chain: chain.effects.length }; }
    // The native player already runs this track's chain in real time: the note joins the timeline.
    if (this.playerActive && chain.inst) { if (this.live.has(laneId)) this.liveStop(laneId); this.player.note(laneId, key, on, velocity, channel); return { live: true, name, native: true, chain: chain.effects.length }; }
    const config = { name, builtin: chain.builtin || undefined, plugins: this.hostCaps.chain ? chain.plugins : [chain.inst] };
    const signature = vst.liveSignature(config, this.project.bpm);
    let entry = this.live.get(laneId);
    if (entry && (entry.signature !== signature || entry.helper.closed)) { this.liveStop(laneId); entry = null; }
    if (!entry) {
      let capture = null;
      if (this.liveCaptureDir) { fs.mkdirSync(this.liveCaptureDir, { recursive: true }); capture = path.join(this.liveCaptureDir, `${laneId}-${Date.now()}.wav`); }
      const helper = new vst.LivePlugin(config, { bpm: this.project.bpm, capture });
      entry = { helper, signature, name, capture, timer: null };
      this.live.set(laneId, entry);
      helper.exited.then(() => { if (this.live.get(laneId) === entry) { clearTimeout(entry.timer); this.live.delete(laneId); this.emit('live', this.liveSummary()); } });
      this.emit('live', this.liveSummary());
    }
    try { await entry.helper.ready; } catch (e) { if (this.live.get(laneId) === entry) this.live.delete(laneId); throw new EngineError(`${name} 实时试听失败：${e.message}`); }
    entry.helper.note(key, on, velocity, channel);
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.liveStop(laneId), 10 * 60 * 1000);
    entry.timer.unref?.();
    return { live: true, name, chain: chain.effects.length };
  }
  livePanic(laneId) {
    if (this.playerActive) this.player.panic(laneId);
    for (const [id, e] of this.live) if (!laneId || id === laneId) e.helper.panic();
    for (const ed of this.editors?.values() || []) ed.panic();
  }
  /** Remember an open plugin window so live notes for its track go to it while it is open. */
  registerEditor(pluginId, editor) {
    if (!this.editors) this.editors = new Map();
    this.editors.set(pluginId, editor);
    for (const [laneId, e] of [...this.live]) { const lane = this.project?.lanes.find((l) => l.id === laneId); if ((lane?.plugins || []).some((p) => p.id === pluginId)) { void e; this.liveStop(laneId); } }
    editor.closed.finally(() => { if (this.editors.get(pluginId) === editor) this.editors.delete(pluginId); }).catch?.(() => {});
  }
  closeEditors() {
    for (const editor of this.editors?.values() || []) { editor.panic(); editor.close?.(); }
    this.editors?.clear();
  }
  /** Stop live helpers (all, or one lane). Returns what was stopped, with the capture file when enabled. */
  liveStop(laneId) {
    const stops = [];
    for (const [id, e] of [...this.live]) {
      if (laneId && id !== laneId) continue;
      clearTimeout(e.timer); e.helper.close(); this.live.delete(id);
      stops.push({ lane: id, capture: e.capture, exited: e.helper.exited });
    }
    if (stops.length) this.emit('live', this.liveSummary());
    return stops;
  }
  /** Drop helpers whose instrument, saved state or tempo changed; the next note starts a fresh one. */
  liveRefresh() {
    for (const [id, e] of [...this.live]) {
      const lane = this.project?.lanes.find((l) => l.id === id);
      if (!lane || lane.type !== 'midi') { this.liveStop(id); continue; }
      const chain = this.liveChain(lane);
      const name = chain.inst?.name || INSTRUMENTS.find((i) => i.id === chain.builtin)?.name || chain.builtin;
      const config = { name, builtin: chain.builtin || undefined, plugins: this.hostCaps.chain ? chain.plugins : [chain.inst] };
      if (vst.liveSignature(config, this.project.bpm) !== e.signature) this.liveStop(id);
    }
  }

  // ---------- VST3 library ----------
  async scanPlugins(paths) {
    if (this.scanning) throw new EngineError('正在扫描，请稍候。');
    this.scanning = true; this.scanErrors = [];
    const targets = paths && paths.length ? paths : vst.installedPaths();
    this.emit('library', { library: this.library, scanning: true, status: `扫描 ${targets.length} 个插件…`, errors: [] });
    try {
      const result = await vst.scan(targets, (status) => { this.scanStatus = status; this.emit('library', { library: this.library, scanning: true, status, errors: [] }); });
      this.library = result.library; this.scanErrors = result.failures;
      this.scanStatus = `${this.library.length} 个 VST3 · ${result.failures.length} 个未能扫描`;
      return result;
    } finally {
      this.scanning = false;
      this.emit('library', { library: this.library, scanning: false, status: this.scanStatus, errors: this.scanErrors });
    }
  }

  // ---------- export ----------
  async exportMix(output, { stems = true, normalize, targetLufs, ceiling } = {}) {
    this.requireOpen();
    if (!/\.wav$/i.test(output)) output += '.wav';
    return this.withBusy('正在导出混音…', async () => {
      const args = ['render', '--output', output];
      if (stems) args.push('--stems');
      const render = (file) => this.audioExclusive(() => engine(args, { project: file, onProgress: (f, m) => this.emit('progress', { task: 'export', fraction: f, message: m }) }));
      let result;
      if (normalize !== undefined || targetLufs !== undefined || ceiling !== undefined) {
        result = (await this.stage('导出设置', async (file) => {
          const p = structuredClone(this.project);
          if (normalize !== undefined) p.master.normalize = normalize;
          if (targetLufs !== undefined) p.master.target_lufs = Number(targetLufs);
          if (ceiling !== undefined) p.master.ceiling = Number(ceiling);
          await putProject(file, p);
          return render(file);
        })).result;
      } else {
        // Render the same snapshot the user approved, even when export settings
        // did not change. A queued render must not read a newer manifest.
        result = await this.withDraft(render);
      }
      this.status = '混音已导出';
      this.emit('exported', { output, result });
      return result;
    });
  }
  async check(output) {
    this.assertDiskCurrent();
    const result = await engine(['check', '--output', output], { project: this.file });
    this.assertDiskCurrent();
    return result;
  }
}

// Public operations lock once; composed operations re-enter the same lock. This also covers
// file watching and plugin-window callbacks, which do not pass through the HTTP router.
for (const name of ['saveProject', 'openProject', 'createProject', 'openDemo', 'closeProject', 'mutate', 'command', 'replace', 'undo', 'redo', 'checkExternal', 'addLane', 'moveLane', 'removeLane', 'stage', 'batch', 'importFiles', 'importFile', 'importBuffer', 'newMidi', 'setRegion', 'removeRegions', 'duplicateRegion', 'splitRegion', 'setNotes', 'setLane', 'setMaster', 'setLoop', 'setTempo', 'setBars', 'setInstrument', 'addEffects', 'editPlugin', 'movePlugin', 'storePluginState', 'applyPreset', 'savePreset', 'deletePreset', 'exportMix', 'check']) {
  const operation = Session.prototype[name];
  Session.prototype[name] = function (...args) { return this.exclusive(() => operation.apply(this, args)); };
}

export function growToFit(p) {
  const end = Math.max(0, ...p.regions.map((r) => r.at + r.dur));
  const bars = Math.ceil(end / (240 / p.bpm) - 1e-9);
  if (bars > p.bars) p.bars = bars;
}
