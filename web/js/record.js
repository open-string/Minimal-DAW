// Microphone capture through an AudioWorklet, exact float32 WAV encoding, and the polyphonic live
// synth used by musical typing / MIDI input (same voices as the engine's built-in instruments).
import { clamp } from './state.js';
import { t } from './i18n.js';

const CAPTURE_WORKLET = `class C extends AudioWorkletProcessor{constructor(){super();this.buf=[];this.n=0;this.t0=-1;this.ch=0}process(inputs){const inp=inputs[0];if(!inp||!inp.length||!inp[0].length)return true;if(this.t0<0)this.t0=currentTime;this.ch=Math.min(2,inp.length);const copy=[];for(let c=0;c<this.ch;c++)copy.push(inp[c].slice());this.buf.push(copy);this.n+=inp[0].length;if(this.n>=2048){const chs=[];for(let c=0;c<this.ch;c++){const out=new Float32Array(this.n);let o=0;for(const b of this.buf){out.set(b[c]||b[0],o);o+=b[0].length}chs.push(out)}this.port.postMessage({t:this.t0,ch:chs},chs.map(x=>x.buffer));this.buf=[];this.n=0;this.t0=-1}return true}}registerProcessor('sf-capture',C)`;

export class Recorder {
  constructor(engine) {
    this.engine = engine; this.active = false; this.chunks = []; this.frames = 0; this.channels = 1; this.firstCtx = null;
    this.peaks = []; this.peakMax = 0; this.peakCount = 0; this.level = 0; this.stream = null; this.source = null; this.node = null; this.monitor = null;
  }
  static async devices() {
    if (!navigator.mediaDevices?.enumerateDevices) return { inputs: [], outputs: [], supported: false };
    const all = await navigator.mediaDevices.enumerateDevices();
    return { supported: true, inputs: all.filter((d) => d.kind === 'audioinput'), outputs: all.filter((d) => d.kind === 'audiooutput'), labelled: all.some((d) => d.label) };
  }
  async start({ deviceId, channels = 1, monitor = false } = {}) {
    const ctx = this.engine.ctx;
    if (!ctx.audioWorklet) throw new Error(t('此浏览器不支持录音（需要 AudioWorklet）'));
    if (!this.engine.workletReady) {
      const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
      try { await ctx.audioWorklet.addModule(url); this.engine.workletReady = true; }
      finally { URL.revokeObjectURL(url); }
    }
    const audio = { channelCount: channels, echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (deviceId && deviceId !== 'default') audio.deviceId = { exact: deviceId };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
    try { return this.connect(ctx, channels, monitor); }
    catch (error) { this.stop(); throw error; }
  }
  connect(ctx, channels, monitor) {
    const track = this.stream.getAudioTracks()[0];
    const settings = track?.getSettings?.() || {};
    this.channels = clamp(Math.min(channels, settings.channelCount || channels), 1, 2);
    this.source = ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ctx, 'sf-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: this.channels, channelCountMode: 'explicit' });
    this.chunks = []; this.frames = 0; this.firstCtx = null; this.peaks = []; this.peakMax = 0; this.peakCount = 0; this.level = 0;
    this.node.port.onmessage = (e) => {
      if (!this.active) return;
      const { t, ch } = e.data;
      if (this.firstCtx === null) this.firstCtx = t;
      this.chunks.push(ch); this.frames += ch[0].length;
      let p = 0;
      for (const c of ch) for (let i = 0; i < c.length; i += 4) { const v = Math.abs(c[i]); if (v > p) p = v; }
      this.level = p;
      const mono = ch[0];
      for (let i = 0; i < mono.length; i++) { const v = Math.abs(mono[i]); if (v > this.peakMax) this.peakMax = v; if (++this.peakCount >= 2400) { this.peaks.push(this.peakMax); this.peakMax = 0; this.peakCount = 0; } }
    };
    this.source.connect(this.node);
    // A worklet only runs when it reaches the destination: park it behind a muted gain.
    this.sink = ctx.createGain(); this.sink.gain.value = 0; this.node.connect(this.sink); this.sink.connect(ctx.destination);
    this.monitor = ctx.createGain(); this.monitor.gain.value = monitor ? 1 : 0;
    this.source.connect(this.monitor); this.monitor.connect(this.engine.master);
    this.active = true;
    this.deviceLabel = track?.label || '';
    return this;
  }
  setMonitor(on) { if (this.monitor) this.monitor.gain.setTargetAtTime(on ? 1 : 0, this.engine.ctx.currentTime, 0.01); }
  duration() { return this.frames / (this.engine.ctx?.sampleRate || 48000); }
  stop() {
    this.active = false;
    if (this.node) this.node.port.onmessage = null;
    try { this.source?.disconnect(); this.node?.disconnect(); this.sink?.disconnect(); this.monitor?.disconnect(); } catch {}
    for (const t of this.stream?.getTracks() || []) t.stop();
    const result = { sampleRate: this.engine.ctx.sampleRate, channels: this.channels, frames: this.frames, chunks: this.chunks, firstCtx: this.firstCtx, peaks: this.peaks, device: this.deviceLabel };
    this.chunks = []; this.stream = null; this.source = null; this.node = null; this.monitor = null;
    return result;
  }
}

/** Float32 WAV (WAVE_FORMAT_IEEE_FLOAT) from captured chunks; `trimFrames` drops leading frames. */
export function encodeWav({ sampleRate, channels, chunks, frames, trimFrames = 0 }) {
  const total = Math.max(0, frames - trimFrames);
  const data = new DataView(new ArrayBuffer(44 + total * channels * 4));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); data.setUint32(4, 36 + total * channels * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 3, true); data.setUint16(22, channels, true); data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * channels * 4, true); data.setUint16(32, channels * 4, true); data.setUint16(34, 32, true);
  str(36, 'data'); data.setUint32(40, total * channels * 4, true);
  let frame = 0, out = 44;
  for (const ch of chunks) {
    const n = ch[0].length;
    for (let i = 0; i < n; i++, frame++) {
      if (frame < trimFrames) continue;
      for (let c = 0; c < channels; c++) { data.setFloat32(out, (ch[c] || ch[0])[i], true); out += 4; }
    }
  }
  return new Blob([data.buffer], { type: 'audio/wav' });
}

const VOICES = {
  'soft-keys': { attack: 0.008, decay: 1.8, partials: [[1, 1], [2, 0.28], [3, 0.1]] },
  'warm-pad': { attack: 0.12, decay: 0.22, partials: [[1, 0.7], [1.003, 0.3], [2, 0.15]] },
  'round-bass': { attack: 0.008, decay: 0.9, partials: [[1, 1], [2, 0.12]] },
};
let tanhCurve;
function curve() { if (!tanhCurve) { tanhCurve = new Float32Array(2048); for (let i = 0; i < 2048; i++) tanhCurve[i] = Math.tanh((i / 1023.5 - 1) * 2) / Math.tanh(2) * 0.99; } return tanhCurve; }

/** Polyphonic monitoring synth for musical typing and MIDI devices; routes into the target track. */
export class LiveSynth {
  constructor(engine) { this.engine = engine; this.voices = new Map(); this.outputs = new Map(); this.sustain = false; this.held = new Set(); this.listeners = new Set(); }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  notify() { for (const fn of this.listeners) fn(this.activeKeys()); }
  activeKeys() { return [...this.voices.keys()]; }
  output(laneId) {
    const engine = this.engine, ctx = engine.ctx;
    const laneNode = laneId ? engine.lanes.get(laneId) : null;
    const cached = this.outputs.get(laneId || '');
    if (cached && cached.lane === laneNode) return cached.shaper;
    try { cached?.shaper.disconnect(); } catch {}
    const shaper = ctx.createWaveShaper(); shaper.curve = curve(); shaper.oversample = 'none';
    shaper.connect(laneNode ? laneNode.input : engine.master);
    this.outputs.set(laneId || '', { shaper, lane: laneNode });
    return shaper;
  }
  noteOn(key, velocity = 96, { lane, instrument = 'soft-keys' } = {}) {
    const ctx = this.engine.ctx; if (!ctx) return;
    key = clamp(Math.round(key), 0, 127);
    if (this.voices.has(key)) this.noteOff(key, true);
    const cfg = VOICES[instrument] || VOICES['soft-keys'];
    const t = ctx.currentTime, f = 440 * Math.pow(2, (key - 69) / 12);
    const amp = Math.pow(clamp(velocity, 1, 127) / 127, 1.5) * 0.18;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t); env.gain.linearRampToValueAtTime(amp, t + cfg.attack); env.gain.setTargetAtTime(0.0001, t + cfg.attack, 1 / cfg.decay);
    const pan = (key - 60) / 80;
    const l = ctx.createGain(), r = ctx.createGain(), merger = ctx.createChannelMerger(2);
    l.gain.value = clamp(1 - pan, 0.6, 1.4); r.gain.value = clamp(1 + pan, 0.6, 1.4);
    env.connect(l); env.connect(r); l.connect(merger, 0, 0); r.connect(merger, 0, 1); merger.connect(this.output(lane));
    const oscs = cfg.partials.map(([mul, a]) => { const o = ctx.createOscillator(); const g = ctx.createGain(); g.gain.value = a; o.frequency.value = f * mul; o.connect(g); g.connect(env); o.start(t); return o; });
    this.voices.set(key, { env, oscs, merger, velocity });
    this.held.delete(key);
    this.notify();
  }
  noteOff(key, force = false) {
    key = clamp(Math.round(key), 0, 127);
    if (this.sustain && !force) { if (this.voices.has(key)) this.held.add(key); return; }
    const v = this.voices.get(key); if (!v) return;
    const ctx = this.engine.ctx, t = ctx.currentTime;
    v.env.gain.cancelScheduledValues(t); v.env.gain.setValueAtTime(Math.max(0.0001, v.env.gain.value), t); v.env.gain.linearRampToValueAtTime(0.0001, t + 0.2);
    for (const o of v.oscs) { try { o.stop(t + 0.25); } catch {} }
    setTimeout(() => { try { v.merger.disconnect(); } catch {} }, 400);
    this.voices.delete(key); this.held.delete(key);
    this.notify();
  }
  setSustain(on) { this.sustain = !!on; if (!on) for (const k of [...this.held]) this.noteOff(k, true); }
  allOff() { for (const k of [...this.voices.keys()]) this.noteOff(k, true); this.held.clear(); }
}
