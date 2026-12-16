// Arrangement view: track headers (DOM) beside a canvas ruler/body with a playhead overlay.
import { S, bus, lanes, regions, lane, region, duration, beat, bars, laneSlots, snapSec, clamp, fmtTime, fmtBBT, laneKind, laneInstrument, builtinInstrument, instrumentName, save, load , fileKind } from './state.js';
import { act, api } from './api.js';
import { engine } from './audio.js';
import { h, btn, menu, knob, slider, meterBar, promptText, confirm, toast } from './ui.js';
import { icon } from './icons.js';
import { importDialog } from './dialogs.js';
import { t } from './i18n.js';

export const HEAD_W = 252, RULER_H = 36, LANE_PAD = 6, SLOT_H = 54, MIN_LANE_H = 70;
const dpr = () => window.devicePixelRatio || 1;
let root, scroll, headers, wrap, ruler, body, overlay, spacer, addRow, corner;
let viewW = 800, viewH = 400, hover = null, drag = null, dropLane = null, dirty = true;
let headerCache = new Map();
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const laneColor = (type) => css(type === 'midi' ? '--midi' : type === 'video' ? '--video' : '--audio');
const pps = () => Math.max(0.5, (viewW / duration()) * S.ui.zoom);
const x = (sec) => sec * pps() - S.ui.scrollX;
const sec = (px) => (px + S.ui.scrollX) / pps();
export function layout() {
  const rows = [];
  let y = 0;
  for (const l of lanes()) {
    const slots = laneSlots(l.id);
    const count = Math.max(1, ...slots.map((s) => s.slot + 1));
    const hgt = Math.max(MIN_LANE_H, LANE_PAD * 2 + count * SLOT_H);
    rows.push({ lane: l, y, h: hgt, slots, slotH: (hgt - LANE_PAD * 2) / count });
    y += hgt;
  }
  return { rows, height: y };
}

export function initTimeline(el) {
  root = el;
  root.innerHTML = '';
  scroll = h('div', { class: 'tl-scroll' });
  headers = h('div', { class: 'tl-headers', style: { width: HEAD_W + 'px' } });
  corner = h('div', { class: 'tl-corner' }, h('span', {}, t('音轨')), h('div', { class: 'grow' }), btn(t('添加音轨'), { icon: 'plus', iconOnly: true, cls: 'btn-ghost btn-sm', tip: t('添加音轨'), onClick: (e) => menu([{ label: t('音频轨 · 放声音文件'), icon: 'wave', onClick: () => addLane('audio') }, { label: t('乐器轨 · 写音符'), icon: 'keys', onClick: () => addLane('midi') }, { label: t('视频轨 · 放视频，画面在编辑区右下角预览'), icon: 'film', onClick: () => addLane('video') }], { anchor: e.currentTarget }) }));
  headers.append(corner);
  wrap = h('div', { class: 'tl-wrap' });
  spacer = h('div', { class: 'tl-spacer' });
  ruler = h('canvas', { class: 'tl-ruler', 'aria-label': t('小节标尺：点击定位，按住 Shift 拖动设置循环范围') });
  body = h('canvas', { class: 'tl-body' });
  overlay = h('canvas', { class: 'tl-overlay' });
  wrap.append(body, overlay, ruler);
  addRow = h('div', { class: 'tl-add' }, btn(t('添加音频轨'), { icon: 'wave', onClick: () => addLane('audio'), cls: 'btn-soft', tip: t('放声音文件的音轨 · A') }), btn(t('添加乐器轨'), { icon: 'keys', onClick: () => addLane('midi'), cls: 'btn-soft', tip: t('写音符的音轨 · I') }), btn(t('添加视频轨'), { icon: 'film', onClick: () => addLane('video'), cls: 'btn-soft', tip: t('放视频文件的音轨：画面在编辑区右下角预览，声音进混音') }));
  scroll.append(headers, wrap);
  root.append(scroll, addRow);
  const zoomBar = h('div', { class: 'tl-zoom' }, btn(t('缩小'), { icon: 'zoomOut', iconOnly: true, tip: t('缩小 · -'), onClick: () => zoomBy(1 / 1.5) }), btn(t('放大'), { icon: 'zoomIn', iconOnly: true, tip: t('放大 · +'), onClick: () => zoomBy(1.5) }), btn(t('适合窗口'), { icon: 'fit', iconOnly: true, tip: t('显示整个项目 · F'), onClick: () => setZoom(1) }));
  root.append(zoomBar);
  new ResizeObserver(resize).observe(scroll);
  scroll.addEventListener('scroll', () => { markDirty(); });
  wrap.addEventListener('wheel', onWheel, { passive: false });
  overlay.addEventListener('pointerdown', onBodyDown);
  overlay.addEventListener('pointermove', onBodyMove);
  overlay.addEventListener('pointerup', onBodyUp);
  overlay.addEventListener('pointercancel', cancelDrag);
  overlay.addEventListener('pointerleave', () => { if (!drag) { hover = null; setCursor(''); markDirty(); } });
  overlay.addEventListener('dblclick', onBodyDblClick);
  overlay.addEventListener('contextmenu', onBodyContext);
  ruler.addEventListener('pointerdown', onRulerDown);
  ruler.addEventListener('pointermove', onRulerMove);
  ruler.addEventListener('pointerup', onRulerUp);
  ruler.addEventListener('pointercancel', onRulerUp);
  ruler.addEventListener('pointerleave', () => { rulerHover = null; markDirty(); });
  ruler.addEventListener('contextmenu', onRulerContext);
  for (const target of [overlay, headers]) {
    target.addEventListener('dragover', onDragOver);
    target.addEventListener('dragleave', () => { dropLane = null; markDirty(); });
    target.addEventListener('drop', onDrop);
  }
  bus.on('state', d => {
    if (d.opened || !S.open) { cancelDrag(); rulerDrag = null; scroll.scrollTop = 0; }
    if (drag?.ids?.some(id => !region(id))) cancelDrag();
    renderHeaders(); markDirty();
  });
  bus.on('mix', () => { renderHeaders(false); markDirty(); });
  bus.on('plan', markDirty);
  bus.on('ui', markDirty);
  bus.on('theme', markDirty);
  bus.on('playhead', onPlayhead);
  bus.on('record', () => { renderHeaders(false); markDirty(); });
  bus.on('meters', (m) => { for (const [id, v] of Object.entries(m.lanes)) headerCache.get(id)?.meter.set(v); });
  bus.on('layout', () => setTimeout(resize, 0));
  renderHeaders();
  requestAnimationFrame(paint);
}
function resize() {
  wrap.style.height = scroll.clientHeight + 'px'; headers.style.minHeight = scroll.clientHeight + 'px';
  viewW = Math.max(200, wrap.clientWidth); viewH = Math.max(100, wrap.clientHeight);
  for (const c of [body, overlay]) { c.width = viewW * dpr(); c.height = viewH * dpr(); c.style.width = viewW + 'px'; c.style.height = viewH + 'px'; }
  ruler.width = viewW * dpr(); ruler.height = RULER_H * dpr(); ruler.style.width = viewW + 'px'; ruler.style.height = RULER_H + 'px';
  S.ui.scrollX = clamp(S.ui.scrollX, 0, Math.max(0, pps() * duration() - viewW));
  markDirty();
}
export function markDirty() { dirty = true; }
function setCursor(c) { overlay.style.cursor = c; }
export function setZoom(z, anchorPx) {
  const before = pps();
  const anchor = anchorPx ?? viewW / 2;
  const t = (anchor + S.ui.scrollX) / before;
  S.ui.zoom = clamp(z, 1, 80);
  const after = pps();
  S.ui.scrollX = clamp(t * after - anchor, 0, Math.max(0, after * duration() - viewW));
  save('zoom', S.ui.zoom);
  markDirty();
}
export function zoomBy(f, anchorPx) { setZoom(S.ui.zoom * f, anchorPx); }
export function scrollTo(secStart) { S.ui.scrollX = clamp(secStart * pps(), 0, Math.max(0, pps() * duration() - viewW)); markDirty(); }
function onWheel(e) {
  if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX - wrap.getBoundingClientRect().left); return; }
  const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
  if (horizontal) { e.preventDefault(); S.ui.scrollX = clamp(S.ui.scrollX + (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX), 0, Math.max(0, pps() * duration() - viewW)); markDirty(); }
}
function onPlayhead(pos) {
  if (engine.recording) markDirty();
  if (S.playing && S.settings?.autoScroll !== false) {
    const px = x(pos);
    if (px > viewW - 24 || px < 0) { S.ui.scrollX = clamp(pos * pps() - 40, 0, Math.max(0, pps() * duration() - viewW)); markDirty(); }
  }
  paintOverlay();
}

