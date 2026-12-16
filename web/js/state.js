// Application state, tiny event bus and music-time helpers shared by every module.
import { t } from './i18n.js';
export const S = {
  connected: false, version: '',
  open: false, path: null, project: null, revision: 0,
  canUndo: false, canRedo: false, undoLabel: null, redoLabel: null, savedAt: null,
  status: t('正在连接…'), busy: null, preparing: false, progress: null,
  plan: null, freeze: { lanes: {}, masterFx: false, busy: false, unavailable: false, native: false },
  player: { enabled: true, available: false, active: false, playing: false, position: 0, peak: [0, 0], lanes: {}, cpu: 0, updated: 0 },
  library: [], scanning: false, scanStatus: '', scanErrors: [], vstHost: false, vstEditor: false, vstLive: false, vstChain: false, live: { lanes: {} },
  instruments: [], recent: [], projectsDir: '',
  playing: false, position: 0, metronome: false, audioBlocked: false,
  sel: { lane: null, region: null, regions: new Set(), notes: new Set() },
  ui: { library: true, deck: true, deckTab: 'track', deckTarget: 'lane', snap: 0.25, zoom: 1, scrollX: 0, prZoom: 1, libraryTab: 'sounds', libNodeSounds: 'builtin', libNodeEffects: '', theme: 'auto', hints: true, videoRatio: 'auto', videoFit: 'contain' },
  meters: { master: [0, 0], lanes: {} },
  clipboard: null,
  overrides: new Map(),
  settings: null, midi: null,
};
const listeners = new Map();
export const bus = {
  on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); return () => listeners.get(ev).delete(fn); },
  emit(ev, data) { for (const fn of listeners.get(ev) || []) { try { fn(data); } catch (e) { console.error(ev, e); } } },
};
export const project = () => S.project;
export const lanes = () => S.project?.lanes || [];
export const regions = () => S.project?.regions || [];
export const lane = (id) => lanes().find((l) => l.id === id) || null;
export const region = (id) => regions().find((r) => r.id === id) || null;
export const bpm = () => S.project?.bpm || 120;
export const beat = () => 60 / bpm();
export const bars = () => S.project?.bars || 16;
export const duration = () => bars() * 4 * beat();
export const selectedLane = () => lane(S.sel.lane);
export const selectedRegion = () => region(S.sel.region);
export const laneKind = (type) => (type === 'midi' ? t('乐器') : type === 'video' ? t('视频') : t('音频'));
export const VIDEO_FILE = /\.(mp4|m4v|mov|webm|mkv|avi|mpg|mpeg|ts|mts|m2ts)$/i;
/** Import kind from a file name: MIDI, video, otherwise audio. */
export const fileKind = (name) => (/\.midi?$/i.test(name) ? 'midi' : VIDEO_FILE.test(name) ? 'video' : 'audio');
/** Video clips in lane order (topmost lane first), then by start time. */
export function videoRegions() { const order = new Map(lanes().map((l, i) => [l.id, i])); return regions().filter((r) => r.type === 'video').sort((a, b) => (order.get(a.lane) - order.get(b.lane)) || (a.at - b.at)); }
export const laneInstrument = (l) => (l?.plugins || []).find((p) => p.instrument && !p.bypass) || null;
export const builtinInstrument = (l) => l?.instrument || regions().find((r) => r.lane === l?.id)?.instrument || 'soft-keys';
export function instrumentName(id) { return S.instruments.find((i) => i.id === id)?.name || id; }
export function fmtTime(sec) {
  const ticks = Math.round(Math.max(0, sec || 0) * 100);
  const minutes = Math.floor(ticks / 6000);
  return `${String(minutes).padStart(2, '0')}:${(ticks % 6000 / 100).toFixed(2).padStart(5, '0')}`;
}
export function fmtBBT(sec) { const b = Math.max(0, (sec || 0) / beat()); return `${String(Math.floor(b / 4) + 1).padStart(3, '0')}.${Math.floor(b % 4) + 1}.${String(Math.floor((b - Math.floor(b)) * 100)).padStart(2, '0')}`; }
export function fmtBars(sec) { const b = (sec || 0) / beat(); const bar = Math.floor(b / 4), rest = b - bar * 4; return rest < 0.001 ? t('{bars} 小节', { bars: bar }) : bar ? t('{bars} 小节 {beats} 拍', { bars: bar, beats: rest.toFixed(rest % 1 ? 2 : 0) }) : t('{beats} 拍', { beats: rest.toFixed(rest % 1 ? 2 : 0) }); }
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export function noteName(key) { key = Math.max(0, Math.min(127, Math.round(key))); return NAMES[key % 12] + (Math.floor(key / 12) - 1); }
export const isBlack = (key) => [1, 3, 6, 8, 10].includes(((key % 12) + 12) % 12);
export function snapSec(sec, quant = S.ui.snap) { if (!quant) return sec; const q = beat() * quant; return Math.round(sec / q) * q; }
export function snapFloor(sec, quant = S.ui.snap) { if (!quant) return sec; const q = beat() * quant; return Math.floor(sec / q + 1e-9) * q; }
export const SNAPS = [{ v: 4, l: t('小节') }, { v: 1, l: t('1 拍') }, { v: 0.5, l: '1/8' }, { v: 0.25, l: '1/16' }, { v: 0.125, l: '1/32' }, { v: 0, l: t('关闭') }];
export function snapLabel(v = S.ui.snap) { return t(SNAPS.find((s) => s.v === v)?.l || t('关闭')); }
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const dbToGain = (db) => Math.pow(10, db / 20);
export const gainToDb = (g) => (g > 0.00001 ? 20 * Math.log10(g) : -100);
export function fmtDb(v) { return (v > 0 ? '+' : '') + v.toFixed(1) + ' dB'; }
export function fmtPan(v) { if (Math.abs(v) < 0.005) return t('居中'); return `${v < 0 ? t('左') : t('右')} ${Math.round(Math.abs(v) * 100)}`; }
export function laneRegions(id) { return regions().filter((r) => r.lane === id).sort((a, b) => a.at - b.at); }
/** Overlapping clips stack into sub-rows, like the native app. */
export function laneSlots(id) {
  const ends = [];
  return laneRegions(id).map((r) => {
    let slot = ends.findIndex((e) => e <= r.at + 0.0001);
    if (slot < 0) { slot = ends.length; ends.push(r.at + r.dur); } else ends[slot] = r.at + r.dur;
    return { region: r, slot };
  });
}
export function save(key, value) { try { localStorage.setItem('sf.' + key, JSON.stringify(value)); } catch {} }
export function load(key, fallback) { try { const v = localStorage.getItem('sf.' + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } }
