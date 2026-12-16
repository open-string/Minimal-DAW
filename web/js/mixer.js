// Mixer: one channel strip per track plus the master strip.
import { S, bus, lanes, lane, fmtDb, fmtPan, laneKind } from './state.js';
import { act } from './api.js';
import { h, btn, knob, slider, meterBar } from './ui.js';
import { icon } from './icons.js';
import { selectLane, laneColor } from './timeline.js';
import { exportDialog } from './dialogs.js';
import { t } from './i18n.js';

let root, strips = new Map(), master;
export function initMixer(el) {
  root = el; root.innerHTML = '';
  bus.on('state', render); bus.on('mix', () => render(false)); bus.on('selection', () => render(false)); bus.on('theme', () => render(false));
  bus.on('meters', (m) => { for (const [id, s] of strips) s.meter.set(m.lanes[id] || 0); if (master) { master.meterL.set(m.master[0]); master.meterR.set(m.master[1]); } });
  render();
}
function render() {
  if (!S.project) { root.innerHTML = ''; strips.clear(); master = null; return; }
  const seen = new Set();
  for (const l of lanes()) {
    seen.add(l.id);
    let s = strips.get(l.id);
    if (!s) { s = strip(l); strips.set(l.id, s); }
    s.update(l);
  }
  for (const [id, s] of strips) if (!seen.has(id)) { s.el.remove(); strips.delete(id); }
  if (!master) master = masterStrip();
  master.update();
  const order = [...lanes().map((l) => strips.get(l.id).el), master.el];
  order.forEach((el, i) => { if (root.children[i] !== el) root.insertBefore(el, root.children[i] || null); });
}
function strip(l0) {
  const id = l0.id;
  const color = h('div', { class: 'strip-color' });
  const name = h('div', { class: 'strip-name' });
  const kind = h('div', { class: 'strip-kind' });
  const pan = knob({ value: l0.pan, min: -1, max: 1, reset: 0, label: t('声像'), size: 34, format: fmtPan, onChange: (v) => act.setLane(id, { pan: v }, t('声像'), { live: true }), onCommit: (v) => act.setLane(id, { pan: v }, t('声像')) });
  const fader = slider({ value: l0.gain, min: -60, max: 12, step: 0.1, label: t('音量'), reset: 0, cls: 'fader', onChange: (v) => { act.setLane(id, { gain: v }, t('音量'), { live: true }); db.textContent = fmtDb(v); }, onCommit: (v) => act.setLane(id, { gain: v }, t('音量')) });
  const meter = meterBar(true);
  const db = h('div', { class: 'strip-db' });
  const mute = h('button', { class: 'lane-btn lane-mute', type: 'button', title: t('静音') }, 'M');
  const solo = h('button', { class: 'lane-btn lane-solo', type: 'button', title: t('独奏') }, 'S');
  mute.addEventListener('click', () => { const l = lane(id); act.setLane(id, { muted: !l.muted }, l.muted ? t('取消静音') : t('静音')); });
  solo.addEventListener('click', () => { const l = lane(id); act.setLane(id, { solo: !l.solo }, l.solo ? t('取消独奏') : t('独奏')); });
  const el = h('div', { class: 'strip', dataset: { lane: id }, onclick: (e) => { if (!e.target.closest('button,input,.knob')) selectLane(id); } }, color, name, kind, h('div', { class: 'strip-pan' }, pan.el, h('div', { class: 'strip-pan-label' }, t('声像'))), h('div', { class: 'strip-fader' }, h('div', { class: 'fader-wrap' }, fader), meter.el), db, h('div', { class: 'strip-btns' }, mute, solo));
  return { el, meter, update(l) { color.style.background = laneColor(l.type); name.textContent = l.name; name.title = l.name; kind.innerHTML = `${icon(l.type === 'midi' ? 'keys' : l.type === 'video' ? 'film' : 'wave', 12)} ${laneKind(l.type)}`; pan.set(l.pan); if (document.activeElement !== fader) fader.value = l.gain; db.textContent = fmtDb(l.gain); mute.classList.toggle('is-on', !!l.muted); solo.classList.toggle('is-on', !!l.solo); el.classList.toggle('is-selected', S.sel.lane === l.id && S.ui.deckTarget !== 'master'); } };
}
function masterStrip() {
  const fader = slider({ value: -3, min: -60, max: 6, step: 0.1, label: t('主输出音量'), reset: -3, cls: 'fader', onChange: (v) => { act.setMaster({ gain: v }, t('主输出音量'), { live: true }); db.textContent = fmtDb(v); }, onCommit: (v) => act.setMaster({ gain: v }, t('主输出音量')) });
  const meterL = meterBar(true), meterR = meterBar(true);
  const db = h('div', { class: 'strip-db' });
  const el = h('div', { class: 'strip strip-master', onclick: (e) => { if (!e.target.closest('button,input,.knob')) { S.ui.deckTarget = 'master'; bus.emit('selection', {}); } } }, h('div', { class: 'strip-color', style: { background: 'var(--ink)' } }), h('div', { class: 'strip-name' }, t('主输出')), h('div', { class: 'strip-kind', html: `${icon('speaker', 12)} ${t('立体声')}` }), h('div', { class: 'strip-pan strip-pan-empty' }), h('div', { class: 'strip-fader' }, h('div', { class: 'fader-wrap' }, fader), meterL.el, meterR.el), db, h('div', { class: 'strip-btns' }, btn(t('导出'), { icon: 'export', onClick: () => exportDialog(), cls: 'btn-soft btn-sm' })));
  return { el, meterL, meterR, update() { const g = S.project.master.gain; if (document.activeElement !== fader) fader.value = g; db.textContent = fmtDb(g); el.classList.toggle('is-selected', S.ui.deckTarget === 'master'); } };
}
