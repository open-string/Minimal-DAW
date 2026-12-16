// Boot: theme, layout, server connection, audio engine wiring, status bar.
import { STUDIO } from './scoring.js';
import { S, bus, load, save, fmtTime } from './state.js';
import { connect, act } from './api.js';
import { engine } from './audio.js';
import { initAgentBridge } from './agent.js';
import { initTransport } from './transport.js';
import { initTimeline, selectRegion, selectLane } from './timeline.js';
import { initDeck, showTab } from './deck.js';
import { initLibrary } from './library.js';
import { initShortcuts } from './shortcuts.js';
import { initTypingPiano } from './typing-piano.js';
import { renderWelcome } from './dialogs.js';
import { h, toast, $ } from './ui.js';
import { icon } from './icons.js';
import { loadSettings, applySettings, applyTheme as applySettingsTheme, saveSettings } from './settings.js';
import { t, locale, serverText } from './i18n.js';

function applyTheme() { applySettingsTheme(); }
function restoreUi() {
  S.ui.library = load('ui.library', window.innerWidth >= 880); S.ui.deck = load('ui.deck', true); S.ui.deckTab = load('ui.deckTab', 'track'); S.ui.libraryTab = load('ui.libraryTab', 'sounds'); S.ui.libNodeSounds = load('ui.libNodeSounds', 'builtin'); S.ui.libNodeEffects = load('ui.libNodeEffects', ''); S.ui.videoRatio = load('ui.videoRatio', 'auto'); S.ui.videoFit = load('ui.videoFit', 'contain');
  S.ui.snap = load('snap', 0.25); S.ui.zoom = load('zoom', 1); S.metronome = load('metronome', false); engine.setMetronome(S.metronome);
}
function layout() {
  document.body.classList.toggle('no-library', !S.ui.library);
  document.body.classList.toggle('no-deck', !S.ui.deck);
  $('#welcome').hidden = S.open;
  $('#workspace').hidden = !S.open;
}
function splitter(el, { min, max, get, set, axis }) {
  let start = null;
  el.addEventListener('pointerdown', (e) => { start = { p: axis === 'x' ? e.clientX : e.clientY, v: get() }; el.setPointerCapture(e.pointerId); document.body.classList.add('resizing'); });
  el.addEventListener('pointermove', (e) => { if (!start) return; const d = (axis === 'x' ? e.clientX : e.clientY) - start.p; set(Math.max(min, Math.min(max, axis === 'x' ? start.v + d : start.v - d))); bus.emit('layout', {}); });
  el.addEventListener('pointerup', () => { start = null; document.body.classList.remove('resizing'); });
}
function statusBar() {
  const el = $('#status');
  const text = h('span', { class: 'status-text' });
  const dot = h('span', { class: 'status-dot' });
  const right = h('span', { class: 'status-right' });
  const hint = h('span', { class: 'status-hint' });
  el.append(dot, text, hint, h('span', { class: 'grow' }), right);
  const render = () => {
    // Browser decoding is transient. Keep the last server status for when it finishes.
    const loading = S.open && !engine.native && engine.loading > 0;
    const failed = S.open && !engine.native && engine.planKey && engine.loadingFailed && !loading;
    const busy = S.busy || S.preparing || S.freeze.busy || loading;
    dot.className = 'status-dot ' + (!S.connected || failed ? 'is-off' : busy ? 'is-busy' : 'is-ok');
    // Server text (status, busy, progress) is Chinese or the engine's English; serverText() maps both.
    const progress = S.progress ? serverText(S.progress.message) : '';
    text.textContent = !S.connected ? t('正在重新连接服务…') : engine.recording ? (engine.countInRemaining() > 0 ? t('数拍中… 录音即将开始') : t('正在录音… 按空格或 ■ 结束')) : S.progress ? progress : serverText(S.busy) || (S.preparing ? t('正在准备声音…') : loading ? t('正在加载声音…') : failed ? t('声音加载失败') : serverText(S.status));
    right.textContent = S.project ? t('{lanes} 条音轨 · {clips} 个片段 · 48 kHz · ', { lanes: S.project.lanes.length, clips: S.project.regions.length }) + (S.freeze.native ? t('原生实时播放') + (S.player.cpu ? ' ' + Math.round(S.player.cpu * 100) + '%' : '') + ' · ' : '') + (S.savedAt ? t('已自动保存 ') + new Date(S.savedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '') : `${STUDIO} ${S.version}`;
    hint.textContent = S.audioBlocked ? t('点击页面任意位置以启用声音') : S.settings?.hints !== false && S.project && !S.project.regions.length ? t('提示：把音频或视频文件拖到时间线，在乐器轨双击写音符，或按 R 录音') : '';
  };
  for (const ev of ['state', 'status', 'loading', 'progress', 'connection', 'freeze', 'audio-blocked', 'plan', 'record', 'settings', 'player']) bus.on(ev, render);
  setInterval(render, 5000);
  render();
}
function boot() {
  loadSettings(); if (load('theme') && !load('settings')) S.settings.theme = load('theme', 'auto');
  document.documentElement.lang = locale();
  for (const [sel, label] of [['#transport', t('播放控制')], ['#library', t('音色库')], ['#timeline', t('时间线')], ['#deck', t('编辑区')]]) $(sel).setAttribute('aria-label', t(label));
  applyTheme(); restoreUi();
  bus.on('settings-save', () => saveSettings());
  initTransport($('#transport'));
  initLibrary($('#library'));
  initTimeline($('#timeline'));
  initDeck($('#deck'));
  initTypingPiano();
  initShortcuts();
  statusBar();
  splitter($('#split-library'), { min: 220, max: 1100, axis: 'x', get: () => $('#library').offsetWidth, set: (v) => { document.documentElement.style.setProperty('--library-w', v + 'px'); save('libraryW', v); } });
  splitter($('#split-deck'), { min: 200, max: 640, axis: 'y', get: () => $('#deck').offsetHeight, set: (v) => { document.documentElement.style.setProperty('--deck-h', v + 'px'); save('deckH', v); } });
  const lw = load('libraryW'); if (lw) document.documentElement.style.setProperty('--library-w', lw + 'px');
  const dh = load('deckH'); if (dh) document.documentElement.style.setProperty('--deck-h', dh + 'px');
  bus.on('layout', layout);
  bus.on('state', d => {
    layout();
    if (!S.open) renderWelcome($('#welcome'));
    if (d.opened || !S.open) {
      engine.stop({ local: true });
      engine.loadPlan(null);
      S.position = 0;
    }
    document.title = S.open ? `${S.project.name} · ${STUDIO}` : STUDIO;
    engine.applyMix();
  });
  bus.on('hello', () => { if (!S.open) renderWelcome($('#welcome')); layout(); });
  bus.on('mix', () => engine.applyMix());
  bus.on('plan', () => engine.loadPlan(S.plan, S.freeze));
  bus.on('freeze', () => { if (S.plan) engine.loadPlan(S.plan, S.freeze); if (S.freeze.native && !S.player.active) S.player.active = true; });
  // Native playback reports: the helper owns play state and position; the page mirrors them.
  bus.on('player', (d) => {
    if (!S.freeze.native || d.playing === undefined) return;
    // a play/pause just sent from this page wins over a stale report for a few hundred milliseconds
    if (performance.now() - (engine.nativeCommandAt || 0) < 400 && d.playing !== engine.playing) return;
    {
      const was = engine.playing;
      engine.playing = !!d.playing;
      if (d.position !== undefined) { engine.cursor = d.position; S.position = d.position; }
      if (was !== engine.playing) {
        if (!engine.playing && engine.recording) { const r = engine.stopRecording(); bus.emit('record-done', r); }
        bus.emit('transport', { playing: engine.playing, position: d.position ?? S.position, recording: !!engine.recording, ended: !!d.ended });
      }
    }
  });
  bus.on('select-region', (id) => selectRegion(id));
  bus.on('ui-command', (c) => {
    if (c.select) { const id = c.select; if (S.project?.lanes.some((l) => l.id === id)) { selectLane(id); showTab('track'); } else if (S.project?.regions.some((r) => r.id === id)) selectRegion(id, { open: true }); }
    if (c.deck) showTab(c.deck);
    if (c.library !== undefined) { S.ui.library = !!c.library; bus.emit('layout', {}); }
  });
  bus.on('exported', (d) => toast('ok', t('混音已导出：{name}', { name: d.output.split('/').pop() })));
  bus.on('plan-error', (d) => { /* toast already sent by server */ });
  document.addEventListener('pointerdown', () => {
    if (!engine.ctx) engine.ensure().then(() => applySettings());
    else if (S.audioBlocked) engine.ensure();
  }, { capture: true });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if ((S.settings?.theme || 'auto') === 'auto') applyTheme(); });
  applySettings();
  window.addEventListener('beforeunload', () => { if (S.playing) act.transportState({ playing: false, position: S.position }); });
  document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  layout();
  initAgentBridge();
  connect();
  window.SF = { S, engine, bus }; // debugging / test hooks
}
boot();