// ---------- headers ----------
export function renderHeaders(full = true) {
  if (!S.project) { for (const c of headerCache.values()) c.el.remove(); headerCache.clear(); addRow.hidden = true; return; }
  addRow.hidden = false;
  const { rows, height } = layout();
  const seen = new Set();
  for (const row of rows) {
    seen.add(row.lane.id);
    let c = headerCache.get(row.lane.id);
    if (!c) { c = buildHeader(row.lane); headerCache.set(row.lane.id, c); }
    c.update(row);
  }
  for (const [id, c] of headerCache) if (!seen.has(id)) { c.el.remove(); headerCache.delete(id); }
  // The corner is child 0. Moving a focused header out of the DOM interrupts drags and renames.
  rows.forEach((row, i) => { const el = headerCache.get(row.lane.id).el; if (headers.children[i + 1] !== el) headers.insertBefore(el, headers.children[i + 1] || null); });
}
function buildHeader(l0) {
  const id = l0.id;
  const color = h('div', { class: 'lane-color' });
  const name = h('span', { class: 'lane-name', title: t('双击重命名') });
  const sub = h('button', { class: 'lane-sub', type: 'button' });
  const more = btn(t('更多'), { icon: 'more', iconOnly: true, cls: 'btn-ghost lane-more', onClick: (e) => { e.stopPropagation(); laneMenu(id, e.currentTarget); } });
  const mute = h('button', { class: 'lane-btn lane-mute', type: 'button', title: t('静音 · M') }, 'M');
  const solo = h('button', { class: 'lane-btn lane-solo', type: 'button', title: t('独奏（只听这一轨） · S') }, 'S');
  mute.addEventListener('click', (e) => { e.stopPropagation(); const l = lane(id); act.setLane(id, { muted: !l.muted }, l.muted ? t('取消静音') : t('静音')); });
  solo.addEventListener('click', (e) => { e.stopPropagation(); const l = lane(id); act.setLane(id, { solo: !l.solo }, l.solo ? t('取消独奏') : t('独奏')); });
  const gain = slider({ value: l0.gain, min: -60, max: 12, step: 0.1, label: t('音量'), reset: 0, cls: 'lane-gain', onChange: (v) => act.setLane(id, { gain: v }, t('音量'), { live: true }), onCommit: (v) => act.setLane(id, { gain: v }, t('音量')) });
  const pan = knob({ value: l0.pan, min: -1, max: 1, reset: 0, label: t('声像（左右）'), size: 26, format: (v) => (Math.abs(v) < 0.005 ? t('居中') : `${v < 0 ? t('左') : t('右')} ${Math.round(Math.abs(v) * 100)}`), onChange: (v) => act.setLane(id, { pan: v }, t('声像'), { live: true }), onCommit: (v) => act.setLane(id, { pan: v }, t('声像')) });
  const meter = meterBar();
  const el = h('div', { class: 'lane-head', dataset: { lane: id }, tabindex: 0, role: 'button' },
    color,
    h('div', { class: 'lane-main' },
      h('div', { class: 'lane-title' }, h('span', { class: 'lane-ic' }), name, sub),
      h('div', { class: 'lane-ctl' }, mute, solo, gain, pan.el, more),
      meter.el));
  el.addEventListener('click', () => selectLane(id));
  el.addEventListener('keydown', (e) => { if (e.target === el && e.key === 'Enter') { e.preventDefault(); selectLane(id); } });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); selectLane(id); laneMenu(id, null, e.clientX, e.clientY); });
  const grip = el.querySelector('.lane-ic');
  grip.title = t('拖动调整音轨顺序');
  grip.addEventListener('pointerdown', (e) => startLaneDrag(e, id, grip));
  name.addEventListener('dblclick', (e) => { e.stopPropagation(); editName(); });
  sub.addEventListener('click', (e) => { e.stopPropagation(); selectLane(id); instrumentMenu(id, sub); });
  function editName() {
    const l = lane(id); if (!l) return;
    name.contentEditable = 'true'; name.focus(); document.execCommand?.('selectAll');
    const done = (commit) => { name.removeEventListener('keydown', editKey); name.contentEditable = 'false'; const v = name.textContent.trim(); if (commit && v && v !== l.name) act.setLane(id, { name: v }, t('重命名音轨')); else name.textContent = lane(id)?.name || ''; };
    name.addEventListener('blur', () => done(true), { once: true });
    function editKey(e) {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); name.blur(); }
      if (e.key === 'Escape') { name.textContent = lane(id)?.name || ''; name.blur(); }
    }
    name.addEventListener('keydown', editKey);
  }
  return {
    el, meter,
    update(row) {
      const l = row.lane;
      el.style.height = row.h + 'px';
      el.classList.toggle('is-selected', S.sel.lane === l.id);
      el.classList.toggle('is-recording', engine.recording?.lane === l.id);
      el.classList.toggle('is-muted', !!l.muted);
      el.classList.toggle('is-audio', l.type === 'audio'); el.classList.toggle('is-midi', l.type === 'midi'); el.classList.toggle('is-video', l.type === 'video');
      color.style.background = laneColor(l.type);
      el.querySelector('.lane-ic').innerHTML = icon(l.type === 'midi' ? 'keys' : l.type === 'video' ? 'film' : 'wave', 15);
      if (name.contentEditable !== 'true') name.textContent = l.name;
      name.title = t('{name} · 双击重命名', { name: l.name });
      const count = regions().filter((r) => r.lane === l.id).length;
      if (l.type === 'midi') {
        const label = laneInstrument(l)?.name || instrumentName(builtinInstrument(l));
        sub.replaceChildren(h('span', { class: 'lane-sub-k' }, t('乐器')), h('span', { class: 'lane-sub-value' }, label), h('span', { html: icon('down', 12) }));
        sub.title = t('乐器 {name} · 更换这条音轨的乐器', { name: label });
      } else if (l.type === 'video') {
        sub.replaceChildren(h('span', { class: 'lane-sub-k' }, t('视频')), h('span', { class: 'lane-sub-value' }, count ? t('{n} 个片段|count', { n: count }) : t('导入视频')));
        sub.title = t('拖入视频文件或点击导入到这条音轨；画面在编辑区右下角预览，声音进混音');
      } else {
        sub.replaceChildren(h('span', { class: 'lane-sub-k' }, t('音频')), h('span', { class: 'lane-sub-value' }, count ? t('{n} 个片段|count', { n: count }) : t('导入音频')));
        sub.title = t('拖入音频文件或点击导入到这条音轨');
      }
      mute.classList.toggle('is-on', !!l.muted); mute.setAttribute('aria-pressed', String(!!l.muted));
      solo.classList.toggle('is-on', !!l.solo); solo.setAttribute('aria-pressed', String(!!l.solo));
      if (document.activeElement !== gain) gain.value = l.gain;
      gain.title = t('音量 {db} dB · 双击复位', { db: (l.gain >= 0 ? '+' : '') + (+l.gain).toFixed(1) });
      pan.set(l.pan);
    },
  };
}
export function selectLane(id) { S.sel.lane = id; S.sel.region = null; S.sel.regions.clear(); S.sel.notes.clear(); S.ui.deckTarget = 'lane'; bus.emit('selection', {}); renderHeaders(false); markDirty(); }
export function selectRegion(id, { add = false, open = false } = {}) {
  const r = region(id); if (!r) return;
  if (add && S.sel.regions.delete(id)) {
    if (S.sel.region === id) S.sel.region = [...S.sel.regions].at(-1) || null;
  } else {
    if (!add) S.sel.regions.clear();
    S.sel.regions.add(id); S.sel.region = id;
  }
  S.sel.lane = region(S.sel.region)?.lane || r.lane; S.sel.notes.clear(); S.ui.deckTarget = 'lane';
  if (open) { S.ui.deck = true; S.ui.deckTab = r.type === 'midi' ? 'piano' : 'track'; bus.emit('layout', {}); }
  bus.emit('selection', {}); renderHeaders(false); markDirty();
}
function instrumentMenu(id, anchor) {
  const l = lane(id); if (!l) return;
  if (l.type === 'audio' || l.type === 'video') { importDialog(l.type, { lane: id }); return; }
  const vst = laneInstrument(l), current = vst ? null : builtinInstrument(l);
  const items = [{ title: t('内置乐器') }, ...S.instruments.map((i) => ({ label: `${i.name} · ${t(i.hint)}`, checked: current === i.id, onClick: () => act.instrument(id, i.id) }))];
  const vsts = S.library.filter((d) => d.instrument);
  if (vsts.length) { items.push({ title: t('VST3 乐器') }); for (const d of vsts) items.push({ label: d.name, hint: d.vendor, checked: vst && vst.path === d.path && vst.cid === d.cid, onClick: () => act.instrument(id, d) }); }
  else if (S.vstHost) items.push('-', { label: t('扫描本机 VST3 乐器…'), icon: 'plug', onClick: () => act.vstScan() });
  menu(items, { anchor });
}
/** Drag a track header's icon up or down; the drop line shows where it lands, the server reorders (undoable). */
function startLaneDrag(e, id, grip) {
  if (e.button !== 0 || !S.project) return;
  e.preventDefault(); e.stopPropagation();
  const startY = e.clientY;
  let active = false, line = null, dropIndex = -1;
  try { grip.setPointerCapture(e.pointerId); } catch {}
  const place = (clientY) => {
    const { rows } = layout();
    const y = clientY - headers.getBoundingClientRect().top - RULER_H;
    dropIndex = rows.filter((r) => y > r.y + r.h / 2).length;
    const last = rows.at(-1);
    const ly = dropIndex < rows.length ? rows[dropIndex].y : last ? last.y + last.h : 0;
    line.style.top = (RULER_H + ly - 1) + 'px';
  };
  const move = (ev) => {
    if (!active) { if (Math.abs(ev.clientY - startY) < 5) return; active = true; headers.classList.add('is-reordering'); headerCache.get(id)?.el.classList.add('is-lifting'); line = h('div', { class: 'lane-drop-line' }); headers.append(line); }
    place(ev.clientY);
    const b = scroll.getBoundingClientRect();
    if (ev.clientY < b.top + 28) scroll.scrollTop -= 8; else if (ev.clientY > b.bottom - 28) scroll.scrollTop += 8;
  };
  const up = ev => {
    grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
    if (!active) return;
    headers.classList.remove('is-reordering'); headerCache.get(id)?.el.classList.remove('is-lifting'); line?.remove();
    if (ev.type === 'pointercancel') return;
    const order = lanes(); const from = order.findIndex((l) => l.id === id);
    if (from < 0 || dropIndex === from || dropIndex === from + 1) return;
    act.moveLane(id, order[dropIndex]?.id || null);
  };
  grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
}
function laneMenu(id, anchor, cx, cy) {
  const l = lane(id); if (!l) return;
  const count = regions().filter((r) => r.lane === id).length;
  const order = lanes(), index = order.findIndex((x) => x.id === id);
  menu([
    l.type === 'midi' ? { label: t('新建片段（在播放头）'), icon: 'plus', onClick: () => newClipAt(id, snapSec(S.position)) } : { label: l.type === 'video' ? t('导入视频…') : t('导入音频…'), icon: 'import', onClick: () => importDialog(l.type, { lane: id }) },
    { label: t('重命名…'), onClick: async () => { const v = await promptText({ title: t('重命名音轨'), label: t('名称'), value: l.name }); if (v && v.trim()) act.setLane(id, { name: v.trim() }, t('重命名音轨')); } },
    { label: l.muted ? t('取消静音') : t('静音'), icon: 'mute', checked: l.muted, onClick: () => act.setLane(id, { muted: !l.muted }) },
    { label: l.solo ? t('取消独奏') : t('独奏'), icon: 'solo', checked: l.solo, onClick: () => act.setLane(id, { solo: !l.solo }) },
    { label: t('轨道控制 / 效果链'), icon: 'deck', onClick: () => { selectLane(id); S.ui.deck = true; S.ui.deckTab = 'track'; bus.emit('layout', {}); } },
    '-',
    { label: t('上移'), icon: 'up', disabled: index <= 0, onClick: () => act.moveLane(id, order[index - 1]?.id || null) },
    { label: t('下移'), icon: 'down', disabled: index < 0 || index >= order.length - 1, onClick: () => act.moveLane(id, order[index + 2]?.id || null) },
    '-',
    { label: count ? t('删除音轨（含 {n} 个片段）…', { n: count }) : t('删除音轨'), icon: 'trash', danger: true, onClick: async () => { if (count && !(await confirm({ title: t('删除音轨'), text: t('“{name}”上还有 {n} 个片段，会一起删除。可以随时撤销。', { name: l.name, n: count }), ok: t('删除'), danger: true }))) return; act.removeLane(id, true); } },
  ], anchor ? { anchor } : { x: cx, y: cy });
}
export async function newClipAt(laneId, at, instrument) {
  const r = await act.newMidi({ lane: laneId, at: clamp(at, 0, Math.max(0, duration() - beat())), dur: beat() * 4, instrument }).catch(() => null);
  if (r?.region) { selectRegion(r.region.id, { open: true }); }
}
/** Add a track from the UI and select it so the next action lands on it. */
export async function addLane(type, name) {
  const r = await act.addLane(type, name).catch(() => null);
  if (r?.lane) selectLane(r.lane.id);
  return r?.lane || null;
}

