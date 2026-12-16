// DOM helpers, context menus, dialogs, toasts and the knob control.
import { icon } from './icons.js';
import { S, bus, clamp } from './state.js';
import { t, serverText } from './i18n.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string' && k !== 'value') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) { if (c === null || c === undefined || c === false) continue; el.append(c instanceof Node ? c : document.createTextNode(String(c))); }
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function btn(label, { icon: ic, tip, cls = '', onClick, active, disabled, id, iconOnly, kind } = {}) {
  const el = h('button', { class: `btn ${cls} ${active ? 'is-active' : ''} ${kind ? 'btn-' + kind : ''}`, type: 'button', title: tip || (iconOnly ? label : undefined), 'aria-label': iconOnly ? label : undefined, 'aria-pressed': active === undefined ? undefined : String(!!active), disabled: !!disabled, id, onclick: onClick });
  if (ic) el.insertAdjacentHTML('beforeend', icon(ic));
  if (!iconOnly) el.append(h('span', {}, label));
  return el;
}
export function iconEl(name, size) { const t = document.createElement('template'); t.innerHTML = icon(name, size); return t.content.firstChild; }

// ---------- menus ----------
// A menu is a stack: the root and any open submenus. Items may carry `children` (a second level
// that opens beside the row on hover, click or →), `title` rows label groups, and every level
// scrolls when it is taller than the window.
let openMenus = [];
let subTimer = 0;
export function closeMenu() { clearTimeout(subTimer); for (const m of openMenus.splice(0)) m.remove(); }
function closeFrom(level) { clearTimeout(subTimer); while (openMenus.length > level) openMenus.pop().remove(); }
function place(el, { x, y, anchor, align = 'left', beside = null }) {
  const W = window.innerWidth, H = window.innerHeight;
  el.style.maxHeight = Math.max(160, H - 16) + 'px';
  let left = x, top = y;
  if (beside) { const r = beside.getBoundingClientRect(); left = r.right + 2; top = r.top - 5; if (left + el.offsetWidth > W - 8) left = Math.max(8, r.left - el.offsetWidth - 2); }
  else if (anchor) { const r = anchor.getBoundingClientRect(); left = align === 'right' ? r.right - el.offsetWidth : r.left; top = r.bottom + 4; }
  if (left + el.offsetWidth > W - 8) left = Math.max(8, W - el.offsetWidth - 8);
  if (top + el.offsetHeight > H - 8) top = Math.max(8, (anchor && !beside ? anchor.getBoundingClientRect().top - el.offsetHeight - 4 : H - el.offsetHeight - 8));
  if (anchor && !beside && top < 8) top = 8;
  el.style.left = left + 'px'; el.style.top = top + 'px';
}
function focusItem(el, dir, from) {
  const items = [...el.querySelectorAll('.menu-item:not([disabled])')];
  if (!items.length) return;
  const i = items.indexOf(from);
  const next = i < 0 ? (dir > 0 ? items[0] : items[items.length - 1]) : items[(i + dir + items.length) % items.length];
  next.focus(); next.scrollIntoView({ block: 'nearest' });
}
function build(items, level) {
  const el = h('div', { class: `menu ${level ? 'menu-sub' : ''}`, role: 'menu', dataset: { level } });
  for (const it of items) {
    if (!it) continue;
    if (it === '-' || it.sep) { el.append(h('div', { class: 'menu-sep' })); continue; }
    if (it.title) { el.append(h('div', { class: 'menu-title' }, it.title)); continue; }
    const sub = Array.isArray(it.children) && it.children.length > 0;
    const row = h('button', { class: `menu-item ${it.danger ? 'danger' : ''} ${it.checked ? 'checked' : ''} ${sub ? 'has-sub' : ''}`, role: 'menuitem', 'aria-haspopup': sub ? 'menu' : undefined, disabled: !!it.disabled, type: 'button', title: it.tip },
      h('span', { class: 'menu-check', html: it.checked ? icon('check', 14) : '' }), it.icon ? h('span', { class: 'menu-ic', html: icon(it.icon, 15) }) : null, h('span', { class: 'menu-label' }, it.label), it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null, sub ? h('span', { class: 'menu-arrow', html: icon('chevron', 13) }) : null);
    if (sub) {
      const open = () => { if (row.classList.contains('is-open')) return; closeFrom(level + 1); for (const r of el.querySelectorAll('.is-open')) r.classList.remove('is-open'); row.classList.add('is-open'); const child = build(it.children, level + 1); document.body.append(child); place(child, { beside: row }); openMenus.push(child); return child; };
      row.addEventListener('click', (e) => { e.stopPropagation(); const child = open(); child?.querySelector('.menu-item:not([disabled])')?.focus(); });
      row.addEventListener('pointerenter', () => { clearTimeout(subTimer); subTimer = setTimeout(open, 120); });
      row.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); const child = open(); child?.querySelector('.menu-item:not([disabled])')?.focus(); } });
    } else {
      row.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); it.onClick?.(e); });
      row.addEventListener('pointerenter', () => { clearTimeout(subTimer); subTimer = setTimeout(() => { closeFrom(level + 1); for (const r of el.querySelectorAll('.is-open')) r.classList.remove('is-open'); }, 350); });
    }
    el.append(row);
  }
  el.addEventListener('pointerenter', () => clearTimeout(subTimer));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); focusItem(el, 1, e.target); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusItem(el, -1, e.target); }
    else if (e.key === 'ArrowLeft' && level > 0) { e.preventDefault(); e.stopPropagation(); const parent = openMenus[level - 1]; closeFrom(level); parent?.querySelector('.is-open')?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
  });
  return el;
}
export function menu(items, { x, y, anchor, align = 'left' } = {}) {
  closeMenu();
  const el = build(items, 0);
  document.body.append(el);
  place(el, { x, y, anchor, align });
  openMenus = [el];
  setTimeout(() => { document.addEventListener('pointerdown', onDoc, { once: true, capture: true }); }, 0);
  function onDoc(e) { if (!openMenus.length) return; if (!openMenus.some((m) => m.contains(e.target))) closeMenu(); else document.addEventListener('pointerdown', onDoc, { once: true, capture: true }); }
  el.querySelector('button:not([disabled])')?.focus();
  return el;
}

