// Web Audio playback engine. Plays the engine-prepared clip WAVs (the same PCM the export uses),
// applies lane gain / linear stereo balance / mute / solo and master gain live, loops sample-accurately,
// and synthesizes the monitoring click. Lanes with VST3 plugins play frozen stems instead.
import { S, bus, duration, beat, bpm, dbToGain, clamp } from './state.js';
import { parseWav, toAudioBuffer } from './wav.js';
import { Recorder, LiveSynth } from './record.js';
import { act } from './api.js';
import { t } from './i18n.js';

const LOOKAHEAD = 0.25;
class Lane {
  constructor(ctx, master) {
    this.input = ctx.createGain();
    this.gain = ctx.createGain();
    this.split = ctx.createChannelSplitter(2);
    this.l = ctx.createGain(); this.r = ctx.createGain();
    this.merge = ctx.createChannelMerger(2);
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 512;
    this.input.connect(this.gain); this.gain.connect(this.split);
    this.split.connect(this.l, 0); this.split.connect(this.r, 1);
    this.l.connect(this.merge, 0, 0); this.r.connect(this.merge, 0, 1);
    this.merge.connect(this.analyser); this.analyser.connect(master);
    this.buf = new Float32Array(this.analyser.fftSize);
  }
  peak() { this.analyser.getFloatTimeDomainData(this.buf); let p = 0; for (let i = 0; i < this.buf.length; i++) { const v = Math.abs(this.buf[i]); if (v > p) p = v; } return p; }
  disconnect() { try { this.analyser.disconnect(); this.input.disconnect(); } catch {} }
}

export class Engine {
  constructor() {
    this.ctx = null; this.lanes = new Map(); this.buffers = new Map(); this.clips = []; this.sources = new Set();
    this.playing = false; this.segments = []; this.stopAt = null; this.cursor = 0; this.metronome = false; this.clickUntil = -1;
    this.loading = 0; this.planKey = null; this.pending = null;
    this.blocked = false;
    this.clicks = new Set(); this.playTimer = null; this.startingRecording = false;
    this.recording = null; this.recordClick = false; this.recorder = new Recorder(this); this.live = new LiveSynth(this); this.sinkId = '';
  }
  async ensure() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx({ sampleRate: 48000, latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.masterSplit = this.ctx.createChannelSplitter(2);
      this.anL = this.ctx.createAnalyser(); this.anR = this.ctx.createAnalyser(); this.anL.fftSize = this.anR.fftSize = 512;
      this.master.connect(this.masterSplit); this.masterSplit.connect(this.anL, 0); this.masterSplit.connect(this.anR, 1);
      this.master.connect(this.ctx.destination);
      this.mbuf = new Float32Array(512);
      this.timer = setInterval(() => this.tick(), 40);
      this.applyMix();
    }
    if (this.ctx.state !== 'running') {
      try { await this.ctx.resume(); } catch {}
    }
    const blocked = this.ctx.state !== 'running';
    if (blocked !== this.blocked) { this.blocked = blocked; S.audioBlocked = blocked; bus.emit('audio-blocked', blocked); }
    return !blocked;
  }
  laneNode(id) {
    if (!this.lanes.has(id)) this.lanes.set(id, new Lane(this.ctx, this.master));
    return this.lanes.get(id);
  }
  /** Mixer state from the project: gain, linear balance, mute/solo, master. Safe to call often. */
  applyMix() {
    if (!this.ctx || !S.project) return;
    const p = S.project, t = this.ctx.currentTime, ramp = 0.02;
    const hasSolo = p.lanes.some((l) => l.solo);
    for (const l of p.lanes) {
      const node = this.laneNode(l.id);
      const audible = !l.muted && (!hasSolo || l.solo);
      const g = audible ? dbToGain(l.gain) : 0;
      node.gain.gain.setTargetAtTime(g, t, ramp);
      node.l.gain.setTargetAtTime(1 - Math.max(0, l.pan), t, ramp);
      node.r.gain.setTargetAtTime(1 + Math.min(0, l.pan), t, ramp);
    }
    for (const [id, node] of this.lanes) if (!p.lanes.some((l) => l.id === id)) { node.disconnect(); this.lanes.delete(id); }
    this.master.gain.setTargetAtTime(dbToGain(p.master?.gain ?? -3), t, ramp);
    if (this.playing && this.loopChanged(p.loop)) this.restart(this.position());
    this.lastLoop = JSON.stringify(p.loop);
  }
  loopChanged(loop) { return this.lastLoop !== undefined && this.lastLoop !== JSON.stringify(loop); }
  /** Native real-time playback: the helper plays the timeline; this engine only mirrors its transport and meters. */
  get native() { return !!S.freeze?.native; }
  /** Load prepared clips (and frozen VST3 stems); reschedules seamlessly while playing. */
  async loadPlan(plan, freeze) {
    if (!plan) { this.clips = []; this.planKey = null; this.pending = null; this.buffers.clear(); return; }
    if (freeze?.native) { const had = this.clips.length || this.sources.size; this.clips = []; this.planKey = null; this.pending = null; this.stopSources(); this.segments = []; if (had) bus.emit('clips-ready', { count: 0 }); return; }
    const key = plan.revision + ':' + (freeze?.signature || '') + ':' + Object.keys(freeze?.lanes || {}).join(',');
    if (key === this.planKey && !this.loadingFailed) return;
    this.planKey = key;
    this.pending = key;
    const wanted = [];
    const frozen = freeze?.lanes || {};
    for (const c of plan.clips) if (!frozen[c.lane]) wanted.push({ id: c.id, lane: c.lane, at: c.at, dur: c.dur, url: c.url, cacheKey: c.key });
    for (const [lane, url] of Object.entries(frozen)) wanted.push({ id: 'freeze:' + lane, lane, at: 0, dur: plan.duration, url, cacheKey: url });
    this.loading++; bus.emit('loading', true);
    try {
      const need = wanted.filter((w) => !this.buffers.has(w.cacheKey));
      await Promise.all(need.map(async (w) => {
        const res = await fetch(w.url);
        if (!res.ok) throw new Error(t('无法读取声音 {id}', { id: w.id }));
        const parsed = parseWav(await res.arrayBuffer());
        if (this.pending === key) this.buffers.set(w.cacheKey, { parsed, buffer: null });
      }));
      if (this.pending !== key) return; // superseded
      if (this.ctx) for (const w of wanted) { const e = this.buffers.get(w.cacheKey); if (e && !e.buffer) e.buffer = toAudioBuffer(this.ctx, e.parsed); }
      this.clips = wanted;
      const keep = new Set(wanted.map((w) => w.cacheKey));
      for (const k of [...this.buffers.keys()]) if (!keep.has(k)) this.buffers.delete(k);
      this.loadingFailed = false;
      if (this.playing) this.restart(this.position());
      bus.emit('clips-ready', { count: wanted.length });
    } catch (e) {
      if (this.pending !== key) return;
      this.loadingFailed = true;
      bus.emit('toast', { kind: 'error', text: t('声音加载失败'), detail: e.message });
    } finally { this.loading--; bus.emit('loading', this.loading > 0); }
  }
  bufferFor(clip) { const e = this.buffers.get(clip.cacheKey); if (!e) return null; if (!e.buffer && this.ctx) e.buffer = toAudioBuffer(this.ctx, e.parsed); return e.buffer; }