// ---------- hit testing ----------
function rowAt(py) { const { rows } = layout(); const yy = py + scroll.scrollTop - RULER_H; return rows.find((r) => yy >= r.y && yy < r.y + r.h) || null; }
function regionRects(row) {
  const out = [];
  for (const { region: r, slot } of row.slots) {
    const rx = x(r.at), w = Math.max(6, r.dur * pps());
    out.push({ r, x: rx, y: row.y + LANE_PAD + slot * row.slotH - scroll.scrollTop + RULER_H, w, h: row.slotH - 6 });
  }
  return out;
}
function hitAt(px, py) {
  const row = rowAt(py); if (!row) return null;
  for (const rect of regionRects(row).reverse()) {
    if (px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h) {
      const edge = Math.min(8, rect.w / 3);
      const zone = px - rect.x <= edge ? 'start' : rect.x + rect.w - px <= edge ? 'end' : 'body';
      return { row, rect, zone };
    }
  }
  return { row, rect: null, zone: null };
}
function pointer(e) { const b = overlay.getBoundingClientRect(); return { px: e.clientX - b.left, py: e.clientY - b.top }; }

// ---------- body interactions ----------
function onBodyDown(e) {
  if (!S.project || e.button === 2) return;
  const { px, py } = pointer(e);
  const hit = hitAt(px, py);
  if (!hit) return;
  overlay.setPointerCapture(e.pointerId);
  if (hit.rect) {
    const r = hit.rect.r;
    if (e.shiftKey) { selectRegion(r.id, { add: true }); if (!S.sel.regions.has(r.id)) return; }
    else if (!S.sel.regions.has(r.id)) selectRegion(r.id);
    else { S.sel.region = r.id; S.sel.lane = r.lane; S.sel.notes.clear(); bus.emit('selection', {}); }
    const ids = [...S.sel.regions];
    const orig = Object.fromEntries(ids.map((id) => { const rr = region(id); return [id, { at: rr.at, dur: rr.dur, offset: rr.offset, lane: rr.lane }]; }));
    drag = { kind: hit.zone === 'body' ? (e.altKey ? 'copy' : 'move') : hit.zone === 'start' ? 'trim-start' : 'trim-end', startX: px, startY: py, primary: r.id, ids, orig, revision: S.revision, dt: 0, lane: r.lane, moved: false, alt: e.altKey, targetLane: null };
  } else {
    selectLane(hit.row.lane.id);
    drag = { kind: 'seek', startX: px, moved: false };
    engine.seek(clamp(snapSec(sec(px)), 0, duration()));
  }
  markDirty();
}
function onBodyMove(e) {
  const { px, py } = pointer(e);
  if (drag) {
    if (drag.kind === 'seek') { if (Math.abs(px - drag.startX) > 2) { drag.moved = true; engine.seek(clamp(snapSec(sec(px)), 0, duration())); } return; }
    const dx = px - drag.startX;
    if (Math.abs(dx) > 3 || Math.abs(py - drag.startY) > 3) drag.moved = true;
    if (!drag.moved) return;
    const noSnap = e.altKey && drag.kind !== 'copy';
    const snap = (v) => (noSnap ? v : snapSec(v));
    const o = drag.orig[drag.primary];
    if (drag.kind === 'move' || drag.kind === 'copy') {
      let at = snap(o.at + dx / pps());
      const minAt = Math.min(...drag.ids.map((id) => drag.orig[id].at));
      const maxEnd = Math.max(...drag.ids.map((id) => drag.orig[id].at + drag.orig[id].dur));
      let delta = at - o.at;
      delta = clamp(delta, -minAt, duration() - maxEnd);
      drag.dt = delta;
      const row = rowAt(py);
      drag.targetLane = row && row.lane.type === lane(drag.primary && region(drag.primary).lane)?.type ? row.lane.id : null;
      setCursor(drag.kind === 'copy' ? 'copy' : 'grabbing');
    } else if (drag.kind === 'trim-start') {
      let at = snap(o.at + dx / pps());
      at = clamp(at, Math.max(0, o.at - o.offset), o.at + o.dur - 0.01);
      drag.dt = at - o.at;
      setCursor('ew-resize');
    } else if (drag.kind === 'trim-end') {
      let end = snap(o.at + o.dur + dx / pps());
      end = clamp(end, o.at + 0.01, duration());
      drag.dt = end - (o.at + o.dur);
      setCursor('ew-resize');
    }
    markDirty();
    return;
  }
  const hit = hitAt(px, py);
  hover = hit && hit.rect ? { id: hit.rect.r.id, zone: hit.zone } : null;
  setCursor(hover ? (hover.zone === 'body' ? (e.altKey ? 'copy' : 'grab') : 'ew-resize') : 'default');
  markDirty();
}
export function cancelDrag() {
  if (!drag) return false;
  drag = null; setCursor(''); markDirty();
  return true;
}
async function onBodyUp() {
  if (!drag) return;
  const d = drag; drag = null; setCursor('');
  markDirty();
  if (d.kind === 'seek' || !d.moved) return;
  const changed = d.dt !== 0 || (d.targetLane && d.targetLane !== d.lane);
  if (!changed) return;
  if (d.kind === 'move') {
    const result = await patchProject(t('移动片段'), (p) => {
      for (const id of d.ids) { const r = p.regions.find((r) => r.id === id); if (!r) continue; r.at = +(d.orig[id].at + d.dt).toFixed(6); if (d.targetLane && d.ids.length === 1) r.lane = d.targetLane; }
    }, d.revision);
    if (result && d.targetLane && d.ids.length === 1 && S.sel.region === d.primary) {
      S.sel.lane = d.targetLane; bus.emit('selection', {});
    }
  } else if (d.kind === 'copy') {
    const created = [];
    const result = await patchProject(t('复制片段'), (p) => {
      let n = p.regions.length + 1;
      const nextId = () => { while (p.regions.some((r) => r.id === 'r' + n)) n++; return 'r' + n++; };
      for (const id of d.ids) { const src = p.regions.find((r) => r.id === id); if (!src) continue; const copy = structuredClone(src); copy.id = nextId(); copy.at = +(d.orig[id].at + d.dt).toFixed(6); if (d.targetLane && d.ids.length === 1) copy.lane = d.targetLane; p.regions.push(copy); created.push(copy.id); }
    }, d.revision);
    if (result) selectCopies(created, d.targetLane, d.ids.length);
  } else if (d.kind === 'trim-start') {
    const o = d.orig[d.primary];
    act.setRegion(d.primary, { at: +(o.at + d.dt).toFixed(6), offset: +(o.offset + d.dt).toFixed(6), dur: +(o.dur - d.dt).toFixed(6) }, t('修剪片段开头'), { revision: d.revision }).catch(() => {});
  } else if (d.kind === 'trim-end') {
    const o = d.orig[d.primary];
    act.setRegion(d.primary, { dur: +(o.dur + d.dt).toFixed(6) }, t('修剪片段结尾'), { revision: d.revision }).catch(() => {});
  }
}
function selectCopies(ids, targetLane, count) {
  S.sel.regions = new Set(ids); S.sel.region = ids[0] || null;
  S.sel.lane = region(S.sel.region)?.lane || (count === 1 && targetLane) || S.sel.lane;
  S.sel.notes.clear(); bus.emit('selection', {}); markDirty();
}
export async function patchProject(label, fn, revision = S.revision) {
  const p = structuredClone(S.project);
  fn(p);
  const project = S.path;
  const result = await api('PUT', '/api/project', { project: p, label }, { revision, project }).catch(e => { toast('error', e.message, e.detail); });
  return S.path === project ? result : null;
}
function onBodyDblClick(e) {
  if (!S.project) return;
  const { px, py } = pointer(e);
  const hit = hitAt(px, py); if (!hit) return;
  if (hit.rect) { selectRegion(hit.rect.r.id, { open: true }); return; }
  const l = hit.row.lane;
  if (l.type === 'midi') newClipAt(l.id, snapSec(sec(px), S.ui.snap || 1));
  else importDialog(l.type, { lane: l.id, at: snapSec(sec(px)) });
}
function onBodyContext(e) {
  e.preventDefault();
  if (!S.project) return;
  const { px, py } = pointer(e);
  const hit = hitAt(px, py); if (!hit) return;
  if (hit.rect) { const r = hit.rect.r; if (!S.sel.regions.has(r.id)) selectRegion(r.id); regionMenu(r, e.clientX, e.clientY); }
  else { selectLane(hit.row.lane.id); laneMenu(hit.row.lane.id, null, e.clientX, e.clientY); }
}
export function regionMenu(r, cx, cy) {
  const ids = [...S.sel.regions];
  const many = ids.length > 1;
  menu([
    { label: r.type === 'midi' ? t('编辑音符（钢琴卷帘）') : t('片段设置'), icon: r.type === 'midi' ? 'keys' : 'deck', onClick: () => selectRegion(r.id, { open: true }) },
    { label: t('定位到片段开头'), onClick: () => engine.seek(r.at) },
    { label: t('设为循环范围'), icon: 'loop', onClick: () => act.setLoop({ enabled: true, start: +(r.at / beat()).toFixed(4), end: +((r.at + r.dur) / beat()).toFixed(4) }, t('循环范围')) },
    '-',
    { label: many ? t('复制 {n} 个片段', { n: ids.length }) : t('复制到后面'), icon: 'copy', hint: '⌘D', onClick: () => duplicateSelected() },
    { label: t('在播放头拆分'), icon: 'scissors', hint: 'T', disabled: many || r.loop || S.position <= r.at + 0.01 || S.position >= r.at + r.dur - 0.01, onClick: () => splitSelected() },
    { label: r.loop ? t('关闭循环填充') : t('循环填充（重复内容直到片段结尾）'), icon: 'loop', checked: r.loop, onClick: () => act.setRegion(r.id, { loop: !r.loop }, t('循环填充')) },
    { label: t('重命名…'), disabled: many, onClick: async () => { const v = await promptText({ title: t('重命名片段'), label: t('名称'), value: r.name }); if (v && v.trim()) act.setRegion(r.id, { name: v.trim() }, t('重命名片段')); } },
    { title: t('移动到音轨') },
    ...lanes().filter((l) => l.type === r.type && l.id !== r.lane).map((l) => ({ label: l.name, onClick: () => act.setRegion(r.id, { lane: l.id }, t('移动到音轨')) })),
    '-',
    { label: many ? t('删除 {n} 个片段', { n: ids.length }) : t('删除片段'), icon: 'trash', danger: true, hint: '⌫', onClick: () => deleteSelected() },
  ], { x: cx, y: cy });
}
export async function duplicateSelected() {
  const ids = [...S.sel.regions]; if (!ids.length) return;
  if (ids.length === 1) { const r = await act.duplicate(ids[0]).catch(() => null); if (r?.region) selectRegion(r.region.id); return; }
  const created = [];
  const result = await patchProject(t('复制片段'), (p) => {
    let n = p.regions.length + 1; const nextId = () => { while (p.regions.some((r) => r.id === 'r' + n)) n++; return 'r' + n++; };
    const span = Math.max(...ids.map((id) => region(id).at + region(id).dur)) - Math.min(...ids.map((id) => region(id).at));
    for (const id of ids) { const src = p.regions.find((r) => r.id === id); const copy = structuredClone(src); copy.id = nextId(); copy.at = +(src.at + span).toFixed(6); p.regions.push(copy); created.push(copy.id); }
  });
  if (result) selectCopies(created);
}
export async function splitSelected() {
  const r = region(S.sel.region); if (!r) return;
  if (r.loop) { toast('info', t('循环片段不能拆分'), t('先在片段设置里关闭“循环填充”，再拆分。')); return; }
  const at = S.position;
  if (at <= r.at + 0.01 || at >= r.at + r.dur - 0.01) { toast('info', t('把播放头放在片段中间再拆分。')); return; }
  const res = await act.split(r.id, at).catch(() => null);
  if (res?.region) selectRegion(res.region.id);
}
export async function deleteSelected() {
  const ids = [...S.sel.regions]; if (!ids.length) return;
  await act.removeRegions(ids);
  S.sel.regions.clear(); S.sel.region = null; bus.emit('selection', {});
}
export function nudgeSelected(deltaSec) {
  const ids = [...S.sel.regions]; if (!ids.length) return;
  const minAt = Math.min(...ids.map((id) => region(id).at)), maxEnd = Math.max(...ids.map((id) => region(id).at + region(id).dur));
  const d = clamp(deltaSec, -minAt, duration() - maxEnd);
  if (!d) return;
  patchProject(t('移动片段'), (p) => { for (const id of ids) { const r = p.regions.find((r) => r.id === id); if (r) r.at = +(r.at + d).toFixed(6); } });
}

