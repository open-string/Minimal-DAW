// Top bar: panel toggles, project menu, transport buttons, position/tempo display, master volume, undo/redo, export.
import { STUDIO } from './scoring.js';
import { S, bus, fmtTime, fmtBBT, bpm, duration, beat, clamp, SNAPS, snapLabel, save, lane, lanes, regions, snapSec, laneInstrument, builtinInstrument } from './state.js';
import { act } from './api.js';
import { engine } from './audio.js';
import { h, btn, menu, meterBar, slider, iconEl, promptText, toast } from './ui.js';
import { acknowledge } from './agent.js';
import { icon } from './icons.js';
import { openProjectDialog, newProjectDialog, exportDialog, shortcutsDialog, importDialog, aboutDialog } from './dialogs.js';
import { encodeWav } from './record.js';
import { openSettings } from './settings.js';
import { toggleMusicalKeyboard } from './keyboard.js';
import { addLane, selectRegion, selectLane } from './timeline.js';
import { t, serverText } from './i18n.js';

let els = {};
let reportTimer = 0;
let recordingSave = Promise.resolve();

export function initTransport(root) {
  root.innerHTML = '';
  const left = h('div', { class: 'tb-group tb-left' });
  els.library = btn(t('音色库'), { icon: 'library', iconOnly: true, tip: t('音色库与素材 · 按 4'), onClick: () => togglePanel('library') });
  els.deck = btn(t('编辑区'), { icon: 'deck', iconOnly: true, tip: t('底部编辑区 · 按 1/2/3'), onClick: () => togglePanel('deck') });
  els.projectBtn = h('button', { class: 'btn btn-ghost project-btn', type: 'button', title: t('项目菜单'), onclick: (e) => projectMenu(e.currentTarget) }, h('span', { class: 'project-name' }, STUDIO), h('span', { html: icon('down', 14) }));
  left.append(els.library, els.deck, h('div', { class: 'tb-sep' }), els.projectBtn);

  const center = h('div', { class: 'tb-group tb-center' });
  els.toStart = btn(t('回到开头'), { icon: 'start', iconOnly: true, tip: t('回到开头 · Enter'), onClick: () => { engine.stop(); } });
  els.back = btn(t('后退一小节'), { icon: 'back', iconOnly: true, tip: t('后退一小节 · ←'), onClick: () => engine.seek(Math.max(0, engine.position() - beat() * 4)) });
  els.rec = h('button', { class: 'btn btn-rec', type: 'button', title: t('录音 · R（音频轨录麦克风，乐器轨录 ⌘K 键盘 / MIDI 音符）'), 'aria-label': t('录音'), onclick: () => toggleRecord() }, h('span', { class: 'rec-dot' }));
  els.play = h('button', { class: 'btn btn-play', type: 'button', title: t('播放 / 暂停 · 空格'), 'aria-label': t('播放'), onclick: () => togglePlay() });
  els.fwd = btn(t('前进一小节'), { icon: 'forward', iconOnly: true, tip: t('前进一小节 · →'), onClick: () => engine.seek(Math.min(duration(), engine.position() + beat() * 4)) });
  els.stop = btn(t('停止'), { icon: 'stop', iconOnly: true, tip: t('停止并回到开头 · Enter'), onClick: () => engine.stop() });
  els.loop = btn(t('循环'), { icon: 'loop', iconOnly: true, tip: t('循环播放 · L（在标尺上按住 Shift 拖动可设置范围）'), onClick: () => act.setLoop({ enabled: !S.project.loop.enabled }) });
  els.click = btn(t('节拍器'), { icon: 'metronome', iconOnly: true, tip: t('节拍器（只在试听时响，不会导出） · K'), onClick: () => setMetronome(!S.metronome) });
  els.keyboard = btn(t('音乐键盘'), { icon: 'keys', iconOnly: true, tip: t('音乐键盘：用电脑键盘演奏乐器轨 · ⌘K'), onClick: () => toggleMusicalKeyboard() });
  const lcd = h('div', { class: 'lcd' },
    h('div', { class: 'lcd-block lcd-pos', title: t('小节 . 拍 . 细分') }, els.bbt = h('div', { class: 'lcd-main' }, '001.1.00'), h('div', { class: 'lcd-label' }, t('小节 · 拍'))),
    h('div', { class: 'lcd-block' }, els.time = h('div', { class: 'lcd-main lcd-time' }, '00:00.00'), h('div', { class: 'lcd-label' }, t('时间'))),
    h('div', { class: 'lcd-block lcd-tempo', title: t('速度（BPM）· 改变速度会按小节移动片段，MIDI 跟随，音频保持原速') }, els.tempo = h('input', { class: 'lcd-input', type: 'text', inputmode: 'decimal', 'aria-label': t('速度 BPM'), value: '120' }), h('div', { class: 'lcd-label' }, 'BPM · 4/4')),
  );
  els.tempo.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); els.tempo.blur(); } if (e.key === 'Escape') { els.tempo.value = String(bpm()); els.tempo.blur(); } if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); els.tempo.value = String(clamp(Math.round(Number(els.tempo.value) || bpm()) + (e.key === 'ArrowUp' ? 1 : -1), 30, 300)); commitTempo(); } });
  els.tempo.addEventListener('blur', commitTempo);
  els.tempo.addEventListener('focus', () => els.tempo.select());
  els.snap = h('button', { class: 'btn btn-ghost btn-snap', type: 'button', title: t('吸附网格 · 拖动时按住 Alt 可临时关闭'), onclick: (e) => menu(SNAPS.map((s) => ({ label: t(s.l), checked: S.ui.snap === s.v, onClick: () => { S.ui.snap = s.v; save('snap', s.v); renderTransport(); bus.emit('ui', {}); } })), { anchor: e.currentTarget }) }, h('span', { html: icon('magnet', 14) }), els.snapLabel = h('span', {}, '1/16'));
  center.append(els.toStart, els.back, els.rec, els.play, els.stop, els.fwd, els.loop, lcd, els.click, els.keyboard, els.snap);

  const right = h('div', { class: 'tb-group tb-right' });
  els.masterWrap = h('div', { class: 'master-mini', title: t('主输出音量') }, h('span', { html: icon('speaker', 14) }), els.master = slider({ value: -3, min: -60, max: 6, step: 0.1, label: t('主输出音量'), reset: -3, onChange: (v) => act.setMaster({ gain: v }, t('主输出音量'), { live: true }), onCommit: (v) => act.setMaster({ gain: v }, t('主输出音量')) }), h('div', { class: 'master-meters' }, (els.meterL = meterBar()).el, (els.meterR = meterBar()).el));
  els.undo = btn(t('撤销'), { icon: 'undo', iconOnly: true, tip: t('撤销 · ⌘Z'), onClick: () => act.undo().catch(() => {}) });
  els.redo = btn(t('重做'), { icon: 'redo', iconOnly: true, tip: t('重做 · ⇧⌘Z'), onClick: () => act.redo().catch(() => {}) });
  els.export = btn(t('导出'), { icon: 'export', tip: t('导出混音 WAV · ⇧⌘E'), onClick: () => exportDialog(), cls: 'btn-accent' });
  els.export.setAttribute('aria-label', t('导出'));
  els.help = btn(t('帮助'), { icon: 'help', iconOnly: true, tip: t('快捷键与上手指南 · ?'), onClick: () => shortcutsDialog() });
  els.theme = btn(t('主题'), { icon: 'moon', iconOnly: true, tip: t('切换深色 / 浅色'), onClick: () => toggleTheme() });
  els.settings = btn(t('设置'), { icon: 'settings', iconOnly: true, tip: t('设置：输出设备、麦克风、MIDI、界面 · ⌘,'), onClick: () => openSettings() });
  right.append(els.masterWrap, h('div', { class: 'tb-sep' }), els.undo, els.redo, h('div', { class: 'tb-sep' }), els.export, els.help, els.settings);
  root.append(left, center, right);

  bus.on('state', renderTransport);
  bus.on('mix', renderTransport);
  bus.on('ui', renderTransport);
  bus.on('transport', (t) => { S.playing = t.playing; S.position = t.position; renderTransport(); report(true); });
  bus.on('transport-command', onRemote);
  bus.on('record', () => { renderTransport(); report(true); });
  bus.on('record-done', (r) => { recordingSave = finishRecording(r); recordingSave.catch(() => {}); });
  bus.on('keyboard', renderTransport);
  bus.on('meters', (m) => { els.meterL.set(m.master[0]); els.meterR.set(m.master[1]); });
  bus.on('audio-blocked', renderTransport);
  renderTransport();
  requestAnimationFrame(frame);
}
function togglePanel(which) { S.ui[which] = !S.ui[which]; save('ui.' + which, S.ui[which]); bus.emit('layout', {}); renderTransport(); }
export async function togglePlay() {
  if (!S.project) return;
  if (engine.playing) engine.pause(); else await engine.play();
}
export function setMetronome(on) { S.metronome = on; engine.setMetronome(on); save('metronome', on); renderTransport(); report(true); }
function commitTempo() {
  const v = Number(els.tempo.value);
  if (!els.tempo.value.trim() || !Number.isFinite(v) || !S.project) { els.tempo.value = String(bpm()); return; }
  const next = clamp(Math.round(v * 100) / 100, 30, 300);
  els.tempo.value = String(next);
  if (Math.abs(next - bpm()) > 1e-9) act.tempo(next).catch(() => renderTransport());
}
export function renderTransport() {
  const p = S.project;
  els.library.classList.toggle('is-active', S.ui.library);
  els.deck.classList.toggle('is-active', S.ui.deck);
  els.projectBtn.querySelector('.project-name').textContent = p ? p.name : STUDIO;
  for (const k of ['toStart', 'back', 'play', 'fwd', 'stop', 'loop', 'click', 'export', 'rec', 'keyboard']) els[k].disabled = !p;
  els.rec.classList.toggle('is-recording', !!engine.recording);
  els.rec.setAttribute('aria-pressed', String(!!engine.recording));
  els.keyboard.classList.toggle('is-active', !!document.querySelector('.mk-panel'));
  els.play.innerHTML = icon(S.playing ? 'pause' : 'play', 20);
  els.play.classList.toggle('is-playing', S.playing);
  els.play.setAttribute('aria-label', S.playing ? t('暂停') : t('播放'));
  els.loop.classList.toggle('is-active', !!p?.loop?.enabled);
  els.click.classList.toggle('is-active', S.metronome);
  for (const control of [els.library, els.deck, els.loop, els.click, els.keyboard]) {
    control.setAttribute('aria-pressed', String(control.classList.contains('is-active')));
  }
  els.bbt.textContent = fmtBBT(S.position);
  els.time.textContent = fmtTime(S.position);
  if (document.activeElement !== els.tempo) els.tempo.value = p ? String(+p.bpm.toFixed(2)) : '—';
  els.tempo.disabled = !p;
  els.snapLabel.textContent = snapLabel();
  if (p && document.activeElement !== els.master) els.master.value = p.master.gain;
  els.master.disabled = !p;
  els.undo.disabled = !S.canUndo; els.redo.disabled = !S.canRedo;
  els.undo.title = S.canUndo ? t('撤销 · {label} · ⌘Z', { label: serverText(S.undoLabel) }) : t('撤销 · ⌘Z');
  els.redo.title = S.canRedo ? t('重做 · {label} · ⇧⌘Z', { label: serverText(S.redoLabel) }) : t('重做 · ⇧⌘Z');
  els.play.classList.toggle('is-blocked', !!S.audioBlocked);
}
/** Start or finish a take on the selected track. Audio tracks use the microphone; instrument tracks capture notes. */
export async function toggleRecord() {
  if (!S.project) return;
  if (engine.recording) { engine.pause(); return; }
  let l = lane(S.sel.lane) || lanes()[0];
  if (!l) l = await addLane('audio');
  if (!l) return;
  if (l.type === 'video') { toast('info', t('请先选择音频轨或乐器轨再录音。')); return; }
  const st = S.settings || {};
  const kind = l.type === 'midi' ? 'midi' : 'audio';
  const instrument = laneInstrument(l) ? 'soft-keys' : builtinInstrument(l);
  try {
    const ok = await engine.startRecording({ lane: l.id, kind, position: S.position, countInBars: st.countIn ?? 1, click: st.clickWhileRecording !== false, deviceId: st.inputId, channels: st.channels || 1, monitor: !!st.monitor, instrument });
    if (!ok) return;
    selectLane(l.id);
    toast('info', kind === 'audio' ? t('正在录音到“{name}”', { name: l.name }) : t('正在录制“{name}”的音符', { name: l.name }), kind === 'audio' ? t('按空格或 ■ 结束。') : t('用 ⌘K 音乐键盘或 MIDI 设备演奏；按空格或 ■ 结束。'), { ms: 3000 });
  } catch (e) {
    toast('error', kind === 'audio' ? t('无法开始录音') : t('无法开始录制'), e.message + (kind === 'audio' && /permission|denied|NotAllowed/i.test(e.message) ? t('。请在浏览器地址栏允许使用麦克风。') : ''));
  }
}
async function finishRecording(result) {
  if (!result) return;
  const takeWord = t('录音'), takeRe = new RegExp('^' + takeWord + ' \\d+$');
  const takeName = `${takeWord} ${regions().filter((r) => takeRe.test(r.name)).length + 1}`;
  if (result.kind === 'audio') {
    const a = result.audio;
    if (!a) { toast('info', t('录音太短，已丢弃。')); return; }
    const comp = S.settings?.latencyMs == null ? result.latency : S.settings.latencyMs / 1000;
    let trim = (result.ctxStart - (a.firstCtx ?? result.ctxStart)) + comp, at = result.startPos;
    if (trim < 0) { at += -trim; trim = 0; }
    const trimFrames = Math.min(Math.max(0, a.frames - 1), Math.round(trim * a.sampleRate));
    if (a.frames - trimFrames < a.sampleRate * 0.15) { toast('info', t('录音太短，已丢弃。')); return; }
    const file = new File([encodeWav({ ...a, trimFrames })], takeName + '.wav', { type: 'audio/wav' });
    toast('info', t('正在保存录音…'), undefined, { ms: 1500 });
    const r = await act.upload(file, { project: result.project, kind: 'audio', lane: result.lane, at: +at.toFixed(6) });
    if (r?.region) { selectRegion(r.region.id); toast('ok', t('已录制 {time} 到“{name}”', { time: fmtTime((a.frames - trimFrames) / a.sampleRate), name: lane(result.lane)?.name || '' })); }
    return;
  }
  const notes = result.notes;
  if (!notes.length) { toast('info', t('没有录到音符'), t('打开 ⌘K 音乐键盘或连接 MIDI 设备演奏，再按 R 录音。')); return; }
  const b = beat(), q = S.settings?.quantizeRecord || 0;
  const quant = (v) => (q ? Math.round(v / (b * q)) * b * q : v);
  const fixed = notes.map((n) => ({ at: +Math.max(0, quant(n.at)).toFixed(6), dur: +Math.max(0.05, q ? Math.max(b * q, quant(n.dur)) : n.dur).toFixed(6), key: n.key, velocity: n.velocity, channel: 0 }));
  const end = Math.max(...fixed.map((n) => n.at + n.dur), result.endPos - result.startPos);
  const len = Math.max(b, Math.ceil(end / b - 1e-6) * b);
  const r = await act.newMidi({ lane: result.lane, at: +result.startPos.toFixed(6), dur: +len.toFixed(6), name: takeName, notes: fixed }, { project: result.project });
  if (r?.region) { selectRegion(r.region.id, { open: true }); toast('ok', t('已录制 {n} 个音符', { n: fixed.length })); }
}
export async function saveProject() {
  if (!S.project) return;
  try { await act.save(); toast('ok', t('项目已保存')); }
  catch (e) { toast('error', t('保存失败'), e.message); }
}
function projectMenu(anchor) {
  const recording = !!engine.recording || engine.startingRecording;
  menu([
    { label: t('新建项目…'), disabled: recording, icon: 'plus', onClick: () => newProjectDialog() },
    { label: t('打开项目…'), disabled: recording, icon: 'folder', onClick: () => openProjectDialog() },
    { label: t('保存'), disabled: !S.project || !S.connected, hint: '⌘S', onClick: saveProject },
    { label: t('打开示例 · 纯音频'), disabled: recording, icon: 'sparkle', onClick: () => act.demo().catch(() => {}) },
    '-',
    { label: t('导入音频 / MIDI / VST3…'), icon: 'import', disabled: !S.project, hint: '⌘I', onClick: () => importDialog() },
    { label: t('重命名项目…'), disabled: !S.project, onClick: async () => { const v = await promptText({ title: t('重命名项目'), label: t('项目名称'), value: S.project.name }); if (v && v.trim()) act.rename(v.trim()); } },
    { label: t('在 Finder 中显示'), icon: 'folder', disabled: !S.project, onClick: () => act.reveal(S.path) },
    '-',
    { label: t('关闭项目'), disabled: !S.project || engine.startingRecording, onClick: async () => {
      const project = S.path;
      engine.stop();
      try { await recordingSave; } catch { recordingSave = Promise.resolve(); return; }
      if (S.path === project) await act.close();
    } },
    { label: t('关于 Minimal-DAW'), icon: 'info', onClick: () => aboutDialog() },
  ], { anchor });
}
export function toggleTheme() {
  const cur = document.documentElement.dataset.theme || 'light';
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next; save('theme', next); if (S.settings) { S.settings.theme = next; save('settings', S.settings); } renderTransport(); bus.emit('theme', next);
}
async function onRemote(cmd) {
  if (cmd.commandId && cmd.clientId !== S.clientId) return;
  let error;
  try {
    if (!S.project) throw new Error('No project open');
    switch (cmd.action) {
      case 'play': await engine.play(cmd.position); if (!engine.playing) throw new Error('Playback did not start; unlock browser audio and wait for preparation'); break;
      case 'pause': engine.pause(); await recordingSave; break;
      case 'stop': engine.stop(); await recordingSave; break;
      case 'toggle': await togglePlay(); break;
      case 'seek': engine.seek(cmd.position ?? 0); break;
      case 'metronome': setMetronome(cmd.enabled !== false); break;
      case 'record': if (cmd.position !== undefined) engine.seek(cmd.position); if (!engine.recording) await toggleRecord(); if (!engine.recording) throw new Error('Recording did not start; check browser microphone/audio permission'); break;
      case 'loop': await act.setLoop({ enabled: cmd.enabled !== false, ...(cmd.start !== undefined ? { start: cmd.start } : {}), ...(cmd.end !== undefined ? { end: cmd.end } : {}) }); break;
    }
    await act.transportState({ playing: !!engine.playing, position: engine.position(), recording: !!engine.recording, metronome: S.metronome, audioBlocked: !!S.audioBlocked });
  } catch (e) { error = e; }
  await acknowledge(cmd, error).catch(() => {});
}
let lastReport = 0;
function report(force) {
  const now = performance.now();
  if (!force && now - lastReport < 500) return;
  lastReport = now;
  act.transportState({ playing: S.playing, position: S.position, metronome: S.metronome, audioBlocked: S.audioBlocked, recording: !!engine.recording });
}
function frame() {
  if (S.project) {
    if (engine.playing) { S.position = engine.position(); els.bbt.textContent = fmtBBT(S.position); els.time.textContent = fmtTime(S.position); report(false); }
    const remaining = engine.countInRemaining();
    if (remaining > 0) { els.bbt.textContent = t('预备 {n}', { n: Math.ceil(remaining / beat()) }); els.bbt.classList.add('is-countin'); } else els.bbt.classList.remove('is-countin');
    const m = engine.meters();
    S.meters = m;
    bus.emit('meters', m);
    bus.emit('playhead', S.position);
  }
  requestAnimationFrame(frame);
}
