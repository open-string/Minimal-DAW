// Musical typing (⌘K): play the selected instrument track from the computer keyboard, GarageBand layout.
import { S, bus, noteName, isBlack, clamp, save } from './state.js';
import { h, btn } from './ui.js';
import { icon } from './icons.js';
import { liveNoteOn, liveNoteOff, liveSustain, liveAllOff, liveTarget } from './live.js';
import { engine } from './audio.js';
import { t } from './i18n.js';

const KEYS = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17 };
const LABELS = { KeyA: 'A', KeyW: 'W', KeyS: 'S', KeyE: 'E', KeyD: 'D', KeyF: 'F', KeyT: 'T', KeyG: 'G', KeyY: 'Y', KeyH: 'H', KeyU: 'U', KeyJ: 'J', KeyK: 'K', KeyO: 'O', KeyL: 'L', KeyP: 'P', Semicolon: ';', Quote: "'" };
let panel = null, octave = 3, velocity = 96, down = new Map(), keyEls = new Map(), mouseKey = null, title, velEl, octEl;
const base = () => (octave + 1) * 12;
export function isMusicalKeyboardOpen() { return !!panel; }
export function toggleMusicalKeyboard() { if (panel) closeMusicalKeyboard(); else openMusicalKeyboard(); }
export function closeMusicalKeyboard() { if (!panel) return; onBlur(); panel.remove(); panel = null; document.removeEventListener('keydown', onKeyDown, true); document.removeEventListener('keyup', onKeyUp, true); window.removeEventListener('blur', onBlur); bus.emit('keyboard', { open: false }); bus.emit('keyboard-piano', false); }
export function openMusicalKeyboard() {
  if (panel) return;
  octave = clamp(S.settings?.keyboardOctave ?? 3, 0, 7);
  engine.ensure();
  title = h('span', { class: 'mk-target' });
  octEl = h('span', { class: 'mk-value' });
  velEl = h('span', { class: 'mk-value' });
  const head = h('div', { class: 'mk-head' },
    h('span', { class: 'mk-title', html: `${icon('keys', 14)} ${t('音乐键盘')}` }), title, h('div', { class: 'grow' }),
    h('span', { class: 'mk-stat' }, t('八度 '), btn(t('降八度'), { icon: 'minus', iconOnly: true, cls: 'btn-ghost btn-xs', tip: t('降八度 · Z'), onClick: () => setOctave(octave - 1) }), octEl, btn(t('升八度'), { icon: 'plus', iconOnly: true, cls: 'btn-ghost btn-xs', tip: t('升八度 · X'), onClick: () => setOctave(octave + 1) })),
    h('span', { class: 'mk-stat' }, t('力度 '), btn(t('减弱'), { icon: 'minus', iconOnly: true, cls: 'btn-ghost btn-xs', tip: t('力度减 · C'), onClick: () => setVelocity(velocity - 16) }), velEl, btn(t('增强'), { icon: 'plus', iconOnly: true, cls: 'btn-ghost btn-xs', tip: t('力度加 · V'), onClick: () => setVelocity(velocity + 16) })),
    btn(t('关闭'), { icon: 'close', iconOnly: true, cls: 'btn-ghost', tip: t('关闭 · Esc 或 ⌘K'), onClick: closeMusicalKeyboard }));
  const keys = h('div', { class: 'mk-keys' });
  keyEls.clear();
  const whites = Object.entries(KEYS).filter(([, off]) => !isBlack(off));
  const blacks = Object.entries(KEYS).filter(([, off]) => isBlack(off));
  whites.forEach(([code, off], i) => { const el = h('div', { class: 'mk-key mk-white', role: 'button', 'aria-pressed': 'false', dataset: { code, off }, style: { left: `${i * 40}px` } }, h('span', { class: 'mk-note' }, ''), h('span', { class: 'mk-label' }, LABELS[code])); keys.append(el); keyEls.set(off, el); });
  blacks.forEach(([code, off]) => { const whiteIndex = whites.findIndex(([, w]) => w > off); const el = h('div', { class: 'mk-key mk-black', role: 'button', 'aria-pressed': 'false', dataset: { code, off }, style: { left: `${whiteIndex * 40 - 13}px` } }, h('span', { class: 'mk-label' }, LABELS[code])); keys.append(el); keyEls.set(off, el); });
  keys.style.width = `${whites.length * 40}px`;
  keys.addEventListener('pointerdown', (e) => { const k = e.target.closest('.mk-key'); if (!k) return; e.preventDefault(); keys.setPointerCapture(e.pointerId); pressMouse(Number(k.dataset.off)); });
  keys.addEventListener('pointermove', (e) => { if (mouseKey === null) return; const k = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.mk-key'); if (k && Number(k.dataset.off) !== mouseKey) pressMouse(Number(k.dataset.off)); });
  keys.addEventListener('pointerup', releaseMouse); keys.addEventListener('pointercancel', releaseMouse);
  const foot = h('div', { class: 'mk-foot' }, h('span', {}, t('A–L 白键 · W E T Y U O P 黑键 · Z / X 八度 · C / V 力度 · Tab 延音 · 选中乐器轨后按 R 录音')));
  panel = h('div', { class: 'mk-panel', role: 'dialog', 'aria-label': t('音乐键盘') }, head, keys, foot);
  document.body.append(panel);
  let drag = null;
  head.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; drag = { x: e.clientX - panel.offsetLeft, y: e.clientY - panel.offsetTop }; head.setPointerCapture(e.pointerId); });
  head.addEventListener('pointermove', (e) => { if (!drag) return; panel.style.left = `${e.clientX - drag.x}px`; panel.style.top = `${e.clientY - drag.y}px`; panel.style.bottom = 'auto'; panel.style.transform = 'none'; });
  head.addEventListener('pointerup', () => { drag = null; });
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);
  render();
  bus.emit('keyboard', { open: true }); bus.emit('keyboard-piano', true);
}
function setOctave(o) { onBlur(); octave = clamp(o, 0, 7); save('settings', { ...S.settings, keyboardOctave: octave }); S.settings.keyboardOctave = octave; render(); }
function setVelocity(v) { velocity = clamp(Math.round(v), 16, 127); render(); }
function render() {
  if (!panel) return;
  const tg = liveTarget();
  title.textContent = tg.lane ? t('演奏 {name}', { name: tg.label }) : tg.label;
  octEl.textContent = `C${octave}`; velEl.textContent = String(velocity);
  for (const [off, el] of keyEls) { const key = base() + off; el.querySelector('.mk-note') && (el.querySelector('.mk-note').textContent = off % 12 === 0 ? noteName(key) : ''); el.title = noteName(key); }
}
function pressMouse(off) { releaseMouse(); mouseKey = off; noteOn(off); }
function releaseMouse() { if (mouseKey === null) return; noteOff(mouseKey); mouseKey = null; }
function noteOn(off) { const key = base() + off; if (key > 127) return; liveNoteOn(key, velocity); const el = keyEls.get(off); if (el) { el.classList.add('is-on'); el.setAttribute('aria-pressed', 'true'); } }
function noteOff(off) { const key = base() + off; liveNoteOff(key); const el = keyEls.get(off); if (el) { el.classList.remove('is-on'); el.setAttribute('aria-pressed', 'false'); } }
function onBlur() {
  liveAllOff(); down.clear(); mouseKey = null;
  for (const el of keyEls.values()) { el.classList.remove('is-on'); el.setAttribute('aria-pressed', 'false'); }
}
function onKeyDown(e) {
  if (!panel) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || document.querySelector('.overlay,.menu')) return;
  const a = document.activeElement; if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
  if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMusicalKeyboard(); return; }
  // Transport keys keep working while performing: Space, Enter, R (record) and the arrows pass through.
  if (e.code === 'Space' || e.code === 'Enter' || e.code === 'KeyR' || e.code.startsWith('Arrow') || e.key === '?') return;
  e.preventDefault(); e.stopPropagation();
  if (e.repeat) return;
  if (e.code in KEYS) { const off = KEYS[e.code]; if (down.has(e.code)) return; down.set(e.code, off); noteOn(off); return; }
  if (e.code === 'KeyZ') setOctave(octave - 1);
  else if (e.code === 'KeyX') setOctave(octave + 1);
  else if (e.code === 'KeyC') setVelocity(velocity - 16);
  else if (e.code === 'KeyV') setVelocity(velocity + 16);
  else if (e.code === 'Tab') liveSustain(true);
}
function onKeyUp(e) {
  if (!panel) return;
  if (e.code === 'Tab') { liveSustain(false); e.preventDefault(); return; }
  if (down.has(e.code)) { const off = down.get(e.code); down.delete(e.code); noteOff(off); e.preventDefault(); e.stopPropagation(); }
}
bus.on('selection', () => render());
bus.on('state', () => render());