// ---------- ruler ----------
let rulerHover = null, rulerDrag = null;
function loopPx() { const l = S.project.loop; const b = beat(); return { x0: x(l.start * b), x1: x(l.end * b) }; }
function onRulerDown(e) {
  if (!S.project || e.button === 2) return;
  const px = e.clientX - ruler.getBoundingClientRect().left;
  ruler.setPointerCapture(e.pointerId);
  const l = S.project.loop, { x0, x1 } = loopPx();
  const inBand = e.clientY - ruler.getBoundingClientRect().top < 12 && l.enabled && px >= x0 - 6 && px <= x1 + 6;
  if (e.shiftKey) { rulerDrag = { kind: 'new', start: snapSec(sec(px), S.ui.snap || 1), moved: false }; }
  else if (inBand && Math.abs(px - x0) <= 6) rulerDrag = { kind: 'start', orig: { ...l } };
  else if (inBand && Math.abs(px - x1) <= 6) rulerDrag = { kind: 'end', orig: { ...l } };
  else if (inBand) rulerDrag = { kind: 'move', orig: { ...l }, startPx: px };
  else { rulerDrag = { kind: 'seek' }; engine.seek(clamp(snapSec(sec(px)), 0, duration())); }
}
function onRulerMove(e) {
  const px = e.clientX - ruler.getBoundingClientRect().left;
  rulerHover = px;
  if (rulerDrag) {
    const b = beat(), total = bars() * 4;
    const beatsAt = (v) => clamp(v / b, 0, total);
    const q = S.ui.snap || 1;
    if (rulerDrag.kind === 'seek') engine.seek(clamp(snapSec(sec(px)), 0, duration()));
    else if (rulerDrag.kind === 'new') { rulerDrag.moved = true; const a = beatsAt(rulerDrag.start), c = beatsAt(snapSec(sec(px), q)); const s = Math.min(a, c), en = Math.max(a, c); if (en - s >= 0.25) act.setLoop({ enabled: true, start: +s.toFixed(4), end: +en.toFixed(4) }); }
    else if (rulerDrag.kind === 'start') { const s = clamp(beatsAt(snapSec(sec(px), q)), 0, rulerDrag.orig.end - 0.25); act.setLoop({ start: +s.toFixed(4) }); }
    else if (rulerDrag.kind === 'end') { const en = clamp(beatsAt(snapSec(sec(px), q)), rulerDrag.orig.start + 0.25, total); act.setLoop({ end: +en.toFixed(4) }); }
    else if (rulerDrag.kind === 'move') { const len = rulerDrag.orig.end - rulerDrag.orig.start; let s = beatsAt(snapSec(rulerDrag.orig.start * b + (px - rulerDrag.startPx) / pps(), q)); s = clamp(s, 0, total - len); act.setLoop({ start: +s.toFixed(4), end: +(s + len).toFixed(4) }); }
  } else {
    const l = S.project?.loop; const { x0, x1 } = S.project ? loopPx() : { x0: -9, x1: -9 };
    const nearEdge = l?.enabled && (Math.abs(px - x0) <= 6 || Math.abs(px - x1) <= 6) && e.clientY - ruler.getBoundingClientRect().top < 12;
    ruler.style.cursor = nearEdge ? 'ew-resize' : e.shiftKey ? 'crosshair' : 'pointer';
  }
  markDirty();
}
function onRulerUp() { rulerDrag = null; markDirty(); }
function onRulerContext(e) {
  e.preventDefault();
  if (!S.project) return;
  const l = S.project.loop;
  const r = region(S.sel.region);
  menu([
    { label: l.enabled ? t('关闭循环') : t('开启循环'), icon: 'loop', checked: l.enabled, onClick: () => act.setLoop({ enabled: !l.enabled }) },
    { label: t('循环范围 = 选中片段'), disabled: !r, onClick: () => act.setLoop({ enabled: true, start: +(r.at / beat()).toFixed(4), end: +((r.at + r.dur) / beat()).toFixed(4) }) },
    { label: t('循环范围 = 整个项目'), onClick: () => act.setLoop({ enabled: true, start: 0, end: bars() * 4 }) },
    '-',
    { label: t('提示：按住 Shift 在标尺上拖动可画出循环范围'), disabled: true },
  ], { x: e.clientX, y: e.clientY });
}

