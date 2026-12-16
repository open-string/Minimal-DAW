// HTTP + Server-Sent Events client. All edits go through the server, which validates and saves.
import { S, bus } from './state.js';
import { t } from './i18n.js';

const pendingWrites = new Set();
export function api(method, route, body, options = {}) {
  const request = sendRequest(method, route, body, options);
  if (method !== 'GET') {
    pendingWrites.add(request);
    request.then(() => pendingWrites.delete(request), () => pendingWrites.delete(request));
  }
  return request;
}
function projectHeaders(project) {
  return project ? { 'X-SoundFrames-Project': encodeURIComponent(project), 'X-SoundFrames-Project-Encoding': 'uri' } : {};
}
async function sendRequest(method, route, body, { raw = false, revision, project = S.path } = {}) {
  const headers = { 'Content-Type': 'application/json', 'X-SoundFrames': '1' };
  if (method !== 'GET' && !/^\/api\/(?:browser\/|transport\/state$|(?:open|new|demo)$)/.test(route)) Object.assign(headers, projectHeaders(project));
  if (revision !== undefined) headers['If-Match'] = String(revision);
  const res = await fetch(route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (raw) return res;
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { error: text || `HTTP ${res.status}` }; }
  if (!res.ok) { const e = new Error(data.code === 'REVISION_CONFLICT' ? t('项目已更改。请检查最新内容后重试。') : data.error || `HTTP ${res.status}`); e.detail = data.detail; e.status = res.status; throw e; }
  return data;
}
export async function upload(file, { kind, lane, at, project = S.path, score = false } = {}) {
  const q = new URLSearchParams({ name: file.name, at: String(at ?? 0) });
  if (kind) q.set('kind', kind);
  if (lane) q.set('lane', lane);
  const res = await fetch(`/api/${score ? 'score' : 'upload'}?${q}`, { method: 'POST', headers: { ...projectHeaders(project), 'X-SoundFrames': '1', 'Content-Type': 'application/octet-stream' }, body: file });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let source, retry = 0;
export function connect() {
  source = new EventSource('/api/events');
  const on = (ev, fn) => source.addEventListener(ev, (e) => fn(JSON.parse(e.data)));
  source.onopen = () => { retry = 0; };
  source.onerror = () => { S.connected = false; bus.emit('connection', false); source.close(); setTimeout(connect, Math.min(8000, 500 * 2 ** retry++)); };
  on('hello', (d) => { S.clientId = d.clientId; applySnapshot(d); S.connected = true; bus.emit('connection', true); bus.emit('hello', d); });
  on('browser-command', (d) => bus.emit('browser-command', d));
  on('browser-controller', (d) => { S.controllerId = d.clientId; });
  on('state', (d) => { applyState(d); });
  on('plan', (d) => { S.plan = d; bus.emit('plan', d); });
  on('plan-error', (d) => { bus.emit('plan-error', d); });
  on('freeze', (d) => { S.freeze = { lanes: d.lanes || {}, masterFx: !!d.masterFx, busy: !!d.busy, unavailable: !!d.unavailable, signature: d.signature, native: !!d.native }; bus.emit('freeze', S.freeze); });
  on('player', (d) => { S.player = { ...S.player, ...d, updated: performance.now() }; bus.emit('player', d); });
  on('progress', (d) => { S.progress = d.fraction >= 1 ? null : d; bus.emit('progress', d); });
  on('status', (d) => { S.status = d.text; S.busy = d.busy; S.preparing = d.preparing; bus.emit('status', d); });
  on('toast', (d) => bus.emit('toast', d));
  on('transport', (d) => bus.emit('transport-command', d));
  on('transport-state', () => {});
  on('ui', (d) => bus.emit('ui-command', d));
  on('library', (d) => { S.library = d.library || S.library; S.scanning = !!d.scanning; S.scanStatus = d.status || ''; S.scanErrors = d.errors || []; bus.emit('library', d); });
  on('exported', (d) => bus.emit('exported', d));
  on('live', (d) => { S.live = d; bus.emit('live', d); });
  on('closed', d => applyState({ closed: true, revision: d.revision }));
}
function applySnapshot(d) {
  S.version = d.version; S.instruments = d.instruments || S.instruments; S.recent = d.recent || []; S.projectsDir = d.projectsDir || '';
  S.library = d.library || []; S.scanning = !!d.scanning; S.scanStatus = d.scanStatus || ''; S.scanErrors = d.scanErrors || []; S.vstHost = !!(d.vst && d.vst.host); S.vstEditor = !!(d.vst && d.vst.editor); S.vstLive = !!(d.vst && d.vst.live); S.vstChain = !!(d.vst && d.vst.chain); S.live = d.live || { lanes: {} };
  S.plan = d.plan || null;
  S.freeze = { lanes: d.freeze?.lanes || {}, masterFx: !!d.freeze?.masterFx, busy: !!d.freeze?.busy, unavailable: !!d.freeze?.unavailable, signature: d.freeze?.signature, native: !!d.freeze?.native };
  if (d.player) S.player = { ...S.player, ...d.player, updated: performance.now() };
  S.status = d.status || ''; S.busy = d.busy; S.preparing = !!d.preparing;
  applyState({ project: d.project, path: d.path, revision: d.revision, canUndo: d.canUndo, canRedo: d.canRedo, undoLabel: d.undoLabel, redoLabel: d.redoLabel, savedAt: d.savedAt, label: 'hello' });
  if (S.plan) bus.emit('plan', S.plan);
  bus.emit('freeze', S.freeze);
}
function applyState(d) {
  const wasOpen = S.open, prevPath = S.path;
  S.open = !!d.project; S.path = d.path || null; S.revision = d.revision || 0;
  if (!S.open || prevPath !== S.path) {
    // Track and clip IDs are only unique within one project.
    S.overrides.clear(); throttles.clear();
    S.sel = { lane: null, region: null, regions: new Set(), notes: new Set() };
    S.ui.scrollX = 0; S.ui.deckTarget = 'lane'; S.savedAt = null;
    if (d.label !== 'hello') S.plan = null;
  }
  S.canUndo = !!d.canUndo; S.canRedo = !!d.canRedo; S.undoLabel = d.undoLabel; S.redoLabel = d.redoLabel; S.savedAt = d.savedAt || S.savedAt;
  if (d.status) S.status = d.status;
  S.project = d.project ? overlay(d.project) : null;
  if (S.project) {
    if (!S.sel.lane || !S.project.lanes.some((l) => l.id === S.sel.lane)) S.sel.lane = S.project.lanes[0]?.id || null;
    if (S.sel.region && !S.project.regions.some((r) => r.id === S.sel.region)) { S.sel.region = null; S.sel.notes.clear(); }
    for (const id of [...S.sel.regions]) if (!S.project.regions.some((r) => r.id === id)) S.sel.regions.delete(id);
  }
  bus.emit('state', { ...d, opened: S.open && (!wasOpen || prevPath !== S.path) });
}
// Keep local faders responsive while older snapshots arrive. A response can land
// before or after the matching SSE event. Once both have arrived the server wins,
// including an immediate undo or a subsequent edit from another client.
function overlay(p) {
  for (const [key, entry] of S.overrides) {
    const target = entry.getTarget(p);
    if (!target || S.revision >= entry.revision) { S.overrides.delete(key); continue; }
    entry.saved = target[entry.field];
    target[entry.field] = entry.value;
  }
  return p;
}

const throttles = new Map();
function mixEdit(kind, id, fields, label, live = false) {
  const project = S.path;
  const getTarget = p => id ? p?.[kind + 's'].find(item => item.id === id) : p?.[kind];
  const target = getTarget(S.project);
  const mix = { [kind]: id || true };
  const entries = [];
  if (target) {
    for (const [field, value] of Object.entries(fields)) {
      const key = JSON.stringify([kind, id, field]);
      const previous = S.overrides.get(key);
      const entry = { key, field, value, getTarget, saved: previous ? previous.saved : target[field], revision: Infinity };
      entries.push(entry); S.overrides.set(key, entry); target[field] = value;
    }
    bus.emit('mix', mix);
  }
  const settle = revision => {
    let changed = false;
    for (const entry of entries) {
      if (S.overrides.get(entry.key) !== entry) continue;
      entry.revision = revision;
      if (S.revision < revision) continue;
      S.overrides.delete(entry.key);
      const current = getTarget(S.project);
      if (current && current[entry.field] !== entry.saved) { current[entry.field] = entry.saved; changed = true; }
    }
    if (changed) bus.emit('mix', mix);
  };
  const send = async () => {
    try {
      const route = '/api/' + kind + (id ? '/' + encodeURIComponent(id) : '');
      const result = await api(id ? 'PATCH' : 'POST', route, { ...fields, label }, { project });
      settle(result.revision);
      return result;
    } catch (error) { settle(0); toastError(error); }
  };
  // A release supersedes the trailing preview for that field, never another
  // control on the same track. Old timers must not replay edits after undo.
  const key = JSON.stringify([kind, id, Object.keys(fields).sort()]);
  if (!live) { throttles.delete(key); return send(); }
  const existing = throttles.get(key);
  if (existing) { existing.next = send; return; }
  const slot = {};
  throttles.set(key, slot);
  const run = fn => fn().catch(() => {}).finally(() => setTimeout(() => {
    if (throttles.get(key) !== slot) return;
    const next = slot.next; slot.next = null;
    if (next) run(next); else throttles.delete(key);
  }, 120));
  run(send);
}
export const act = {
  async save() {
    const project = S.path;
    // Finish slider updates already queued in this browser before saving the server state.
    while (pendingWrites.size || throttles.size) {
      await Promise.all([...pendingWrites]);
      if (throttles.size) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return api('POST', '/api/save', undefined, { project });
  },
  async open(path) { return api('POST', '/api/open', { path }); },
  async create(opts) { return api('POST', '/api/new', opts); },
  async demo(fresh = false) { return api('POST', '/api/demo', { fresh }); },
  async close() { return api('POST', '/api/close'); },
  async undo() { return api('POST', '/api/undo'); },
  async redo() { return api('POST', '/api/redo'); },
  setLane(id, fields, label, { live = false } = {}) { return mixEdit('lane', id, fields, label, live); },
  setMaster(fields, label, { live = false } = {}) { return mixEdit('master', null, fields, label, live); },
  setLoop(fields, label) { return mixEdit('loop', null, fields, label); },
  setRegion(id, fields, label, { live = false, revision } = {}) {
    if (live) return mixEdit('region', id, fields, label, true);
    return api('PATCH', `/api/region/${encodeURIComponent(id)}`, { ...fields, label }, { revision }).catch(toastError);
  },
  setNotes(id, notes, label, options) { return api('PUT', `/api/region/${encodeURIComponent(id)}/notes`, { notes, label }, options).catch(toastError); },
  newMidi(opts, options) { return api('POST', '/api/region/midi', opts, options).catch(toastError); },
  duplicate(id, at) { return api('POST', `/api/region/${id}/duplicate`, { at }).catch(toastError); },
  split(id, at) { return api('POST', `/api/region/${id}/split`, { at }).catch(toastError); },
  removeRegions(ids) { return api('DELETE', `/api/region/${ids.join(',')}`).catch(toastError); },
  addLane(type, name) { return api('POST', '/api/lane', { type, name }).catch(toastError); },
  removeLane(id, force) { return api('DELETE', `/api/lane/${id}${force ? '?force=1' : ''}`).catch(toastError); },
  moveLane(id, before) { return api('POST', `/api/lane/${id}/move`, { before: before || null }).catch(toastError); },
  instrument(lane, instrument, preset) { return api('POST', `/api/lane/${lane}/instrument`, { instrument, preset }).catch(toastError); },
  tempo(bpm) { return api('POST', '/api/tempo', { bpm }).catch(toastError); },
  bars(bars) { return api('POST', '/api/bars', { bars }).catch(toastError); },
  rename(name) { return api('POST', '/api/name', { name }).catch(toastError); },
  importPaths(paths, opts) { return api('POST', '/api/import', { paths, ...opts }).catch(toastError); },
  upload(file, opts) { return upload(file, opts).catch(toastError); },
  choose(opts) { return api('POST', '/api/choose', opts); },
  reveal(path) { return api('POST', '/api/reveal', { path }).catch(toastError); },
  export(opts) { return api('POST', '/api/export', opts); },
  vstScan(paths) { return api('POST', '/api/vst/scan', { paths }).catch(toastError); },
  vstAdd(target, plugins, before, preset) { return api('POST', `/api/vst/chain/${target}`, { plugins, before, preset }).catch(toastError); },
  vstSounds() { return api('GET', '/api/vst/sounds'); },
  vstPlugin(id, action, extra) { return api('PATCH', `/api/vst/plugin/${id}`, { action, ...extra }).catch(toastError); },
  vstEditor(id) { return api('POST', `/api/vst/editor/${id}`).catch(toastError); },
  liveNote(lane, key, on, velocity, instrument) { return api('POST', '/api/live/note', { lane, key, on, velocity, instrument }); },
  vstPresets(id) { return api('GET', `/api/vst/presets/${id}`); },
  livePanic(lane) { return api('POST', '/api/live/panic', { lane }).catch(() => {}); },
  transportState(state) { if (S.controllerId && S.controllerId !== S.clientId) return Promise.resolve(); return api('POST', '/api/transport/state', { ...state, client: S.clientId || 'browser' }).catch(() => {}); },
  transport(action, params = {}) { return api('POST', '/api/transport', { action, ...params }); },
  nativePlayback(enabled) { return api('POST', '/api/player', { enabled }).catch(toastError); },
  prepare() { return api('POST', '/api/prepare').catch(toastError); },
};
export function toastError(e) { bus.emit('toast', { kind: 'error', text: e.message || String(e), detail: e.detail }); throw e; }
