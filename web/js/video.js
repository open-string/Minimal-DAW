// Video preview, a window docked in the editor area (deck.js): the clip under the playhead on the
// topmost video track plays muted in sync with the Web Audio clock (its sound is a normal audio clip
// in the mix). Between clips the next clip's first frame waits, after the last clip the last frame
// holds. The frame keeps the chosen aspect ratio (auto = the video's own) inside whatever size the
// window has.
import { S, bus, videoRegions, fmtTime, save } from './state.js';
import { h, btn } from './ui.js';
import { icon } from './icons.js';
import { engine } from './audio.js';
import { importDialog } from './dialogs.js';
import { t } from './i18n.js';

export const RATIOS = [{ value: 'auto', label: t('自动（跟随视频）') }, { value: '16:9', label: t('16:9 横屏') }, { value: '9:16', label: t('9:16 竖屏') }, { value: '4:3', label: '4:3' }, { value: '1:1', label: t('1:1 方形') }, { value: '21:9', label: t('21:9 宽银幕') }, { value: '2.39:1', label: t('2.39:1 影院') }];
let root, stage, frame, video, empty, nameEl, timeEl, ratioSel, fitBtn, current = null, lastSeek = 0, ready = false, intrinsic = 16 / 9;
export function initVideo(el) {
  root = el;
  video = h('video', { class: 'lib-video-el', muted: true, playsinline: true, preload: 'auto', disablepictureinpicture: true, 'aria-label': t('视频预览') });
  video.muted = true; video.defaultMuted = true;
  video.addEventListener('loadedmetadata', () => { ready = true; intrinsic = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9; fit(); sync(S.position, true); });
  video.addEventListener('error', () => { nameEl.textContent = t('{name} · 浏览器无法解码这个文件（导出不受影响）', { name: current?.name || t('视频') }); });
  frame = h('div', { class: 'lib-frame' }, video);
  empty = h('div', { class: 'lib-preview-empty' }, h('span', { html: icon('film', 30) }), h('p', {}, t('还没有视频片段')), h('p', { class: 'hint' }, t('把 mp4 / mov 拖到时间线，或导入到视频轨。')), btn(t('导入视频…'), { icon: 'import', cls: 'btn-soft btn-sm', onClick: () => importDialog('video') }));
  stage = h('div', { class: 'lib-stage', ondblclick: () => { if (current) engine.seek(current.at); } }, frame, empty);
  ratioSel = h('select', { class: 'select select-sm lib-ratio', 'aria-label': t('画面比例'), title: t('画面比例：自动跟随视频，或手动指定；拖动编辑区上沿的分隔条改变大小') });
  for (const r of RATIOS) ratioSel.append(h('option', { value: r.value }, r.label));
  ratioSel.value = RATIOS.some((r) => r.value === S.ui.videoRatio) ? S.ui.videoRatio : 'auto';
  ratioSel.addEventListener('change', () => { S.ui.videoRatio = ratioSel.value; save('ui.videoRatio', ratioSel.value); fit(); });
  ratioSel.addEventListener('keydown', (e) => e.stopPropagation());
  fitBtn = btn(t('填满'), { cls: 'btn-soft btn-xs lib-fit', tip: t('适应：完整显示画面（留黑边）· 填满：按所选比例裁切'), onClick: () => { S.ui.videoFit = S.ui.videoFit === 'cover' ? 'contain' : 'cover'; save('ui.videoFit', S.ui.videoFit); fit(); } });
  timeEl = h('span', { class: 'lib-video-time' }, '');
  nameEl = h('span', { class: 'lib-video-name' }, '');
  root.append(
    h('div', { class: 'lib-preview-bar' }, h('span', { class: 'hint' }, t('比例')), ratioSel, fitBtn, h('div', { class: 'grow' }), timeEl),
    stage,
    h('div', { class: 'lib-preview-cap' }, h('span', { html: icon('film', 12) }), nameEl, h('span', { class: 'hint lib-cap-tip' }, t('双击画面回到片段开头'))),
  );
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => fit()).observe(stage);
  bus.on('state', () => { update(); sync(S.position, true); });
  bus.on('playhead', (pos) => sync(pos, false));
  bus.on('transport', () => sync(S.position, true));
  bus.on('pane', () => { fit(); sync(S.position, true); });
  bus.on('layout', () => { ratioSel.value = S.ui.videoRatio; fit(); });
  update();
}
export function ratio() {
  const r = S.ui.videoRatio;
  if (!r || r === 'auto') return intrinsic || 16 / 9;
  const [w, hh] = r.split(':').map(Number);
  return w > 0 && hh > 0 ? w / hh : 16 / 9;
}
/** Size the frame to the chosen ratio inside the stage (width- or height-bound), keep the fit mode. */
function fit() {
  if (!stage || !stage.isConnected || root.hidden) return;
  const W = Math.max(0, stage.clientWidth - 8), H = Math.max(0, stage.clientHeight - 8);
  if (!W || !H) return;
  const ar = ratio();
  let w = W, hh = W / ar;
  if (hh > H) { hh = H; w = H * ar; }
  frame.style.width = Math.max(32, Math.round(w)) + 'px';
  frame.style.height = Math.max(18, Math.round(hh)) + 'px';
  const cover = S.ui.videoFit === 'cover';
  video.style.objectFit = cover ? 'cover' : 'contain';
  fitBtn.textContent = cover ? t('填满') : t('适应');
  fitBtn.classList.toggle('is-active', cover);
}
function update() {
  const has = videoRegions().length > 0;
  empty.hidden = has; frame.hidden = !has;
  if (!has && current) { current = null; video.removeAttribute('src'); video.load(); ready = false; nameEl.textContent = ''; timeEl.textContent = ''; }
  fit();
}
/** Which clip the preview shows for a playhead position: the covering clip on the topmost lane,
 *  otherwise the next upcoming clip (first frame), otherwise the last clip (last frame). */
function pick(pos) {
  const vs = videoRegions();
  if (!vs.length) return null;
  const covering = vs.find((r) => pos >= r.at - 1e-6 && pos < r.at + r.dur);
  if (covering) return { r: covering, t: pos - covering.at + (covering.offset || 0), live: true };
  const next = vs.filter((r) => r.at > pos).sort((a, b) => a.at - b.at)[0];
  if (next) return { r: next, t: next.offset || 0, live: false, wait: next.at - pos };
  const last = vs.slice().sort((a, b) => (a.at + a.dur) - (b.at + b.dur)).at(-1);
  return { r: last, t: Math.max(0, last.dur - 0.04) + (last.offset || 0), live: false, ended: true };
}
function setSource(r) {
  if (current && current.id === r.id && current.video === r.video) { current.at = r.at; current.name = r.name; return; }
  current = { id: r.id, video: r.video, at: r.at, name: r.name };
  ready = false;
  video.src = '/api/asset/' + r.video.split('/').map(encodeURIComponent).join('/');
  video.load();
}
function sync(pos, force) {
  if (!S.project || !root || root.hidden) return;
  const p = pick(pos);
  if (!p) return;
  setSource(p.r);
  nameEl.textContent = p.r.name; nameEl.title = p.r.name;
  const local = Math.max(0, Math.min(p.t, (p.r.source_duration || p.t + 1) - 0.001));
  timeEl.textContent = p.live ? fmtTime(local) : p.ended ? t('结束') : t('{time} 后开始', { time: fmtTime(p.wait) });
  if (!ready) return;
  const playing = engine.playing && p.live && !S.audioBlocked;
  const drift = Math.abs(video.currentTime - local);
  const now = performance.now();
  if (playing) {
    if (video.paused) { video.currentTime = local; lastSeek = now; video.play().catch(() => {}); }
    else if (drift > 0.12 && now - lastSeek > 250) { video.currentTime = local; lastSeek = now; }
  } else {
    if (!video.paused) video.pause();
    if ((force && drift > 0.005) || (drift > 0.03 && now - lastSeek > 40)) { video.currentTime = local; lastSeek = now; }
  }
}
