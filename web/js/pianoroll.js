// Piano roll editor for the selected MIDI clip: single canvas (keys + grid + notes), velocity strip below.
import { S, bus, region, lane, beat, snapSec, clamp, noteName, isBlack, fmtBBT, laneInstrument, builtinInstrument, instrumentName, SNAPS, snapLabel, save, load } from './state.js';
import { act } from './api.js';
import { engine } from './audio.js';
import { h, btn, menu, toast } from './ui.js';
import { icon } from './icons.js';
import { intersectsClip, drawNote, resizeNotes, setNoteLengths, velocityFromY, velocityY, MIN_NOTE } from './piano-edit.js';
import { toggleKeyboard } from './typing-piano.js';
import { viaHost, hostNote } from './live.js';
import { t } from './i18n.js';

const KEY_W = 56, ROW_H = 18, VEL_H = 80, ROWS = 128;
const dpr = () => window.devicePixelRatio || 1;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
let root, toolbar, scroll, spacer, canvas, velCanvas, title, hint, pencilBtn, selectBtn, inspector, selectionLabel, lengthInput, lengthPreset, velocityInput, velocityNumber;
let viewW = 600, viewH = 300, drag = null, hover = null, dirty = true, pencil = load('prPencil', true), lastRegion = null, local = null;
let hoverKey = null, liveKeys = new Set();
let newLength = clamp(load('prLength', 1), 0.0625, 64), newVelocity = clamp(load('prVelocity', 96), 1, 127), queued = null, keyPreview = null, needsCenter = false;
const pps = () => { const r = current(); return r ? ((viewW - KEY_W) / r.dur) * S.ui.prZoom : 100; };
const current = () => { const r = region(S.sel.region); return r && r.type === 'midi' ? r : null; };
const tx = (t) => KEY_W + t * pps() - scroll.scrollLeft;
const tsec = (px) => (px - KEY_W + scroll.scrollLeft) / pps();
const ky = (key) => (127 - key) * ROW_H - scroll.scrollTop;
const keyAt = (py) => 127 - Math.floor((py + scroll.scrollTop) / ROW_H);
const notes = () => (local ? local : current()?.notes || []);

export function initPianoRoll(el) {
  root = el; root.innerHTML = '';
  title = h('div', { class: 'pr-title' });
  const snapBtn = h('button', { class: 'btn btn-ghost btn-snap', type: 'button', title: t('音符吸附网格'), onclick: (e) => menu(SNAPS.map((s) => ({ label: t(s.l), checked: S.ui.snap === s.v, onClick: () => { S.ui.snap = s.v; save('snap', s.v); bus.emit('ui', {}); } })), { anchor: e.currentTarget }) }, h('span', { html: icon('magnet', 14) }), h('span', { class: 'pr-snap' }, '1/16'));
  pencilBtn = btn(t('画笔'), { icon: 'note', active: pencil, tip: t('画笔 · P：在空白处按住拖动，画出音符长度'), onClick: () => setPencil(true) });
  selectBtn = btn(t('选择'), { active: !pencil, tip: t('选择 · V：拖动框选；画笔模式下按住 Shift 也可框选'), onClick: () => setPencil(false) });
  hint = h('span', { class: 'pr-hint' }, t('拖动写音符 · 两端改长度 · Shift 框选'));
  const keyboardBtn = btn(t('键盘'), { icon: 'keys', tip: t('键盘钢琴 · ⌘K'), onClick: toggleKeyboard });
  bus.on('keyboard-piano', on => { keyboardBtn.classList.toggle('is-active', on); keyboardBtn.setAttribute('aria-pressed', String(on)); });
  toolbar = h('div', { class: 'pr-toolbar' }, title, h('div', { class: 'grow' }), h('div', { class: 'pr-tools' }, selectBtn, pencilBtn), snapBtn, keyboardBtn,
    btn(t('缩小'), { icon: 'zoomOut', iconOnly: true, tip: t('缩小'), onClick: () => zoomBy(1 / 1.5) }), btn(t('放大'), { icon: 'zoomIn', iconOnly: true, tip: t('放大（⌘+滚轮）'), onClick: () => zoomBy(1.5) }), btn(t('适合'), { icon: 'fit', iconOnly: true, tip: t('显示整个片段'), onClick: () => { S.ui.prZoom = 1; markDirty(); } }));
  scroll = h('div', { class: 'pr-scroll', tabindex: 0 });
  spacer = h('div', { class: 'pr-spacer' });
  canvas = h('canvas', { class: 'pr-canvas', 'aria-label': t('钢琴卷帘') });
  scroll.append(spacer, canvas);
  velCanvas = h('canvas', { class: 'pr-vel', 'aria-label': t('力度') });
  const velWrap = h('div', { class: 'pr-vel-wrap' }, h('div', { class: 'pr-vel-label' }, t('力度'), h('span', {}, '127'), h('span', {}, '1')), velCanvas);
  inspector = buildInspector();
  root.append(toolbar, inspector, scroll, velWrap);
  new ResizeObserver(resize).observe(scroll);
  scroll.addEventListener('scroll', markDirty);
  scroll.addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX - scroll.getBoundingClientRect().left); } }, { passive: false });
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', cancelGesture);
  canvas.addEventListener('dblclick', onDbl);
  canvas.addEventListener('contextmenu', onContext);
  canvas.addEventListener('pointerleave', () => { if (!drag) { hover = null; hoverKey = null; markDirty(); } });
  velCanvas.addEventListener('pointerdown', onVelDown);
  velCanvas.addEventListener('pointermove', onVelMove);
  velCanvas.addEventListener('pointerup', onVelUp);
  velCanvas.addEventListener('pointercancel', cancelGesture);
  bus.on('state', () => { reconcileNotes(); onRegionChange(); markDirty(); });
  bus.on('selection', () => { onRegionChange(); markDirty(); });
  bus.on('selection-notes', () => { renderInspector(); markDirty(); });
  bus.on('ui', () => { toolbar.querySelector('.pr-snap').textContent = snapLabel(); markDirty(); });
  bus.on('theme', markDirty);
  bus.on('live-note', (n) => { if (n.all) liveKeys.clear(); else if (n.on) liveKeys.add(n.key); else liveKeys.delete(n.key); markDirty(); });
  bus.on('playhead', () => {
    if (!S.playing || !root.offsetParent) return;
    const r = current();
    if (r && S.settings?.autoScroll !== false && S.position >= r.at && S.position <= r.at + r.dur) { const px = tx(S.position - r.at); if (px > viewW - 24 || px < KEY_W) scroll.scrollLeft = Math.max(0, (S.position - r.at) * pps() - 60); }
    markDirty();
  });
  bus.on('layout', () => setTimeout(resize, 0));
  requestAnimationFrame(paint);
}
export function setPencil(on) {
  pencil = on; save('prPencil', on);
  pencilBtn.classList.toggle('is-active', on); pencilBtn.setAttribute('aria-pressed', String(on));
  selectBtn.classList.toggle('is-active', !on); selectBtn.setAttribute('aria-pressed', String(!on));
  hint.textContent = on ? t('拖动写音符 · 两端改长度 · Shift 框选') : t('拖动框选 · 双击添加 · 两端改长度');
}
function selectedIds() {
  const r = current(), list = notes();
  return r ? [...S.sel.notes].filter(i => list[i] && intersectsClip(list[i], r)) : [];
}
function buildInspector() {
  selectionLabel = h('span', { class: 'pr-selection' });
  lengthPreset = h('select', { class: 'select', 'aria-label': t('音符长度预设'), onchange: e => { if (e.target.value) setLength(Number(e.target.value)); } },
    h('option', { value: '' }, t('自定')), ...[[0.125, '1/32'], [0.25, '1/16'], [0.5, '1/8'], [1, '1/4'], [2, '1/2'], [4, t('全音符')]].map(([v, l]) => h('option', { value: v }, l)));
  lengthInput = h('input', { class: 'input pr-length-value', type: 'number', min: 0.01, max: 2048, step: 0.25, 'aria-label': t('音符长度（拍）'), onchange: e => setLength(Number(e.target.value)) });
  velocityInput = h('input', { class: 'range pr-velocity-slider', type: 'range', min: 1, max: 127, value: newVelocity, 'aria-label': t('音符力度'),
    oninput: e => { previewVelocity(Number(e.target.value)); }, onchange: () => finishVelocity() });
  velocityNumber = h('input', { class: 'input pr-velocity-value', type: 'number', min: 1, max: 127, step: 1, value: newVelocity, 'aria-label': t('音符力度数值'), onchange: e => setVelocity(Number(e.target.value)) });
  const row = h('div', { class: 'pr-inspector' }, selectionLabel,
    h('label', { class: 'pr-property' }, t('长度'), lengthPreset, lengthInput, h('span', {}, t('拍'))),
    h('label', { class: 'pr-property' }, t('力度'), velocityInput, velocityNumber), h('div', { class: 'grow' }), hint);
  for (const input of [lengthInput, velocityNumber]) input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (input === lengthInput) setLength(Number(input.value)); else setVelocity(Number(input.value));
      input.blur(); scroll.focus({ preventScroll: true });
    }
  });
  return row;
}
function renderInspector() {
  if (!inspector) return;
  const ids = selectedIds(), list = notes(), first = ids.length ? list[ids[0]] : null;
  selectionLabel.textContent = ids.length === 1 ? noteName(first.key) : ids.length ? t('{n} 个音符', { n: ids.length }) : t('新音符');
  const len = first ? first.dur / beat() : newLength, vel = first ? first.velocity : newVelocity;
  const sameLen = ids.every(i => Math.abs(list[i].dur / beat() - len) < 0.00001), sameVel = ids.every(i => list[i].velocity === vel);
  if (document.activeElement !== lengthInput) { lengthInput.value = sameLen ? +len.toFixed(3) : ''; lengthInput.placeholder = sameLen ? '' : t('混合'); }
  if (document.activeElement !== lengthPreset) lengthPreset.value = sameLen ? String(+len.toFixed(3)) : '';
  if (document.activeElement !== velocityInput) velocityInput.value = vel;
  if (document.activeElement !== velocityNumber) { velocityNumber.value = sameVel ? vel : ''; velocityNumber.placeholder = sameVel ? '' : t('混合'); }
  for (const input of [lengthInput, lengthPreset, velocityInput, velocityNumber]) input.disabled = !current();
}
export function setLength(value) {
  const r = current(); if (!r || !Number.isFinite(value) || value <= 0) { renderInspector(); return; }
  newLength = clamp(value, MIN_NOTE / beat(), r.dur / beat()); save('prLength', newLength);
  const ids = selectedIds();
  if (ids.length) commit(setNoteLengths(notes(), ids, newLength * beat(), r), t('设置音符长度'));
  else renderInspector();
}
function previewVelocity(value) {
  newVelocity = clamp(Math.round(value), 1, 127); save('prVelocity', newVelocity);
  const ids = new Set(selectedIds());
  if (ids.size) local = notes().map((n, i) => ids.has(i) ? { ...n, velocity: newVelocity } : { ...n });
  velocityNumber.value = newVelocity; renderInspector(); markDirty();
}
function finishVelocity() { if (selectedIds().length && local) commit(local.map(n => ({ ...n })), t('设置力度')); }
export function cancelGesture() {
  if (!drag && !velDrag) return false;
  drag = null; velDrag = null; keyPreview?.(); keyPreview = null; reconcileNotes();
  S.sel.notes = new Set(selectedIds()); renderInspector(); markDirty(); return true;
}
function onRegionChange() {
  const r = current();
  if (r?.id !== lastRegion) { cancelGesture(); local = null; queued = null; S.sel.notes.clear(); lastRegion = r?.id || null; S.ui.prZoom = 1; needsCenter = !!r; if (r) setTimeout(() => centerOnNotes(), 0); }
  S.sel.notes = new Set(selectedIds()); renderTitle(); renderInspector();
}
function renderTitle() {
  const r = current();
  if (!r) { title.innerHTML = ''; return; }
  const l = lane(r.lane);
  const inst = laneInstrument(l)?.name || instrumentName(r.instrument);
  title.innerHTML = `<span class="pr-clip">${icon('keys', 14)} ${esc(r.name)}</span><span class="pr-inst">${esc(inst)}</span><span class="pr-count">${t('{n} 个音符', { n: r.notes.length })}</span>`;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function resize() {
  viewW = Math.max(200, scroll.clientWidth); viewH = Math.max(80, scroll.clientHeight);
  canvas.width = viewW * dpr(); canvas.height = viewH * dpr(); canvas.style.width = viewW + 'px'; canvas.style.height = viewH + 'px';
  velCanvas.width = viewW * dpr(); velCanvas.height = VEL_H * dpr(); velCanvas.style.width = viewW + 'px'; velCanvas.style.height = VEL_H + 'px';
  markDirty();
  if (needsCenter && root.offsetParent && current()) { needsCenter = false; centerOnNotes(); }
}
function centerOnNotes() {
  const r = current(); if (!r) return;
  if (!root.offsetParent) { needsCenter = true; return; }
  needsCenter = false;
  resize();
  spacer.style.width = (KEY_W + pps() * r.dur) + 'px'; spacer.style.height = (ROWS * ROW_H) + 'px';
  const keys = r.notes.filter(n => intersectsClip(n, r)).map(n => n.key);
  const mid = keys.length ? (Math.min(...keys) + Math.max(...keys)) / 2 : 62;
  scroll.scrollTop = clamp((127 - mid) * ROW_H + ROW_H / 2 - viewH / 2, 0, ROWS * ROW_H);
  scroll.scrollLeft = 0;
  markDirty();
}
export function markDirty() { dirty = true; }
function zoomBy(f, anchorPx) {
  const r = current(); if (!r) return;
  const anchor = (anchorPx ?? viewW / 2) - KEY_W;
  const before = pps(); const t = (anchor + scroll.scrollLeft) / before;
  S.ui.prZoom = clamp(S.ui.prZoom * f, 1, 40);
  spacer.style.width = (KEY_W + pps() * r.dur) + 'px';
  scroll.scrollLeft = clamp(t * pps() - anchor, 0, 1e9);
  markDirty();
}
function pointer(e) { const b = canvas.getBoundingClientRect(); return { px: e.clientX - b.left, py: e.clientY - b.top }; }
function hitNote(px, py) {
  const r = current(); if (!r || px < KEY_W) return null;
  const list = notes();
  for (let i = list.length - 1; i >= 0; i--) {
    if (!intersectsClip(list[i], r)) continue;
    const n = list[i], at = n.at - r.offset, nx = tx(at), nw = Math.max(6, n.dur * pps()), ny = ky(n.key);
    if (px >= Math.max(KEY_W, nx - 2) && px <= nx + nw + 3 && py >= ny && py < ny + ROW_H) {
      const edge = Math.min(8, nw / 3);
      return { index: i, zone: px >= nx + nw - edge ? 'end' : px <= nx + edge && nx >= KEY_W ? 'start' : 'body' };
    }
  }
  return null;
}
function audition(key, vel = newVelocity) {
  const r = current(), l = lane(r?.lane);
  key = clamp(key, 0, 127);
  // Tracks with a VST3 instrument or effects are auditioned through the native helper (whole chain);
  // there is no browser voice for a VST3 instrument, so nothing plays if the helper is unavailable.
  if (viaHost(l)) { hostNote(l.id, key, true, vel, null, r?.instrument); setTimeout(() => hostNote(l.id, key, false, 0), 300); return; }
  if (laneInstrument(l)) return;
  engine.audition(key, vel, 0.3, r?.instrument);
}
function previewKey(key) {
  keyPreview?.(); keyPreview = null;
  const r = current(), l = lane(r?.lane);
  key = clamp(key, 0, 127);
  if (viaHost(l)) {
    hostNote(l.id, key, true, newVelocity, null, r?.instrument);
    keyPreview = () => hostNote(l.id, key, false, 0);
    return;
  }
  if (laneInstrument(l)) return;
  keyPreview = engine.startAudition(key, newVelocity, r?.instrument);
}
function addNoteAt(px, py) {
  const r = current(); if (!r || tsec(px) >= r.dur) return;
  const at = Math.max(0, snapSec(tsec(px))), key = clamp(keyAt(py), 0, 127);
  const list = notes().map(n => ({ ...n }));
  list.push(drawNote(at, at + newLength * beat(), key, newVelocity, r));
  S.sel.notes = new Set([list.length - 1]); audition(key); commit(list, t('添加音符'));
}
function onDown(e) {
  const r = current(); if (!r || e.button !== 0) return;
  e.preventDefault(); scroll.focus({ preventScroll: true });
  const { px, py } = pointer(e); canvas.setPointerCapture(e.pointerId);
  if (px < KEY_W) { const key = clamp(keyAt(py), 0, 127); previewKey(key); drag = { kind: 'keys', key }; markDirty(); return; }
  const hit = hitNote(px, py), base = notes().map(n => ({ ...n }));
  if (hit) {
    if (e.shiftKey || e.metaKey) {
      if (S.sel.notes.has(hit.index)) { S.sel.notes.delete(hit.index); bus.emit('selection-notes', {}); return; }
      S.sel.notes.add(hit.index);
    } else if (!S.sel.notes.has(hit.index)) S.sel.notes = new Set([hit.index]);
    local = base.map(n => ({ ...n }));
    drag = { kind: e.altKey ? 'copy' : hit.zone !== 'body' ? 'resize' : 'move', edge: hit.zone, startX: px, startY: py, scrollX: scroll.scrollLeft, scrollY: scroll.scrollTop,
      primary: hit.index, ids: selectedIds(), base, moved: false, regionId: r.id, revision: S.revision };
    audition(local[hit.index].key, local[hit.index].velocity);
  } else if (pencil && !e.shiftKey && !e.metaKey && tsec(px) < r.dur) {
    const anchor = clamp(snapSec(tsec(px)), 0, r.dur - MIN_NOTE), key = clamp(keyAt(py), 0, 127);
    local = [...base, drawNote(anchor, anchor + newLength * beat(), key, newVelocity, r)];
    S.sel.notes = new Set([local.length - 1]);
    drag = { kind: 'draw', base, anchor, primary: local.length - 1, startX: px, startY: py, moved: false, regionId: r.id, revision: S.revision };
    audition(key);
  } else {
    drag = { kind: 'band', startX: px, startY: py, moved: false, baseSelection: e.shiftKey || e.metaKey ? [...S.sel.notes] : [] };
    if (!e.shiftKey && !e.metaKey) S.sel.notes.clear();
  }
  bus.emit('selection-notes', {}); markDirty();
}
function onMove(e) {
  const r = current(); if (!r) return;
  const { px, py } = pointer(e);
  if (drag) {
    if (drag.kind === 'keys') {
      const key = clamp(keyAt(py), 0, 127);
      if (key !== drag.key) { drag.key = key; previewKey(key); markDirty(); } return;
    }
    if (Math.abs(px - drag.startX) > 3 || Math.abs(py - drag.startY) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.kind === 'band') {
      drag.cur = { px, py };
      const x0 = Math.min(drag.startX, px), x1 = Math.max(drag.startX, px), y0 = Math.min(drag.startY, py), y1 = Math.max(drag.startY, py);
      const sel = new Set(drag.baseSelection);
      notes().forEach((n, i) => { if (!intersectsClip(n, r)) return; const nx = tx(n.at - r.offset), nw = Math.max(6, n.dur * pps()), ny = ky(n.key); if (nx < x1 && nx + nw > x0 && ny < y1 && ny + ROW_H > y0) sel.add(i); });
      S.sel.notes = sel; renderInspector(); markDirty(); return;
    }
    // Follow the pointer at either edge of a zoomed clip, including notes outside the viewport.
    if (px > viewW - 16) scroll.scrollLeft += 12;
    else if (px < KEY_W + 12 && scroll.scrollLeft > 0) scroll.scrollLeft -= 12;
    const snap = v => e.altKey ? v : snapSec(v, S.ui.snap);
    if (drag.kind === 'draw') {
      const key = clamp(keyAt(py), 0, 127);
      const next = drawNote(drag.anchor, tsec(px), key, newVelocity, r, e.altKey ? 0 : beat() * S.ui.snap);
      if (key !== local[drag.primary].key) audition(key);
      local[drag.primary] = next;
      drag.info = t('{note} · {beats} 拍 · 力度 {velocity}', { note: noteName(key), beats: (next.dur / beat()).toFixed(2), velocity: next.velocity });
    } else {
      const o = drag.base[drag.primary];
      const dx = (px - drag.startX + scroll.scrollLeft - drag.scrollX) / pps();
      if (drag.kind === 'move' || drag.kind === 'copy') {
        const dt = snap(o.at - r.offset + dx) - (o.at - r.offset), dk = -Math.round((py - drag.startY + scroll.scrollTop - drag.scrollY) / ROW_H);
        const minAt = Math.min(...drag.ids.map(i => drag.base[i].at - r.offset)), maxEnd = Math.max(...drag.ids.map(i => drag.base[i].at - r.offset + drag.base[i].dur));
        const d = clamp(dt, Math.min(0, -minAt), Math.max(0, r.dur - maxEnd));
        const minK = Math.min(...drag.ids.map(i => drag.base[i].key)), maxK = Math.max(...drag.ids.map(i => drag.base[i].key));
        const k = clamp(dk, -minK, 127 - maxK);
        for (const i of drag.ids) { local[i].at = +(drag.base[i].at + d).toFixed(6); local[i].key = drag.base[i].key + k; }
        if (k !== drag.lastK) { drag.lastK = k; audition(local[drag.primary].key, local[drag.primary].velocity); }
        drag.info = `${fmtBBT(r.at + local[drag.primary].at - r.offset)} · ${noteName(local[drag.primary].key)}`;
      } else if (drag.kind === 'resize') {
        const originalEdge = o.at - r.offset + (drag.edge === 'start' ? 0 : o.dur);
        const delta = snap(originalEdge + dx) - originalEdge;
        local = resizeNotes(drag.base, drag.ids, delta, drag.edge, r, Math.max(MIN_NOTE, e.altKey ? MIN_NOTE : beat() * (S.ui.snap || 0.0625)));
        drag.info = t('长度 {beats} 拍', { beats: (local[drag.primary].dur / beat()).toFixed(2) });
      }
    }
    renderInspector(); markDirty(); return;
  }
  const hit = hitNote(px, py); hover = hit;
  hoverKey = px >= KEY_W ? clamp(keyAt(py), 0, 127) : null;
  canvas.style.cursor = px < KEY_W ? 'pointer' : hit ? (hit.zone !== 'body' ? 'ew-resize' : 'grab') : pencil ? 'crosshair' : 'default';
  markDirty();
}
function onUp() {
  if (!drag) return;
  const d = drag; drag = null; keyPreview?.(); keyPreview = null;
  if (d.kind === 'keys' || d.kind === 'band') { markDirty(); bus.emit('selection-notes', {}); return; }
  const r = current(); if (!r || r.id !== d.regionId) { local = null; return; }
  if (!d.moved && d.kind !== 'draw') { reconcileNotes(); markDirty(); return; }
  if (d.kind === 'copy') {
    const restore = d.base.map(n => ({ ...n })), created = [];
    for (const i of d.ids) { created.push(restore.length); restore.push({ ...local[i] }); }
    S.sel.notes = new Set(created); commit(restore, t('复制音符'), d.revision);
  } else {
    if (d.kind === 'draw' || d.kind === 'resize') { newLength = local[d.primary].dur / beat(); save('prLength', newLength); }
    commit(local.map(n => ({ ...n })), d.kind === 'draw' ? t('绘制音符') : d.kind === 'resize' ? t('调整音符长度') : t('移动音符'), d.revision);
  }
}
function onDbl(e) {
  if (pencil || !current()) return; // A double-click in draw mode must never delete the just-created note.
  const { px, py } = pointer(e);
  if (px >= KEY_W && !hitNote(px, py)) addNoteAt(px, py);
}
function onContext(e) {
  e.preventDefault();
  const r = current(); if (!r) return;
  const { px, py } = pointer(e);
  const hit = hitNote(px, py);
  if (hit && !S.sel.notes.has(hit.index)) S.sel.notes = new Set([hit.index]);
  const count = S.sel.notes.size;
  menu([
    { label: t('添加音符'), icon: 'plus', disabled: !!hit, onClick: () => addNoteAt(px, py) },
    { label: count > 1 ? t('复制 {n} 个音符到后面', { n: count }) : t('复制到后面'), icon: 'copy', hint: '⌘D', disabled: !count, onClick: () => duplicateNotes() },
    { label: t('全选'), hint: '⌘A', onClick: () => selectAll() },
    { title: t('力度') },
    ...[[127, t('最强 127')], [110, t('强 110')], [96, t('中 96')], [70, t('弱 70')], [45, t('很弱 45')]].map(([v, l]) => ({ label: l, disabled: !count, onClick: () => setVelocity(v) })),
    '-',
    { label: count > 1 ? t('删除 {n} 个音符', { n: count }) : t('删除音符'), icon: 'trash', danger: true, hint: '⌫', disabled: !count, onClick: () => deleteNotes() },
  ], { x: e.clientX, y: e.clientY });
}
function reconcileNotes() {
  if (drag || velDrag) return;
  if (queued && S.revision >= queued.revision) queued = null;
  local = queued?.list || null;
}
function commit(list, label, revision = S.revision) {
  const r = current(); if (!r) return;
  const project = S.path;
  // Only the previous write in this gesture sequence may advance our version.
  // An external edit during a drag must not be replaced by a stale note list.
  if (JSON.stringify(list) === JSON.stringify(queued?.list || r.notes)) {
    reconcileNotes(); renderInspector(); markDirty(); return;
  }
  const send = version => act.setNotes(r.id, list, label, { project, revision: version });
  const request = queued ? queued.request.then(result => send(result.revision)) : send(revision);
  const edit = { list, request, revision: Infinity };
  queued = edit; local = list; markDirty(); renderTitle(); renderInspector();
  request.then(result => {
    if (queued !== edit) return;
    edit.revision = result.revision;
    reconcileNotes(); onRegionChange(); markDirty();
  }, () => {
    if (queued !== edit) return;
    // Descendant edits depend on the rejected list and cannot be replayed safely.
    queued = null; cancelGesture(); local = null; S.sel.notes.clear(); renderInspector(); markDirty();
  });
}
export function deleteNotes() { const r = current(); if (!r || !S.sel.notes.size) return; const list = notes().filter((_, i) => !S.sel.notes.has(i)); S.sel.notes.clear(); commit(list.map((n) => ({ ...n })), t('删除音符')); }
export function selectAll() {
  const r = current();
  S.sel.notes = new Set(r ? notes().flatMap((n, i) => intersectsClip(n, r) ? [i] : []) : []);
  markDirty(); bus.emit('selection-notes', {});
}
export function setVelocity(v) { if (!Number.isFinite(v)) { renderInspector(); return; } previewVelocity(v); finishVelocity(); }
export function duplicateNotes() {
  const r = current(); if (!r || !S.sel.notes.size) return;
  const list = notes().map((n) => ({ ...n }));
  const sel = [...S.sel.notes].map((i) => list[i]);
  const start = Math.min(...sel.map((n) => n.at)), end = Math.max(...sel.map((n) => n.at + n.dur));
  const span = snapSec(end - start, S.ui.snap || 0.25) || end - start;
  const created = [];
  for (const n of sel) { if (n.at + span - r.offset >= r.dur) continue; created.push(list.length); list.push({ ...n, at: +(n.at + span).toFixed(6), dur: +Math.min(n.dur, r.dur - (n.at + span - r.offset)).toFixed(6) }); }
  S.sel.notes = new Set(created);
  commit(list, t('复制音符'));
}
export function nudgeNotes(dt, dk) {
  const r = current(); if (!r || !S.sel.notes.size) return;
  const list = notes().map((n) => ({ ...n }));
  const ids = [...S.sel.notes];
  const minAt = Math.min(...ids.map((i) => list[i].at - r.offset)), maxEnd = Math.max(...ids.map((i) => list[i].at - r.offset + list[i].dur));
  const d = clamp(dt, Math.min(0, -minAt), Math.max(0, r.dur - maxEnd));
  const minK = Math.min(...ids.map((i) => list[i].key)), maxK = Math.max(...ids.map((i) => list[i].key));
  const k = clamp(dk, -minK, 127 - maxK);
  if (!d && !k) return;
  for (const i of ids) { list[i].at = +(list[i].at + d).toFixed(6); list[i].key += k; }
  if (k) audition(list[ids[0]].key, list[ids[0]].velocity);
  commit(list, k ? t('移调') : t('移动音符'));
}
export function copyNotes() { const r = current(); if (!r || !S.sel.notes.size) return false; const list = notes(); const sel = [...S.sel.notes].map((i) => list[i]); const start = Math.min(...sel.map((n) => n.at)); S.clipboard = { kind: 'notes', notes: sel.map((n) => ({ ...n, at: n.at - start })) }; return true; }
export function pasteNotes() {
  const r = current(); if (!r || S.clipboard?.kind !== 'notes') return false;
  const at = clamp(snapSec(Math.max(0, S.position - r.at), S.ui.snap || 0.25), 0, r.dur - 0.02) + r.offset;
  const list = notes().map((n) => ({ ...n }));
  const created = [];
  for (const n of S.clipboard.notes) { if (n.at + at - r.offset >= r.dur) continue; created.push(list.length); list.push({ ...n, at: +(n.at + at).toFixed(6), dur: +Math.min(n.dur, r.dur - (n.at + at - r.offset)).toFixed(6) }); }
  S.sel.notes = new Set(created); commit(list, t('粘贴音符')); return true;
}
export function isActive() { return !!current() && root && root.offsetParent !== null; }

// ---- velocity strip ----
let velDrag = null;
function velocityPoints(list = notes()) {
  const r = current(), groups = new Map();
  const points = [];
  list.forEach((n, i) => {
    if (n.at < r.offset || n.at >= r.offset + r.dur) return;
    const at = n.at.toFixed(6), slot = groups.get(at) || 0; groups.set(at, slot + 1);
    // Fan simultaneous notes apart so each voice of a chord has a reachable handle.
    points.push({ index: i, x: tx(n.at - r.offset) + 5 + Math.min(slot, 6) * 8, y: velocityY(n.velocity, VEL_H) });
  });
  return points;
}
function onVelDown(e) {
  const r = current(); if (!r || e.button !== 0) return;
  const box = velCanvas.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top;
  if (px < KEY_W) return;
  e.preventDefault(); scroll.focus({ preventScroll: true });
  let best = null;
  for (const p of velocityPoints()) {
    const distance = Math.abs(px - p.x) + Math.abs(py - p.y) * 0.15;
    if (Math.abs(px - p.x) <= 9 && (!best || distance < best.distance)) best = { ...p, distance };
  }
  const base = notes().map(n => ({ ...n }));
  velCanvas.setPointerCapture(e.pointerId); local = base.map(n => ({ ...n }));
  if (best && !e.shiftKey) {
    if (!S.sel.notes.has(best.index)) S.sel.notes = new Set([best.index]);
    velDrag = { kind: 'handles', ids: selectedIds(), base, primary: best.index, regionId: r.id, revision: S.revision };
  } else velDrag = { kind: 'paint', base, lastX: px, lastY: py, touched: new Set(), regionId: r.id, revision: S.revision };
  applyVel(px, py); bus.emit('selection-notes', {});
}
function applyVel(px, py) {
  if (velDrag.kind === 'handles') {
    const v = velocityFromY(py, VEL_H), delta = v - velDrag.base[velDrag.primary].velocity;
    for (const i of velDrag.ids) local[i].velocity = clamp(velDrag.base[i].velocity + delta, 1, 127);
  } else {
    const x0 = Math.min(px, velDrag.lastX) - 7, x1 = Math.max(px, velDrag.lastX) + 7;
    for (const p of velocityPoints()) if (p.x >= x0 && p.x <= x1) {
      const ratio = px === velDrag.lastX ? 1 : clamp((p.x - velDrag.lastX) / (px - velDrag.lastX), 0, 1);
      local[p.index].velocity = velocityFromY(velDrag.lastY + (py - velDrag.lastY) * ratio, VEL_H);
      velDrag.touched.add(p.index);
    }
    S.sel.notes = new Set(velDrag.touched); velDrag.lastX = px; velDrag.lastY = py;
  }
  renderInspector(); markDirty();
}
function onVelMove(e) {
  const box = velCanvas.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top;
  if (velDrag) applyVel(px, py);
  else if (current()) velCanvas.style.cursor = velocityPoints().some(p => Math.abs(px - p.x) < 9) ? 'ns-resize' : 'crosshair';
}
function onVelUp() {
  if (!velDrag) return;
  const d = velDrag; velDrag = null;
  if (current()?.id !== d.regionId) { local = null; return; }
  if (JSON.stringify(local) !== JSON.stringify(d.base)) commit(local.map(n => ({ ...n })), t('调整力度'), d.revision);
  else { reconcileNotes(); markDirty(); }
}

// ---- painting ----
function paint() {
  if (dirty && root.offsetParent) { dirty = false; draw(); }
  requestAnimationFrame(paint);
}
function draw() {
  const ctx = canvas.getContext('2d'); const D = dpr();
  ctx.setTransform(D, 0, 0, D, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);
  const r = current();
  const vctx = velCanvas.getContext('2d'); vctx.setTransform(D, 0, 0, D, 0, 0); vctx.clearRect(0, 0, viewW, VEL_H);
  if (!r) { spacer.style.width = '0px'; spacer.style.height = '0px'; ctx.fillStyle = css('--ink-3'); ctx.font = '13px ' + css('--font'); ctx.textAlign = 'center'; ctx.fillText(t('在上方选择一个乐器片段，或双击乐器轨的空白处新建片段'), viewW / 2, viewH / 2); return; }
  spacer.style.width = (KEY_W + pps() * r.dur) + 'px'; spacer.style.height = (ROWS * ROW_H) + 'px';
  const b = beat(), P = pps();
  const top = scroll.scrollTop, firstKey = clamp(127 - Math.floor(top / ROW_H), 0, 127), lastKey = clamp(127 - Math.floor((top + viewH) / ROW_H), 0, 127);
  // rows
  for (let key = firstKey; key >= lastKey; key--) {
    const y = ky(key);
    ctx.fillStyle = isBlack(key) ? css('--pr-row-black') : css('--pr-row-white');
    ctx.fillRect(KEY_W, y, viewW - KEY_W, ROW_H);
    if (key === hoverKey) { ctx.fillStyle = css('--ink'); ctx.globalAlpha = 0.045; ctx.fillRect(KEY_W, y, viewW - KEY_W, ROW_H); ctx.globalAlpha = 1; }
    if (key % 12 === 0) { ctx.fillStyle = css('--line'); ctx.fillRect(KEY_W, y + ROW_H - 1, viewW - KEY_W, 1); }
  }
  // grid
  const beatsTotal = r.dur / b;
  const beatW = b * P;
  const sub = S.ui.snap && S.ui.snap < 1 && beatW * S.ui.snap > 9 ? S.ui.snap : beatW > 36 ? 1 : 4;
  ctx.beginPath();
  for (let i = 0; i <= beatsTotal / sub + 1; i++) {
    const t = i * sub * b; if (t > r.dur + 1e-9) break;
    const gx = Math.round(tx(t)) + 0.5; if (gx < KEY_W || gx > viewW) continue;
    ctx.moveTo(gx, 0); ctx.lineTo(gx, viewH);
  }
  ctx.strokeStyle = css('--grid-beat'); ctx.lineWidth = 1; ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i <= beatsTotal / 4 + 1; i++) { const t = i * 4 * b; if (t > r.dur + 1e-9) break; const gx = Math.round(tx(t)) + 0.5; if (gx < KEY_W || gx > viewW) continue; ctx.moveTo(gx, 0); ctx.lineTo(gx, viewH); }
  ctx.strokeStyle = css('--grid-bar'); ctx.stroke();
  const endX = tx(r.dur); if (endX < viewW) { ctx.fillStyle = css('--canvas-out'); ctx.fillRect(endX, 0, viewW - endX, viewH); }
  // notes
  const list = notes();
  const color = css('--midi');
  list.forEach((n, i) => {
    const at = n.at - r.offset; if (at + n.dur <= 0 || at >= r.dur) return;
    const nx = tx(Math.max(0, at)), nw = Math.max(4, (Math.min(r.dur, at + n.dur) - Math.max(0, at)) * P), ny = ky(n.key);
    if (nx + nw < KEY_W || nx > viewW || ny + ROW_H < 0 || ny > viewH) return;
    const selected = S.sel.notes.has(i);
    ctx.globalAlpha = 0.45 + (n.velocity / 127) * 0.55;
    ctx.fillStyle = color; roundRect(ctx, nx, ny + 1, nw, ROW_H - 2, 3); ctx.fill();
    ctx.globalAlpha = 1;
    if (selected) { ctx.strokeStyle = css('--ink'); ctx.lineWidth = 1.5; roundRect(ctx, nx + 0.75, ny + 1.75, nw - 1.5, ROW_H - 3.5, 3); ctx.stroke(); }
    else if (hover && hover.index === i) { ctx.strokeStyle = css('--ink-2'); ctx.lineWidth = 1; roundRect(ctx, nx + 0.5, ny + 1.5, nw - 1, ROW_H - 3, 3); ctx.stroke(); }
    if (selected || hover?.index === i) {
      ctx.fillStyle = css('--on-color'); ctx.globalAlpha = 0.8;
      if (nw > 20) ctx.fillRect(nx + 3, ny + 5, 2, ROW_H - 10);
      ctx.fillRect(nx + nw - 5, ny + 5, 2, ROW_H - 10); ctx.globalAlpha = 1;
    }
    if (nw > 42) { ctx.fillStyle = css('--on-color'); ctx.font = '9px ' + css('--font-mono'); ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText(noteName(n.key), nx + 4, ny + ROW_H / 2 + 0.5); }
  });
  // Draw every visible onset, even when its pitch is outside the vertical piano viewport.
  vctx.strokeStyle = css('--line'); vctx.lineWidth = 1;
  for (const value of [32, 64, 96, 127]) { const y = velocityY(value, VEL_H); vctx.beginPath(); vctx.moveTo(KEY_W, y); vctx.lineTo(viewW, y); vctx.stroke(); }
  velocityPoints(list).forEach(p => {
    const n = list[p.index], selected = S.sel.notes.has(p.index);
    if (p.x < KEY_W || p.x > viewW || n.at < r.offset || n.at >= r.offset + r.dur) return;
    vctx.fillStyle = color; vctx.globalAlpha = selected ? 1 : 0.55;
    roundRect(vctx, p.x - 3, p.y, 6, Math.max(2, VEL_H - 8 - p.y), 2); vctx.fill(); vctx.globalAlpha = 1;
    vctx.fillStyle = selected ? css('--ink') : color; vctx.beginPath(); vctx.arc(p.x, p.y, selected ? 4.5 : 3, 0, Math.PI * 2); vctx.fill();
    if (selected && S.sel.notes.size <= 8) { vctx.font = '10px ' + css('--font-mono'); vctx.textAlign = 'center'; vctx.fillText(String(n.velocity), p.x, Math.max(10, p.y - 8)); }
  });
  // band
  if (drag && drag.kind === 'band' && drag.cur) { ctx.fillStyle = css('--accent'); ctx.globalAlpha = 0.12; const x0 = Math.min(drag.startX, drag.cur.px), y0 = Math.min(drag.startY, drag.cur.py); ctx.fillRect(x0, y0, Math.abs(drag.cur.px - drag.startX), Math.abs(drag.cur.py - drag.startY)); ctx.globalAlpha = 1; ctx.strokeStyle = css('--accent'); ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.abs(drag.cur.px - drag.startX), Math.abs(drag.cur.py - drag.startY)); }
  // playhead
  if (S.position >= r.at && S.position <= r.at + r.dur) { const px = Math.round(tx(S.position - r.at)) + 0.5; if (px >= KEY_W) { ctx.strokeStyle = css('--playhead'); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, viewH); ctx.stroke(); } }
  // keys column
  ctx.fillStyle = css('--panel'); ctx.fillRect(0, 0, KEY_W, viewH);
  for (let key = firstKey; key >= lastKey; key--) {
    const y = ky(key); const black = isBlack(key);
    ctx.fillStyle = (drag?.kind === 'keys' && drag.key === key) || liveKeys.has(key) ? color : key === hoverKey ? (black ? css('--ink-2') : css('--panel-3')) : black ? css('--key-black') : css('--key-white');
    ctx.fillRect(0, y, KEY_W - 1, ROW_H - 1);
    if (key % 12 === 0) { ctx.fillStyle = css('--ink-2'); ctx.font = '9px ' + css('--font-mono'); ctx.textBaseline = 'middle'; ctx.textAlign = 'right'; ctx.fillText(noteName(key), KEY_W - 6, y + ROW_H / 2); ctx.textAlign = 'left'; }
  }
  ctx.fillStyle = css('--line'); ctx.fillRect(KEY_W - 1, 0, 1, viewH);
  // The key gutter stays separate from editable velocity handles.
  vctx.fillStyle = css('--panel-2'); vctx.fillRect(0, 0, KEY_W - 1, VEL_H);
  vctx.fillStyle = css('--line'); vctx.fillRect(KEY_W - 1, 0, 1, VEL_H);
  if (drag && drag.info) { ctx.fillStyle = css('--ink'); ctx.font = '11px ' + css('--font-mono'); const w = ctx.measureText(drag.info).width + 12; roundRect(ctx, KEY_W + 8, 8, w, 20, 4); ctx.fill(); ctx.fillStyle = css('--panel'); ctx.textBaseline = 'middle'; ctx.fillText(drag.info, KEY_W + 14, 18); }
}
function roundRect(ctx, x, y, w, hh, rad) { rad = Math.min(rad, w / 2, hh / 2); ctx.beginPath(); ctx.moveTo(x + rad, y); ctx.arcTo(x + w, y, x + w, y + hh, rad); ctx.arcTo(x + w, y + hh, x, y + hh, rad); ctx.arcTo(x, y + hh, x, y, rad); ctx.arcTo(x, y, x + w, y, rad); ctx.closePath(); }