  // ---- transport ----
  loop() { const l = S.project?.loop; if (!l || !l.enabled) return null; const b = beat(); return { start: l.start * b, end: l.end * b }; }
  async play(at, { ctxStart } = {}) {
    if (!S.project) return false;
    clearTimeout(this.playTimer);
    if (this.native) {
      let pos = at ?? this.position();
      if (pos >= duration() - 1e-6 && !this.recording) pos = 0;
      const delay = ctxStart && this.ctx ? Math.max(0, (ctxStart - this.ctx.currentTime) * 1000) : 0;
      const go = () => act.transport('play', { position: pos }).catch((e) => bus.emit('toast', { kind: 'error', text: t('原生播放失败'), detail: e.message }));
      if (delay) this.playTimer = setTimeout(go, delay); else await go();
      this.nativeCommandAt = performance.now() + delay;
      this.playing = true; this.cursor = pos;
      S.player = { ...S.player, playing: true, position: pos, updated: performance.now() + delay };
      bus.emit('transport', { playing: true, position: pos, recording: !!this.recording });
      return true;
    }
    const ok = await this.ensure();
    if (!ok) { bus.emit('toast', { kind: 'info', text: t('浏览器暂未允许播放声音，请点击页面任意位置后再试。') }); return false; }
    let pos = at ?? this.cursor;
    const total = duration();
    if (pos >= total - 1e-6 && !this.recording) pos = 0;
    const loop = this.recording ? null : this.loop();
    if (loop && pos >= loop.end) pos = loop.start;
    this.stopSources();
    this.segments = [];
    this.playing = true;
    this.cursor = pos;
    this.clickUntil = -1;
    this.scheduleFrom(pos, ctxStart ?? this.ctx.currentTime + 0.05);
    bus.emit('transport', { playing: true, position: pos, recording: !!this.recording });
    return true;
  }
  scheduleFrom(pos, ctxStart) {
    const loop = this.recording ? null : this.loop();
    const total = duration();
    const end = loop && pos < loop.end ? loop.end : Math.max(total, this.recording ? pos + 3600 : total);
    for (const clip of this.clips) {
      const buffer = this.bufferFor(clip);
      if (!buffer) continue;
      const clipEnd = clip.at + Math.min(clip.dur, buffer.duration);
      const from = Math.max(pos, clip.at), to = Math.min(end, clipEnd);
      if (to - from <= 1e-6) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.laneNode(clip.lane).input);
      const when = ctxStart + (from - pos);
      src.start(when, from - clip.at, to - from);
      this.sources.add(src);
      src.onended = () => this.sources.delete(src);
    }
    this.segments.push({ ctxStart, pos, end, loopsBack: !!(loop && end === loop.end) });
    if (this.segments.length > 8) this.segments.shift();
  }
  currentSegment(now = this.ctx?.currentTime || 0) {
    let seg = null;
    for (const s of this.segments) if (s.ctxStart <= now + 1e-9) seg = s;
    return seg || this.segments[0] || null;
  }
  position() {
    if (this.native) {
      const st = S.player;
      if (!st || !st.playing) return this.playing ? this.cursor : (st?.position ?? this.cursor);
      return clamp(st.position + Math.max(0, performance.now() - st.updated) / 1000, 0, duration());
    }
    if (!this.playing || !this.ctx) return this.cursor;
    const now = this.ctx.currentTime;
    const seg = this.currentSegment(now);
    if (!seg) return this.cursor;
    return clamp(seg.pos + (now - seg.ctxStart), seg.pos, seg.end);
  }
  tick() {
    if (this.native || !this.playing || !this.ctx) return;
    const now = this.ctx.currentTime;
    const last = this.segments[this.segments.length - 1];
    if (!last) return;
    const lastEnd = last.ctxStart + (last.end - last.pos);
    if (last.loopsBack) {
      if (now > lastEnd - LOOKAHEAD - 0.05) { const loop = this.loop(); if (loop) this.scheduleFrom(loop.start, lastEnd); else this.segments[this.segments.length - 1].loopsBack = false; }
    } else if (now >= lastEnd) {
      this.cursor = last.end >= duration() - 1e-6 ? 0 : last.end;
      this.playing = false; this.stopSources(); this.segments = [];
      if (this.recording) { const r = this.stopRecording(); bus.emit('record-done', r); }
      bus.emit('transport', { playing: false, position: this.cursor, ended: true });
      return;
    }
    if (this.metronome || this.recordClick) this.scheduleClicks(now);
  }
  scheduleClicks(now) {
    const b = beat(), horizon = now + LOOKAHEAD;
    for (const seg of this.segments) {
      const segEndCtx = seg.ctxStart + (seg.end - seg.pos);
      if (segEndCtx < now) continue;
      const fromCtx = Math.max(now, seg.ctxStart, this.clickUntil);
      if (fromCtx >= Math.min(horizon, segEndCtx)) continue;
      const fromPos = seg.pos + (fromCtx - seg.ctxStart);
      let beatIndex = Math.ceil(fromPos / b - 1e-6);
      for (; ; beatIndex++) {
        const posBeat = beatIndex * b;
        if (posBeat >= seg.end - 1e-9) break;
        const ctxTime = seg.ctxStart + (posBeat - seg.pos);
        if (ctxTime >= horizon) break;
        if (ctxTime < fromCtx - 1e-6) continue;
        this.click(ctxTime, beatIndex % 4 === 0);
      }
      this.clickUntil = Math.min(horizon, segEndCtx);
    }
  }
  click(time, accent) {
    const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
    osc.frequency.value = accent ? 1500 : 1000;
    g.gain.setValueAtTime(0.16, time); g.gain.exponentialRampToValueAtTime(0.001, time + 0.035);
    osc.connect(g); g.connect(this.master);
    this.clicks.add(osc);
    osc.onended = () => this.clicks.delete(osc);
    osc.start(time); osc.stop(time + 0.04);
  }
  cancelScheduledPlayback() {
    clearTimeout(this.playTimer); this.playTimer = null;
    for (const osc of this.clicks) { try { osc.stop(); } catch {} }
    this.clicks.clear();
  }
  pause() {
    this.cancelScheduledPlayback();
    if (!this.playing) return;
    if (this.native) { this.nativeCommandAt = performance.now(); act.transport('pause').catch(() => {}); }
    this.cursor = this.position(); this.playing = false; this.stopSources(); this.segments = [];
    if (this.recording) { const r = this.stopRecording(); bus.emit('record-done', r); }
    bus.emit('transport', { playing: false, position: this.cursor });
  }
  stop({ local = false } = {}) {
    this.cancelScheduledPlayback();
    const was = this.playing;
    if (!local && this.native) { this.nativeCommandAt = performance.now(); act.transport('stop').catch(() => {}); }
    if (this.recording) { this.cursor = this.position(); this.playing = false; this.stopSources(); this.segments = []; const r = this.stopRecording(); bus.emit('record-done', r); bus.emit('transport', { playing: false, position: this.cursor, stopped: true, was }); return; }
    this.playing = false; this.stopSources(); this.segments = []; this.cursor = 0; bus.emit('transport', { playing: false, position: 0, stopped: true, was });
  }
  async setSink(id) {
    await this.ensure();
    if (!this.ctx.setSinkId) throw new Error(t('此浏览器不支持选择输出设备（Chrome 110+ 支持）'));
    await this.ctx.setSinkId(!id || id === 'default' ? '' : id);
    this.sinkId = id || '';
  }
  latencySeconds() { return this.ctx ? (this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0) : 0; }

  // ---- recording ----
  /** Start recording on a track: audio from the microphone, or notes from musical typing / MIDI. */
  async startRecording({ lane, kind, position, countInBars = 0, click = true, deviceId, channels = 1, monitor = false, instrument = 'soft-keys' }) {
    if (this.recording || this.startingRecording) return false;
    const project = S.path;
    this.startingRecording = true;
    try {
      if (!(await this.ensure()) || S.path !== project) return false;
      if (kind === 'audio') await this.recorder.start({ deviceId, channels, monitor });
      if (S.path !== project) { if (kind === 'audio') this.recorder.stop(); return false; }
    } finally { this.startingRecording = false; }
    const pos = clamp(position ?? this.cursor, 0, Math.max(0, duration()));
    const b = beat();
    const start = this.ctx.currentTime + 0.08;
    const countIn = countInBars * 4 * b;
    for (let i = 0; i < countInBars * 4; i++) this.click(start + i * b, i % 4 === 0);
    const ctxStart = start + countIn;
    this.recording = { project, lane, kind, startPos: pos, ctxStart, countInStart: start, instrument, notes: [], held: new Map() };
    this.recordClick = click;
    this.cursor = pos;
    await this.play(pos, { ctxStart });
    bus.emit('record', { state: 'recording', lane, kind, startPos: pos });
    return true;
  }
  recordPosition() { return this.recording ? Math.max(this.recording.startPos, this.position()) : 0; }
  countInRemaining() { if (!this.recording || !this.ctx) return 0; return Math.max(0, this.recording.ctxStart - this.ctx.currentTime); }
  captureNote(key, velocity, on) {
    const rec = this.recording; if (!rec || rec.kind !== 'midi') return;
    const p = this.recordPosition();
    if (on) rec.held.set(key, { start: p, velocity });
    else { const h = rec.held.get(key); if (h) { rec.notes.push({ at: h.start - rec.startPos, dur: Math.max(0.05, p - h.start), key, velocity: h.velocity }); rec.held.delete(key); } }
  }
  stopRecording() {
    const rec = this.recording; if (!rec) return null;
    const endPos = this.recordPosition();
    for (const [key, h] of rec.held) rec.notes.push({ at: h.start - rec.startPos, dur: Math.max(0.05, endPos - h.start), key, velocity: h.velocity });
    rec.held.clear();
    this.recording = null; this.recordClick = false;
    const result = { project: rec.project, lane: rec.lane, kind: rec.kind, startPos: rec.startPos, endPos, ctxStart: rec.ctxStart, instrument: rec.instrument, notes: rec.notes, latency: this.latencySeconds() };
    if (rec.kind === 'audio') result.audio = this.recorder.stop();
    bus.emit('record', { state: 'stopped' });
    return result;
  }
  seek(pos) {
    pos = clamp(pos, 0, duration());
    if (this.native) {
      act.transport('seek', { position: pos }).catch(() => {});
      this.cursor = pos; S.player = { ...S.player, position: pos, updated: performance.now() };
      if (!this.playing) bus.emit('transport', { playing: false, position: pos });
      return;
    }
    if (this.playing) this.restart(pos); else { this.cursor = pos; bus.emit('transport', { playing: false, position: pos }); }
  }
  restart(pos) { if (!this.ctx || this.native) return; this.stopSources(); this.segments = []; this.clickUntil = -1; this.scheduleFrom(pos, this.ctx.currentTime + 0.03); }
  stopSources() { for (const s of this.sources) { try { s.stop(); } catch {} } this.sources.clear(); }
  setMetronome(on) { this.metronome = on; this.clickUntil = -1; if (this.native) act.transport('metronome', { enabled: !!on }).catch(() => {}); }
  meters() {
    if (this.native) { const st = S.player; const fresh = st && performance.now() - st.updated < 400; return { master: fresh ? st.peak || [0, 0] : [0, 0], lanes: fresh ? st.lanes || {} : {} }; }
    const out = { master: [0, 0], lanes: {} };
    if (!this.ctx) return out;
    const peak = (an) => { an.getFloatTimeDomainData(this.mbuf); let p = 0; for (let i = 0; i < this.mbuf.length; i++) { const v = Math.abs(this.mbuf[i]); if (v > p) p = v; } return p; };
    out.master = [peak(this.anL), peak(this.anR)];
    for (const [id, node] of this.lanes) out.lanes[id] = node.peak();
    return out;
  }
  /** Holdable, polyphonic preview voice. Its release is safe even before AudioContext resumes. */
  startAudition(key, velocity = 96, instrument = 'soft-keys') {
    let released = false, releaseVoice = null;
    const stop = () => { if (released) return; released = true; releaseVoice?.(); };
    this.ensure().then((ready) => {
      if (!ready || released) return;
      const t = this.ctx.currentTime, f = 440 * Math.pow(2, (key - 69) / 12);
      const g = this.ctx.createGain(), oscillators = [], gains = [];
      const amp = Math.pow(clamp(velocity, 1, 127) / 127, 1.5) * 0.16;
      const attack = instrument === 'warm-pad' ? 0.08 : 0.008;
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(amp, t + attack);
      g.gain.setTargetAtTime(amp * (instrument === 'warm-pad' ? 0.8 : 0.35), t + attack, 0.6);
      const partials = instrument === 'round-bass' ? [[1, 1], [2, 0.12]] : instrument === 'warm-pad' ? [[1, 0.7], [1.003, 0.3], [2, 0.15]] : [[1, 1], [2, 0.28], [3, 0.1]];
      for (const [mul, a] of partials) {
        const o = this.ctx.createOscillator(), og = this.ctx.createGain();
        og.gain.value = a; o.frequency.value = f * mul; o.connect(og); og.connect(g);
        oscillators.push(o); gains.push(og); o.start(t);
      }
      g.connect(this.master);
      releaseVoice = () => {
        const now = this.ctx.currentTime;
        g.gain.cancelAndHoldAtTime(now); g.gain.setTargetAtTime(0.0001, now, 0.035);
        oscillators.forEach(o => { o.stop(now + 0.22); });
        oscillators[0].onended = () => { oscillators.forEach(o => o.disconnect()); gains.forEach(n => n.disconnect()); g.disconnect(); };
      };
    }).catch(() => stop());
    return stop;
  }
  audition(key, velocity = 96, dur = 0.35, instrument = 'soft-keys') {
    const stop = this.startAudition(key, velocity, instrument);
    setTimeout(stop, dur * 1000);
    return stop;
  }
}
export const engine = new Engine();