// ---------- dialogs ----------
export function dialog({ title, body, actions = [], width = 440, onClose, cls = '' }) {
  const overlay = h('div', { class: 'overlay' });
  const box = h('div', { class: `dialog ${cls}`, role: 'dialog', 'aria-modal': 'true', style: { width: width + 'px' } });
  const head = h('div', { class: 'dialog-head' }, h('h2', {}, title), btn(t('关闭'), { icon: 'close', iconOnly: true, cls: 'btn-ghost', onClick: close }));
  const content = h('div', { class: 'dialog-body' });
  if (typeof body === 'function') body(content, close); else if (body) content.append(body);
  const foot = h('div', { class: 'dialog-foot' });
  for (const a of actions) foot.append(btn(a.label, { kind: a.primary ? 'primary' : a.danger ? 'danger' : undefined, onClick: async () => { const r = await a.onClick?.(close); if (r !== false && !a.keep) close(); } }));
  box.append(head, content); if (actions.length) box.append(foot);
  overlay.append(box);
  document.body.append(overlay);
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
  setTimeout(() => { (content.querySelector('input,select,textarea,button') || box).focus?.(); }, 20);
  function close() { if (!overlay.isConnected) return; overlay.remove(); document.removeEventListener('keydown', onKey, true); onClose?.(); }
  return { close, box, content };
}
export function confirm({ title, text, ok = t('确定'), danger = false, cancel = t('取消') }) {
  return new Promise((resolve) => {
    dialog({ title, body: h('p', { class: 'dialog-text' }, text), actions: [{ label: cancel, onClick: () => resolve(false) }, { label: ok, primary: !danger, danger, onClick: () => resolve(true) }], onClose: () => resolve(false) });
  });
}
export function promptText({ title, label, value = '', placeholder = '', ok = t('确定') }) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', type: 'text', value, placeholder });
    const d = dialog({ title, body: h('label', { class: 'field' }, h('span', {}, label), input), actions: [{ label: t('取消'), onClick: () => resolve(null) }, { label: ok, primary: true, onClick: () => resolve(input.value) }], onClose: () => resolve(null) });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { resolve(input.value); d.close(); } });
    input.select();
  });
}