// ---------- drag & drop (files and library items) ----------
function laneAtClient(e) {
  const b = overlay.getBoundingClientRect();
  const py = e.clientY - b.top;
  return rowAt(py)?.lane || null;
}
function onDragOver(e) {
  if (!S.project) return;
  const types = e.dataTransfer.types || [];
  if (!types.includes('Files') && !types.includes('application/x-soundframes')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const l = laneAtClient(e);
  dropLane = l ? l.id : null;
  markDirty();
}
async function onDrop(e) {
  e.preventDefault();
  const l = laneAtClient(e);
  dropLane = null; markDirty();
  if (!S.project) return;
  const b = overlay.getBoundingClientRect();
  const at = clamp(snapSec(sec(e.clientX - b.left)), 0, duration());
  const custom = e.dataTransfer.getData('application/x-soundframes');
  if (custom) {
    const item = JSON.parse(custom);
    if (item.kind === 'instrument' && l?.type === 'midi') { await act.instrument(l.id, item.builtin ? item.id : S.library.find((d) => `${d.path}:${d.cid}` === item.id), item.preset); if (!regions().some((r) => r.lane === l.id)) newClipAt(l.id, at); else selectLane(l.id); }
    else if (item.kind === 'instrument') toast('info', t('乐器只能放到乐器轨上。'), t('把它拖到绿色/紫色图标的乐器轨，或先添加一条乐器轨。'));
    else if (item.kind === 'effect' && l) { await act.vstAdd(l.id, [item.id]); selectLane(l.id); S.ui.deck = true; S.ui.deckTab = 'track'; bus.emit('layout', {}); }
    else if (item.kind === 'region') { const r = region(item.id); if (r) { await act.duplicate(item.id, at); } }
    return;
  }
  const files = [...(e.dataTransfer.files || [])];
  if (!files.length) return;
  for (const f of files) {
    const kind = fileKind(f.name);
    const target = l && l.type === kind ? l.id : undefined;
    toast('info', t('正在导入 {name}…', { name: f.name }), undefined, { ms: 1500 });
    const r = await act.upload(f, { kind, lane: target, at }).catch(() => null);
    if (r?.region) selectRegion(r.region.id);
  }
}

// ---------- painting ----------
function paint() {
  if (dirty && S.project && viewW > 0) { dirty = false; paintRuler(); paintBody(); paintOverlay(); }
  else if (dirty && !S.project) { dirty = false; for (const c of [ruler, body, overlay]) c.getContext('2d').clearRect(0, 0, c.width, c.height); }
  requestAnimationFrame(paint);
}
function paintRuler() {
  const ctx = ruler.getContext('2d'); const D = dpr();
  ctx.setTransform(D, 0, 0, D, 0, 0);
  ctx.clearRect(0, 0, viewW, RULER_H);
  ctx.fillStyle = css('--ruler-bg'); ctx.fillRect(0, 0, viewW, RULER_H);
  const b = beat(), nb = bars(), barW = 4 * b * pps();
  const l = S.project.loop;
  if (l.enabled) { const { x0, x1 } = loopPx(); ctx.fillStyle = css('--loop'); ctx.globalAlpha = 0.9; ctx.fillRect(x0, 0, Math.max(2, x1 - x0), 10); ctx.globalAlpha = 1; ctx.fillStyle = css('--loop-dark'); ctx.fillRect(x0 - 1, 0, 3, 10); ctx.fillRect(x1 - 2, 0, 3, 10); }
  ctx.strokeStyle = css('--ruler-tick'); ctx.lineWidth = 1; ctx.font = '11px ' + css('--font-mono'); ctx.fillStyle = css('--ruler-text'); ctx.textBaseline = 'middle';
  const labelEvery = Math.max(1, Math.ceil(56 / barW));
  const showBeats = barW > 64, showSixteenth = barW > 360;
  const firstBar = Math.max(0, Math.floor(S.ui.scrollX / barW)), lastBar = Math.min(nb, Math.ceil((S.ui.scrollX + viewW) / barW) + 1);
  ctx.beginPath();
  for (let bar = firstBar; bar <= lastBar; bar++) {
    const bx = x(bar * 4 * b);
    ctx.moveTo(Math.round(bx) + 0.5, 12); ctx.lineTo(Math.round(bx) + 0.5, RULER_H);
    if (bar % labelEvery === 0 && bar < nb) ctx.fillText(String(bar + 1), bx + 5, 22);
    if (showBeats && bar < nb) for (let q = 1; q < 4; q++) { const qx = x((bar * 4 + q) * b); ctx.moveTo(Math.round(qx) + 0.5, 27); ctx.lineTo(Math.round(qx) + 0.5, RULER_H); }
    if (showSixteenth && bar < nb) for (let q = 1; q < 16; q++) { if (q % 4 === 0) continue; const qx = x((bar * 4 + q / 4) * b); ctx.moveTo(Math.round(qx) + 0.5, 31); ctx.lineTo(Math.round(qx) + 0.5, RULER_H); }
  }
  ctx.stroke();
  if (rulerHover !== null && !S.playing) { ctx.fillStyle = css('--ink-3'); ctx.font = '10px ' + css('--font-mono'); const t = clamp(snapSec(sec(rulerHover)), 0, duration()); const label = fmtBBT(t); const w = ctx.measureText(label).width + 8; const lx = clamp(rulerHover + 8, 0, viewW - w); ctx.fillStyle = css('--panel'); ctx.fillRect(lx, 12, w, 14); ctx.fillStyle = css('--ink-2'); ctx.fillText(label, lx + 4, 19); }
  ctx.fillStyle = css('--line'); ctx.fillRect(0, RULER_H - 1, viewW, 1);
}
function paintBody() {
  const ctx = body.getContext('2d'); const D = dpr();
  ctx.setTransform(D, 0, 0, D, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);
  const { rows, height } = layout();
  const top = scroll.scrollTop;
  const b = beat(), nb = bars(), barW = 4 * b * pps();
  const areaTop = RULER_H;
  ctx.fillStyle = css('--canvas'); ctx.fillRect(0, areaTop, viewW, viewH - areaTop);
  // lane backgrounds
  for (const row of rows) {
    const ry = row.y - top + areaTop;
    if (ry + row.h < areaTop || ry > viewH) continue;
    ctx.fillStyle = S.sel.lane === row.lane.id ? css('--lane-selected') : css('--lane-bg');
    ctx.fillRect(0, ry, viewW, row.h);
    if (dropLane === row.lane.id) { ctx.fillStyle = css('--accent'); ctx.globalAlpha = 0.08; ctx.fillRect(0, ry, viewW, row.h); ctx.globalAlpha = 1; }
    ctx.fillStyle = css('--line'); ctx.fillRect(0, ry + row.h - 1, viewW, 1);
    if (!row.slots.length) { ctx.fillStyle = css('--ink-4'); ctx.font = '12px ' + css('--font'); ctx.textBaseline = 'middle'; ctx.fillText(row.lane.type === 'midi' ? t('双击这里新建片段，或从音色库拖入乐器') : row.lane.type === 'video' ? t('把视频文件拖到这里，或双击导入') : t('把音频文件拖到这里，或双击导入'), Math.max(14, x(0) + 14), ry + row.h / 2); }
  }
  // grid
  ctx.beginPath();
  const firstBar = Math.max(0, Math.floor(S.ui.scrollX / barW)), lastBar = Math.min(nb, Math.ceil((S.ui.scrollX + viewW) / barW) + 1);
  const showBeats = barW > 64;
  for (let bar = firstBar; bar <= lastBar; bar++) {
    const bx = Math.round(x(bar * 4 * b)) + 0.5;
    ctx.moveTo(bx, areaTop); ctx.lineTo(bx, viewH);
  }
  ctx.strokeStyle = css('--grid-bar'); ctx.lineWidth = 1; ctx.stroke();
  if (showBeats) {
    ctx.beginPath();
    for (let bar = firstBar; bar < lastBar; bar++) for (let q = 1; q < 4; q++) { const qx = Math.round(x((bar * 4 + q) * b)) + 0.5; ctx.moveTo(qx, areaTop); ctx.lineTo(qx, viewH); }
    ctx.strokeStyle = css('--grid-beat'); ctx.stroke();
  }
  // project end shade
  const endX = x(duration());
  if (endX < viewW) { ctx.fillStyle = css('--canvas-out'); ctx.fillRect(endX, areaTop, viewW - endX, viewH - areaTop); }
  // regions
  for (const row of rows) {
    const ry = row.y - top + areaTop;
    if (ry + row.h < areaTop || ry > viewH) continue;
    for (const rect of regionRects(row)) drawRegion(ctx, rect, row.lane);
  }
  // live take
  const rec = engine.recording;
  if (rec) {
    const row = rows.find((rw) => rw.lane.id === rec.lane);
    if (row) {
      const from = rec.startPos, to = Math.max(from + 0.02, engine.recordPosition());
      const slot = row.slots.length ? Math.max(...row.slots.map((s) => s.slot)) + 1 : 0;
      const ry = row.y + LANE_PAD + Math.min(slot, Math.max(0, row.slots.length ? row.slots.length : 0)) * row.slotH - top + areaTop;
      const rect = { x: x(from), y: row.slots.length ? row.y + LANE_PAD - top + areaTop : ry, w: Math.max(8, (to - from) * pps()), h: row.slotH - 6 };
      ctx.save();
      roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 6); ctx.clip();
      ctx.fillStyle = css('--rec-soft'); ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.fillStyle = css('--rec'); ctx.fillRect(rect.x, rect.y, rect.w, 20);
      ctx.fillStyle = css('--on-color'); ctx.font = '600 11px ' + css('--font'); ctx.textBaseline = 'middle';
      ctx.fillText(engine.countInRemaining() > 0 ? t('● 预备…') : t('● 录音中'), rect.x + 7, rect.y + 10.5);
      const cx0 = rect.x + 3, cw = rect.w - 6, cy0 = rect.y + 23, ch = rect.h - 26;
      if (rec.kind === 'audio') {
        const peaks = engine.recorder.peaks;
        ctx.fillStyle = css('--rec'); ctx.globalAlpha = 0.9;
        const n = peaks.length;
        for (let i = 0; i < n; i++) { const px = cx0 + (i / Math.max(1, n)) * cw; if (px > rect.x + rect.w) break; const v = Math.min(1, peaks[i]) * ch * 0.48; ctx.fillRect(px, cy0 + ch / 2 - v, 1.4, Math.max(1, v * 2)); }
        ctx.globalAlpha = 1;
      } else {
        const notes = [...rec.notes, ...[...rec.held.values()].map((h) => ({ at: h.start - rec.startPos, dur: to - h.start, key: 0, held: true }))];
        const all = [...rec.notes.map((n) => n.key), ...[...rec.held.keys()]];
        if (all.length) {
          const low = Math.min(...all) - 2, high = Math.max(low + 12, Math.max(...all) + 2);
          ctx.fillStyle = css('--rec'); ctx.globalAlpha = 0.9;
          for (const n of rec.notes) { const nx = cx0 + n.at / (to - from) * cw, nw = Math.max(2, n.dur / (to - from) * cw); const ny = cy0 + (1 - (n.key - low) / (high - low)) * Math.max(0, ch - 3); ctx.fillRect(nx, ny, nw, 2.5); }
          for (const [key, h] of rec.held) { const nx = cx0 + (h.start - from) / (to - from) * cw, nw = Math.max(2, (to - h.start) / (to - from) * cw); const ny = cy0 + (1 - (key - low) / (high - low)) * Math.max(0, ch - 3); ctx.fillRect(nx, ny, nw, 2.5); }
          ctx.globalAlpha = 1;
        }
      }
      ctx.restore();
      roundRect(ctx, rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1, 6); ctx.lineWidth = 1.5; ctx.strokeStyle = css('--rec'); ctx.stroke();
    }
  }
  // drag ghosts
  if (drag && drag.moved && drag.kind !== 'seek') {
    ctx.save(); ctx.globalAlpha = 0.55;
    for (const id of drag.ids) {
      const r = region(id); if (!r) continue;
      const o = drag.orig[id];
      let at = o.at, dur = o.dur, laneId = o.lane;
      if (drag.kind === 'move' || drag.kind === 'copy') { at = o.at + drag.dt; if (drag.targetLane && drag.ids.length === 1) laneId = drag.targetLane; }
      else if (drag.kind === 'trim-start') { at = o.at + drag.dt; dur = o.dur - drag.dt; }
      else if (drag.kind === 'trim-end') { dur = o.dur + drag.dt; }
      const row = rows.find((rw) => rw.lane.id === laneId); if (!row) continue;
      const slot = row.slots.find((s) => s.region.id === id)?.slot || 0;
      const rect = { r: { ...r, at, dur }, x: x(at), y: row.y + LANE_PAD + slot * row.slotH - top + areaTop, w: Math.max(6, dur * pps()), h: row.slotH - 6 };
      drawRegion(ctx, rect, row.lane, true);
    }
    ctx.restore();
    if (drag.kind === 'move' || drag.kind === 'copy' || drag.kind === 'trim-start') { const o = drag.orig[drag.primary]; const t = o.at + drag.dt; badge(ctx, x(t), rows.find((rw) => rw.lane.id === (drag.targetLane || o.lane))?.y - top + areaTop, fmtBBT(t)); }
    else if (drag.kind === 'trim-end') { const o = drag.orig[drag.primary]; badge(ctx, x(o.at + o.dur + drag.dt), rows.find((rw) => rw.lane.id === o.lane)?.y - top + areaTop, t('长度 {time}', { time: fmtTime(o.dur + drag.dt) })); }
  }
}
function badge(ctx, bx, by, text) {
  ctx.font = '11px ' + css('--font-mono'); const w = ctx.measureText(text).width + 12;
  const px = clamp(bx + 6, 4, viewW - w - 4), py = (by || RULER_H) + 4;
  ctx.fillStyle = css('--ink'); ctx.globalAlpha = 0.9; roundRect(ctx, px, py, w, 18, 4); ctx.fill(); ctx.globalAlpha = 1;
  ctx.fillStyle = css('--panel'); ctx.textBaseline = 'middle'; ctx.fillText(text, px + 6, py + 9);
}
function roundRect(ctx, rx, ry, w, hh, rad) { ctx.beginPath(); ctx.moveTo(rx + rad, ry); ctx.arcTo(rx + w, ry, rx + w, ry + hh, rad); ctx.arcTo(rx + w, ry + hh, rx, ry + hh, rad); ctx.arcTo(rx, ry + hh, rx, ry, rad); ctx.arcTo(rx, ry, rx + w, ry, rad); ctx.closePath(); }
const posters = new Map();
/** Cached poster image for a video clip; repaints once it loads. */
function poster(r) {
  if (!r.poster) return null;
  let img = posters.get(r.poster);
  if (!img) { img = new Image(); img.onload = markDirty; img.src = '/api/asset/' + r.poster.split('/').map(encodeURIComponent).join('/'); posters.set(r.poster, img); }
  return img.complete && img.naturalWidth ? img : null;
}
function drawRegion(ctx, rect, l, ghost = false) {
  const { r } = rect;
  if (rect.x + rect.w < 0 || rect.x > viewW) return;
  const color = laneColor(r.type);
  const selected = S.sel.regions.has(r.id), hovered = hover && hover.id === r.id;
  const HEAD = 20;
  ctx.save();
  roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 6); ctx.clip();
  ctx.fillStyle = css(r.type === 'midi' ? '--midi-soft' : r.type === 'video' ? '--video-soft' : '--audio-soft'); ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.fillStyle = color; ctx.globalAlpha = ghost ? 0.6 : 1; ctx.fillRect(rect.x, rect.y, rect.w, HEAD); ctx.globalAlpha = 1;
  // content
  const cx0 = rect.x + 3, cw = rect.w - 6, cy0 = rect.y + HEAD + 3, ch = rect.h - HEAD - 6;
  if (cw > 4 && ch > 4) {
    if (r.type === 'audio' || r.type === 'video') {
      const clip = S.plan?.clips.find((c) => c.id === r.id);
      const peaks = clip?.peaks;
      if (r.type === 'video') {
        // Poster frame at the clip start (drawn by ffmpeg at import) — the moving picture lives in the editor area's preview window.
        const img = poster(r);
        if (img) { const ih = ch, iw = Math.min(cw, ih * img.naturalWidth / img.naturalHeight); ctx.drawImage(img, cx0, cy0, iw, ih); ctx.fillStyle = css('--ink'); ctx.globalAlpha = 0.06; ctx.fillRect(cx0, cy0, iw, ih); ctx.globalAlpha = 1; }
      }
      ctx.fillStyle = color; ctx.globalAlpha = r.type === 'video' ? 0.55 : 0.85;
      if (peaks && peaks.length) {
        const n = Math.max(1, Math.floor(cw / 2)); const top = Math.max(0.08, Math.max(...peaks));
        for (let i = 0; i < n; i++) { const idx = Math.min(peaks.length - 1, Math.floor(i * peaks.length / n)); const v = Math.min(1, peaks[idx] / top) * ch * 0.48; ctx.fillRect(cx0 + i * 2, cy0 + ch / 2 - v, 1.4, Math.max(1, v * 2)); }
      } else { ctx.globalAlpha = 0.3; ctx.fillRect(cx0, cy0 + ch / 2 - 0.5, cw, 1); }
      ctx.globalAlpha = 1;
    } else {
      const notes = r.notes || [];
      if (notes.length) {
        const keys = notes.map((n) => n.key); const low = Math.min(...keys) - 2, high = Math.max(low + 12, Math.max(...keys) + 2);
        ctx.fillStyle = color; ctx.globalAlpha = 0.9;
        for (const n of notes) { const at = n.at - r.offset, d = n.dur; if (at + d <= 0 || at >= r.dur) continue; const nx = cx0 + Math.max(0, at) / r.dur * cw; const nw = Math.max(2, (Math.min(r.dur, at + d) - Math.max(0, at)) / r.dur * cw); const ny = cy0 + (1 - (n.key - low) / (high - low)) * Math.max(0, ch - 3); ctx.fillRect(nx, ny, nw, 2.5); }
        ctx.globalAlpha = 1;
      } else { ctx.fillStyle = css('--ink-4'); ctx.font = '11px ' + css('--font'); ctx.textBaseline = 'middle'; if (cw > 90) ctx.fillText(t('双击编辑音符'), cx0 + 6, cy0 + ch / 2); }
    }
  }
  // header text
  ctx.fillStyle = css('--on-color'); ctx.font = '600 11px ' + css('--font'); ctx.textBaseline = 'middle';
  let tx0 = rect.x + 7;
  if (r.loop && rect.w > 30) { ctx.save(); ctx.strokeStyle = css('--on-color'); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(rect.x + 12, rect.y + HEAD / 2, 4, -Math.PI * 0.35, Math.PI * 1.35); ctx.stroke(); ctx.beginPath(); ctx.moveTo(rect.x + 13.5, rect.y + HEAD / 2 - 5.5); ctx.lineTo(rect.x + 16.5, rect.y + HEAD / 2 - 3.5); ctx.lineTo(rect.x + 13, rect.y + HEAD / 2 - 1.5); ctx.closePath(); ctx.fillStyle = css('--on-color'); ctx.fill(); ctx.restore(); tx0 = rect.x + 21; }
  if (rect.w > 30) { ctx.save(); ctx.beginPath(); ctx.rect(rect.x + 6, rect.y, rect.w - 12, HEAD); ctx.clip(); ctx.fillText(r.name, tx0, rect.y + HEAD / 2 + 0.5); ctx.restore(); }
  ctx.restore();
  // outline
  roundRect(ctx, rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1, 6);
  ctx.lineWidth = selected ? 2 : 1; ctx.strokeStyle = selected ? css('--ink') : hovered ? color : css('--region-line'); ctx.stroke();
  if (hovered && !ghost && rect.w > 24) { ctx.fillStyle = css('--ink'); ctx.globalAlpha = 0.35; ctx.fillRect(rect.x + 2, rect.y + HEAD + 8, 3, rect.h - HEAD - 16); ctx.fillRect(rect.x + rect.w - 5, rect.y + HEAD + 8, 3, rect.h - HEAD - 16); ctx.globalAlpha = 1; }
}
function paintOverlay() {
  if (!S.project) return;
  const ctx = overlay.getContext('2d'); const D = dpr();
  ctx.setTransform(D, 0, 0, D, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);
  const px = Math.round(x(S.position)) + 0.5;
  if (px < -10 || px > viewW + 10) return;
  ctx.strokeStyle = css('--playhead'); ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(px, RULER_H - 8); ctx.lineTo(px, viewH); ctx.stroke();
  ctx.fillStyle = css('--playhead');
  ctx.beginPath(); ctx.moveTo(px - 6, RULER_H - 12); ctx.lineTo(px + 6, RULER_H - 12); ctx.lineTo(px, RULER_H - 3); ctx.closePath(); ctx.fill();
}
export function timelineViewport() { return { viewW, pps: pps(), scrollX: S.ui.scrollX }; }