// ---------- toasts ----------
export function toast(kind, text, detail, { ms } = {}) {
  const root = document.getElementById('toasts');
  const el = h('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, h('span', { class: 'toast-ic', html: icon(kind === 'error' ? 'warning' : kind === 'ok' ? 'check' : 'info', 16) }), h('div', { class: 'toast-body' }, h('div', { class: 'toast-text' }, text), detail ? h('div', { class: 'toast-detail' }, detail) : null), btn(t('关闭'), { icon: 'close', iconOnly: true, cls: 'btn-ghost', onClick: () => el.remove() }));
  root.append(el);
  const life = ms ?? (kind === 'error' ? 9000 : 3500);
  setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 250); }, life);
  return el;
}
bus.on('toast', (d) => toast(d.kind || 'info', serverText(d.text, d.args), serverText(d.detail)));

// ---------- knob ----------
/** Rotary knob: drag vertically, shift for fine, double-click resets, arrow keys, ARIA slider. */
export function knob({ value, min = 0, max = 1, reset = 0, label, format = (v) => v.toFixed(2), size = 40, onChange, onCommit, color }) {
  const el = h('div', { class: 'knob', tabindex: 0, role: 'slider', 'aria-label': label, 'aria-valuemin': min, 'aria-valuemax': max, style: { width: size + 'px', height: size + 'px' }, title: t('{label} · 上下拖动调节，Shift 精调，双击复位', { label }) });
  const svg = h('div', { class: 'knob-face' });
  el.append(svg);
  let current = value;
  const frac = () => clamp((current - min) / (max - min), 0, 1);
  function render() {
    const f = frac(), a0 = -135, a1 = -135 + f * 270;
    const r = size / 2 - 3, c = size / 2;
    const arc = (from, to) => { const s = ((from - 90) * Math.PI) / 180, e = ((to - 90) * Math.PI) / 180; const large = to - from > 180 ? 1 : 0; return `M ${c + r * Math.cos(s)} ${c + r * Math.sin(s)} A ${r} ${r} 0 ${large} 1 ${c + r * Math.cos(e)} ${c + r * Math.sin(e)}`; };
    const zero = clamp((reset - min) / (max - min), 0, 1) * 270 - 135;
    const from = Math.min(zero, a1), to = Math.max(zero, a1);
    const p = ((a1 - 90) * Math.PI) / 180;
    svg.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><path d="${arc(a0, 135)}" class="knob-track"/><path d="${to - from > 0.5 ? arc(from, to) : ''}" class="knob-arc" style="${color ? 'stroke:' + color : ''}"/><circle cx="${c}" cy="${c}" r="${r - 5}" class="knob-cap"/><line x1="${c + (r - 11) * Math.cos(p)}" y1="${c + (r - 11) * Math.sin(p)}" x2="${c + (r - 6) * Math.cos(p)}" y2="${c + (r - 6) * Math.sin(p)}" class="knob-pointer" style="${color ? 'stroke:' + color : ''}"/></svg>`;
    el.setAttribute('aria-valuenow', current.toFixed(3)); el.setAttribute('aria-valuetext', format(current));
  }
  function set(v, commit) { current = clamp(v, min, max); render(); onChange?.(current); if (commit) onCommit?.(current); }
  let start = null;
  el.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; e.preventDefault(); el.setPointerCapture(e.pointerId); start = { y: e.clientY, v: current }; el.classList.add('dragging'); });
  el.addEventListener('pointermove', (e) => { if (!start) return; const fine = e.shiftKey ? 0.2 : 1; set(start.v + (start.y - e.clientY) / 160 * (max - min) * fine); });
  el.addEventListener('pointerup', (e) => { if (!start) return; start = null; el.classList.remove('dragging'); set(current, true); });
  el.addEventListener('dblclick', () => set(reset, true));
  el.addEventListener('keydown', (e) => { const step = (max - min) / (e.shiftKey ? 200 : 50); if (['ArrowUp', 'ArrowRight'].includes(e.key)) { set(current + step, true); e.preventDefault(); } else if (['ArrowDown', 'ArrowLeft'].includes(e.key)) { set(current - step, true); e.preventDefault(); } else if (e.key === 'Home' || e.key === 'End') { set(e.key === 'Home' ? min : max, true); e.preventDefault(); } });
  el.addEventListener('wheel', (e) => { e.preventDefault(); set(current - Math.sign(e.deltaY) * (max - min) / (e.shiftKey ? 400 : 100), true); }, { passive: false });
  render();
  return { el, set: (v) => { current = clamp(v, min, max); render(); }, get value() { return current; } };
}
/** Horizontal slider with live label; commit on release. */
export function slider({ value, min, max, step = 0.01, label, format, onChange, onCommit, reset, cls = '' }) {
  const input = h('input', { class: `range ${cls}`, type: 'range', min, max, step, value, 'aria-label': label, title: label + (reset !== undefined ? t(' · 双击复位') : '') });
  input.addEventListener('input', () => onChange?.(Number(input.value)));
  input.addEventListener('change', () => onCommit?.(Number(input.value)));
  if (reset !== undefined) input.addEventListener('dblclick', () => { input.value = reset; onChange?.(reset); onCommit?.(reset); });
  input.addEventListener('keydown', (e) => e.stopPropagation());
  return input;
}
export function numberField({ value, min, max, step = 1, label, unit, format, parse, onCommit, width = 80 }) {
  const input = h('input', { class: 'input input-num', type: 'text', value: format ? format(value) : String(value), 'aria-label': label, style: { width: width + 'px' }, inputmode: 'decimal' });
  const commit = () => { let v = parse ? parse(input.value) : Number(input.value); if (!Number.isFinite(v)) { input.value = format ? format(value) : String(value); return; } if (min !== undefined) v = Math.max(min, v); if (max !== undefined) v = Math.min(max, v); onCommit(v); };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { commit(); input.blur(); } if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const cur = parse ? parse(input.value) : Number(input.value); if (Number.isFinite(cur)) { input.value = format ? format(cur + (e.key === 'ArrowUp' ? step : -step)) : String(cur + (e.key === 'ArrowUp' ? step : -step)); commit(); } } });
  input.addEventListener('focus', () => input.select());
  const wrap = h('label', { class: 'field field-num' }, h('span', { class: 'field-label' }, label), h('span', { class: 'field-input' }, input, unit ? h('span', { class: 'unit' }, unit) : null));
  return wrap;
}
export function segmented(options, value, onChange, { cls = '' } = {}) {
  const el = h('div', { class: `seg ${cls}`, role: 'tablist' });
  const render = (v) => { el.innerHTML = ''; for (const o of options) el.append(h('button', { type: 'button', role: 'tab', class: `seg-item ${o.value === v ? 'is-active' : ''}`, 'aria-selected': String(o.value === v), title: o.tip, onclick: () => onChange(o.value) }, o.icon ? h('span', { html: icon(o.icon, 14) }) : null, o.label)); };
  render(value);
  return { el, set: render };
}
export function meterBar(vertical = false) {
  const el = h('div', { class: `meter ${vertical ? 'meter-v' : 'meter-h'}` }, h('div', { class: 'meter-fill' }), h('div', { class: 'meter-peak' }));
  let hold = 0, holdAt = 0;
  return { el, set(peak) { const level = clamp((20 * Math.log10(Math.max(peak, 0.001)) + 60) / 60, 0, 1); const fill = el.firstChild; fill.style[vertical ? 'height' : 'width'] = (level * 100).toFixed(1) + '%'; fill.classList.toggle('clip', peak >= 1); const now = performance.now(); if (level >= hold || now - holdAt > 900) { hold = level; holdAt = now; } el.lastChild.style[vertical ? 'bottom' : 'left'] = (hold * 100).toFixed(1) + '%'; } };
}
export function tip(text) { return text; }
export function fileDropHint() { return ''; }
