// Bottom editor deck: track/master control panel with effects chain, piano roll, mixer.
import { S, bus, lane, region, lanes, regions, beat, bars, duration, fmtTime, fmtBBT, fmtBars, fmtDb, fmtPan, laneKind, laneInstrument, builtinInstrument, instrumentName, save, clamp, noteName, load, videoRegions } from './state.js';
import { act } from './api.js';
import { engine } from './audio.js';
import { h, btn, knob, slider, numberField, segmented, menu, confirm, toast, promptText } from './ui.js';
import { icon } from './icons.js';
import { pluginCategory } from './library.js';
import { scoreBrief } from './scoring.js';
import { initVideo } from './video.js';
import { initPianoRoll } from './pianoroll.js';
import { initMixer } from './mixer.js';
import { selectRegion, duplicateSelected, splitSelected, deleteSelected, newClipAt } from './timeline.js';
import { importDialog, vstScanDialog } from './dialogs.js';
import { t, locale } from './i18n.js';

let root, head, tabs, targetSeg, bodyTrack, bodyPiano, bodyMixer, scoreBtn, videoBtn, dock, preview, pianoWasVisible = false, lastVideoCount = null;
const TABS = [{ value: 'track', label: t('轨道'), icon: 'deck', tip: t('轨道与效果链 · 1') }, { value: 'piano', label: t('钢琴卷帘'), icon: 'keys', tip: t('编辑音符 · 2') }, { value: 'mixer', label: t('混音器'), icon: 'mixer', tip: t('所有音轨的推子 · 3') }];

export function initDeck(el) {
  root = el; root.innerHTML = '';
  tabs = segmented(TABS, S.ui.deckTab, (v) => { S.ui.deckTab = v; save('ui.deckTab', v); render(); }, { cls: 'deck-tabs' });
  targetSeg = segmented([{ value: 'lane', label: t('音轨') }, { value: 'master', label: t('主输出') }], S.ui.deckTarget, (v) => { S.ui.deckTarget = v; bus.emit('selection', {}); }, { cls: 'deck-target' });
  S.ui.videoDock = load('ui.videoDock', false);
  scoreBtn = btn(t('Codex 提示词'), { icon: 'sparkle', cls: 'btn-sm score-prompt', onClick: scoreBrief });
  videoBtn = btn(t('视频预览'), { icon: 'film', cls: 'btn-ghost btn-sm deck-video-btn', tip: t('在编辑区右下角显示视频预览窗口（画面跟随播放头）'), onClick: () => setVideoDock(!S.ui.videoDock) });
  preview = h('div', { class: 'lib-preview', hidden: true });
  dock = h('div', { class: 'deck-video-dock', hidden: true, 'aria-label': t('视频预览') }, preview);
  head = h('div', { class: 'deck-head' }, targetSeg.el, h('div', { class: 'grow' }), tabs.el, h('div', { class: 'grow' }), scoreBtn, videoBtn, btn(t('收起'), { icon: 'close', iconOnly: true, tip: t('收起编辑区'), cls: 'btn-ghost', onClick: () => { S.ui.deck = false; save('ui.deck', false); bus.emit('layout', {}); } }));
  bodyTrack = h('div', { class: 'deck-body deck-track' });
  bodyPiano = h('div', { class: 'deck-body deck-piano' });
  bodyMixer = h('div', { class: 'deck-body deck-mixer' });
  root.append(head, bodyTrack, bodyPiano, bodyMixer, dock);
  initPianoRoll(bodyPiano);
  initMixer(bodyMixer);
  initVideo(preview);
  bus.on('state', ({ opened }) => {
    if (opened) {
      const hasVideo = videoRegions().length > 0;
      const hasMidi = S.project.regions.some(r => r.type === 'midi');
      S.ui.videoDock = hasVideo && load('ui.videoDock', true);
      S.ui.deck = hasVideo || load('ui.deck', true);
      S.ui.deckTab = load('ui.deckTab', hasVideo && hasMidi ? 'mixer' : 'track');
    }
    render();
  });
  bus.on('selection', render); bus.on('mix', () => renderTrack(false)); bus.on('library', render); bus.on('freeze', render); bus.on('layout', render);
  render();
}
export function showTab(tab) { if (tab === 'video') { S.ui.videoDock = true; save('ui.videoDock', true); tab = S.ui.deckTab; } S.ui.deckTab = tab; S.ui.deck = true; save('ui.deckTab', tab); save('ui.deck', true); bus.emit('layout', {}); render(); }
/** Show or hide the video preview window docked in the editor area's bottom-right corner. */
export function setVideoDock(on) { S.ui.videoDock = !!on; save('ui.videoDock', S.ui.videoDock); if (on) { S.ui.deck = true; save('ui.deck', true); bus.emit('layout', {}); } render(); }
function render() {
  const pianoVisible = S.ui.deck && S.ui.deckTab === 'piano';
  if (pianoVisible && !pianoWasVisible) {
    const height = Math.min(420, Math.round(window.innerHeight * 0.6));
    if (root.offsetHeight < height) document.documentElement.style.setProperty('--deck-h', height + 'px');
  }
  pianoWasVisible = pianoVisible;
  tabs.set(S.ui.deckTab);
  targetSeg.set(S.ui.deckTarget);
  // The first video clip of a session opens the preview window once; after that the button decides.
  const videoCount = videoRegions().length;
  if (lastVideoCount === 0 && videoCount > 0 && !S.ui.videoDock) S.ui.videoDock = true;
  scoreBtn.hidden = !videoCount;
  lastVideoCount = S.project ? videoCount : null;
  const showDock = !!S.ui.videoDock && S.ui.deck;
  videoBtn.classList.toggle('is-active', !!S.ui.videoDock); videoBtn.setAttribute('aria-pressed', String(!!S.ui.videoDock));
  root.classList.toggle('has-preview', showDock);
  if (showDock === dock.hidden) { dock.hidden = !showDock; preview.hidden = !showDock; bus.emit('pane', showDock ? 'preview' : 'library'); }
  targetSeg.el.style.visibility = S.ui.deckTab === 'track' ? 'visible' : 'hidden';
  bodyTrack.hidden = S.ui.deckTab !== 'track'; bodyPiano.hidden = S.ui.deckTab !== 'piano'; bodyMixer.hidden = S.ui.deckTab !== 'mixer';
  if (S.ui.deckTab === 'track') renderTrack(true);
}
let trackKey = '';
function renderTrack(full) {
  if (!S.project) { bodyTrack.innerHTML = ''; trackKey = ''; return; }
  const master = S.ui.deckTarget === 'master';
  const l = master ? null : lane(S.sel.lane);
  const r = master ? null : region(S.sel.region);
  const key = JSON.stringify({ master, lane: l?.id, region: r?.id, rev: S.revision, lib: S.library.length, fz: S.freeze.signature, fb: S.freeze.busy, native: S.freeze.native });
  if (!full && key === trackKey) { return; }
  trackKey = key;
  bodyTrack.innerHTML = '';
  if (master) { bodyTrack.append(masterPanel(), chainPanel('master')); return; }
  if (!l) { bodyTrack.append(h('div', { class: 'deck-empty' }, t('选择一条音轨'))); return; }
  bodyTrack.append(lanePanel(l, r), chainPanel(l.id));
}
function section(title, ...children) { return h('section', { class: 'panel-section' }, title ? h('h3', { class: 'panel-title' }, title) : null, ...children); }
function lanePanel(l, r) {
  const col = h('div', { class: 'deck-col' });
  const head = h('div', { class: 'deck-lane-head' }, h('span', { class: 'lane-chip', style: { background: `var(--${l.type})` }, html: icon(l.type === 'midi' ? 'keys' : l.type === 'video' ? 'film' : 'wave', 14) }), h('div', {}, h('div', { class: 'deck-lane-name' }, l.name), h('div', { class: 'deck-lane-kind' }, t('{kind}轨 · {n} 个片段', { kind: laneKind(l.type), n: regions().filter((x) => x.lane === l.id).length }))));
  col.append(head);
  if (l.type === 'midi') {
    const vst = laneInstrument(l);
    const builtin = S.instruments.find((i) => i.id === builtinInstrument(l));
    const current = vst ? vst.name : builtin ? `${builtin.name} · ${t(builtin.hint)}` : builtinInstrument(l);
    const vendorOf = vst ? (S.library.find((d) => d.path === vst.path && d.cid === vst.cid)?.vendor || '') : '';
    const picker = h('button', { class: 'select select-btn', type: 'button', 'aria-label': t('乐器'), 'aria-haspopup': 'menu', title: t('选择乐器：内置乐器，或按厂商列出的 VST3 乐器') }, h('span', { class: 'select-text' }, current), h('span', { html: icon('down', 14) }));
    picker.addEventListener('click', (e) => menu([
      { label: t('内置乐器'), icon: 'keys', hint: vst ? '' : t('当前'), checked: !vst, children: S.instruments.map((i) => ({ label: `${i.name} · ${t(i.hint)}`, checked: !vst && builtinInstrument(l) === i.id, onClick: () => act.instrument(l.id, i.id) })) },
      ...vendorItems(S.library.filter((d) => d.instrument), (d) => vst && vst.path === d.path && vst.cid === d.cid, (d) => act.instrument(l.id, d), vendorOf),
      '-', { label: t('扫描本机 VST3…'), icon: 'plug', disabled: !S.vstHost || S.scanning, onClick: () => vstScanDialog() }, { label: t('导入 .vst3 文件…'), icon: 'import', disabled: !S.vstHost, onClick: () => importDialog('vst3', { target: l.id }) },
    ], { anchor: e.currentTarget }));
    col.append(section(t('乐器'), h('div', { class: 'field-row' }, picker), h('p', { class: 'hint' }, vst ? t('VST3 乐器 {name}{vendor}。片段音量会映射为音符力度。', { name: vst.name, vendor: vendorOf ? ' · ' + vendorOf : '' }) : t('内置乐器是确定性的，导出结果与试听完全一致。'))));
  }
  const gain = slider({ value: l.gain, min: -60, max: 12, step: 0.1, label: t('音量'), reset: 0, onChange: (v) => { act.setLane(l.id, { gain: v }, t('音量'), { live: true }); gv.textContent = fmtDb(v); }, onCommit: (v) => act.setLane(l.id, { gain: v }, t('音量')) });
  const gv = h('span', { class: 'field-value' }, fmtDb(l.gain));
  const pan = slider({ value: l.pan, min: -1, max: 1, step: 0.01, label: t('声像'), reset: 0, onChange: (v) => { act.setLane(l.id, { pan: v }, t('声像'), { live: true }); pv.textContent = fmtPan(v); }, onCommit: (v) => act.setLane(l.id, { pan: v }, t('声像')) });
  const pv = h('span', { class: 'field-value' }, fmtPan(l.pan));
  col.append(section(t('音轨'), h('label', { class: 'field field-slider' }, h('span', { class: 'field-label' }, t('音量'), gv), gain), h('label', { class: 'field field-slider' }, h('span', { class: 'field-label' }, t('声像（左 / 右）'), pv), pan),
    h('div', { class: 'field-row' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!l.muted, onchange: (e) => act.setLane(l.id, { muted: e.target.checked }) }), t('静音')), h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!l.solo, onchange: (e) => act.setLane(l.id, { solo: e.target.checked }) }), t('独奏（只听这轨）')))));
  if (r) col.append(regionPanel(r));
  else col.append(section(t('片段'), h('p', { class: 'hint' }, l.type === 'midi' ? t('点击时间线上的片段查看设置；双击空白处新建片段。') : t('点击时间线上的片段查看设置。')), h('div', { class: 'field-row' }, l.type === 'midi' ? btn(t('新建片段'), { icon: 'plus', cls: 'btn-soft', onClick: () => newClipAt(l.id, S.position) }) : btn(l.type === 'video' ? t('导入视频…') : t('导入音频…'), { icon: 'import', cls: 'btn-soft', onClick: () => importDialog(l.type, { lane: l.id }) }))));
  return col;
}
function regionPanel(r) {
  const b = beat();
  const items = [];
  const nameInput = h('input', { class: 'input', type: 'text', value: r.name, 'aria-label': t('片段名称') });
  nameInput.addEventListener('change', () => { if (nameInput.value.trim()) act.setRegion(r.id, { name: nameInput.value.trim() }, t('重命名片段')); });
  nameInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') nameInput.blur(); });
  items.push(h('div', { class: 'field-row' }, nameInput));
  items.push(numberField({ value: r.at / b / 4 + 1, min: 1, max: bars() + 1, step: 0.25, label: t('开始位置'), unit: t('小节'), format: (v) => (+v.toFixed(3)).toString(), onCommit: (v) => act.setRegion(r.id, { at: clamp((v - 1) * 4 * b, 0, duration() - r.dur) }, t('移动片段')) }));
  items.push(numberField({ value: r.dur / b, min: 0.25, max: 4096, step: 1, label: t('长度'), unit: t('拍'), format: (v) => (+v.toFixed(3)).toString(), onCommit: (v) => act.setRegion(r.id, { dur: clamp(v * b, 0.01, duration() - r.at) }, t('片段长度')) }));
  const gv = h('span', { class: 'field-value' }, fmtDb(r.gain));
  items.push(h('label', { class: 'field field-slider' }, h('span', { class: 'field-label' }, r.type === 'midi' ? t('片段音量（映射为力度）') : t('片段音量'), gv), slider({ value: r.gain, min: -60, max: 12, step: 0.1, label: t('片段音量'), reset: 0, onChange: (v) => { gv.textContent = fmtDb(v); }, onCommit: (v) => act.setRegion(r.id, { gain: v }, t('片段音量')) })));
  items.push(h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!r.loop, onchange: (e) => act.setRegion(r.id, { loop: e.target.checked }, t('循环填充')) }), t('循环填充'), h('span', { class: 'hint-inline' }, t('重复内容直到片段结尾'))));
  if (r.type === 'audio' || r.type === 'video') {
    if (r.type === 'video') items.push(h('p', { class: 'hint' }, t('视频片段：画面在编辑区右下角的预览窗里跟随播放头；这里的音量、偏移和淡入淡出作用于它的声音。')));
    items.push(numberField({ value: r.offset, min: 0, max: Math.max(0, (r.source_duration || r.dur) - 0.01), step: 0.1, label: t('从源文件第几秒开始'), unit: t('秒'), format: (v) => v.toFixed(2), onCommit: (v) => act.setRegion(r.id, { offset: v }, t('源偏移')) }));
    items.push(h('div', { class: 'field-row two' }, numberField({ value: r.fade_in, min: 0, max: r.dur, step: 0.05, label: t('淡入'), unit: t('秒'), format: (v) => v.toFixed(2), onCommit: (v) => act.setRegion(r.id, { fade_in: v }, t('淡入')) }), numberField({ value: r.fade_out, min: 0, max: r.dur, step: 0.05, label: t('淡出'), unit: t('秒'), format: (v) => v.toFixed(2), onCommit: (v) => act.setRegion(r.id, { fade_out: v }, t('淡出')) })));
  } else {
    items.push(h('div', { class: 'field-row' }, h('span', { class: 'hint' }, t('{n} 个音符', { n: r.notes.length })), btn(t('编辑音符'), { icon: 'keys', cls: 'btn-soft btn-sm', onClick: () => showTab('piano') })));
  }
  items.push(h('div', { class: 'field-row actions' }, btn(t('复制'), { icon: 'copy', cls: 'btn-soft btn-sm', tip: t('复制到后面 · ⌘D'), onClick: () => duplicateSelected() }), btn(t('拆分'), { icon: 'scissors', cls: 'btn-soft btn-sm', tip: t('在播放头拆分 · T'), onClick: () => splitSelected() }), h('div', { class: 'grow' }), btn(t('删除'), { icon: 'trash', cls: 'btn-soft btn-sm btn-danger-soft', tip: t('删除片段 · ⌫'), onClick: () => deleteSelected() })));
  return section(t('片段 · {from} → {to}', { from: fmtBBT(r.at), to: fmtBBT(r.at + r.dur) }), ...items);
}
function masterPanel() {
  const p = S.project;
  const col = h('div', { class: 'deck-col' });
  col.append(h('div', { class: 'deck-lane-head' }, h('span', { class: 'lane-chip', style: { background: 'var(--ink)' }, html: icon('speaker', 14) }), h('div', {}, h('div', { class: 'deck-lane-name' }, t('主输出')), h('div', { class: 'deck-lane-kind' }, t('{n} 条音轨 → 主输出效果 → 音量', { n: p.lanes.length })))));
  const gv = h('span', { class: 'field-value' }, fmtDb(p.master.gain));
  col.append(section(t('主输出'), h('label', { class: 'field field-slider' }, h('span', { class: 'field-label' }, t('音量'), gv), slider({ value: p.master.gain, min: -60, max: 6, step: 0.1, label: t('主输出音量'), reset: -3, onChange: (v) => { act.setMaster({ gain: v }, t('主输出音量'), { live: true }); gv.textContent = fmtDb(v); }, onCommit: (v) => act.setMaster({ gain: v }, t('主输出音量')) })), h('p', { class: 'hint' }, t('导出保留当前电平；需要时可在导出时勾选“规范化响度”。'))));
  col.append(section(t('项目'), numberField({ value: p.bars, min: 1, max: 512, step: 1, label: t('长度'), unit: t('小节'), format: (v) => String(Math.round(v)), onCommit: (v) => act.bars(Math.round(v)) }), h('p', { class: 'hint' }, t('4/4 拍 · {time} · 新片段超出结尾时会自动延长', { time: fmtTime(duration()) }))));
  col.append(section(t('循环范围'), h('div', { class: 'field-row two' }, numberField({ value: p.loop.start / 4 + 1, min: 1, max: p.bars + 1, step: 1, label: t('开始'), unit: t('小节'), format: (v) => (+v.toFixed(2)).toString(), onCommit: (v) => act.setLoop({ start: clamp((v - 1) * 4, 0, p.loop.end - 0.25) }) }), numberField({ value: p.loop.end / 4 + 1, min: 1, max: p.bars + 1, step: 1, label: t('结束'), unit: t('小节'), format: (v) => (+v.toFixed(2)).toString(), onCommit: (v) => act.setLoop({ end: clamp((v - 1) * 4, p.loop.start + 0.25, p.bars * 4) }) })), h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!p.loop.enabled, onchange: (e) => act.setLoop({ enabled: e.target.checked }) }), t('循环播放'), h('span', { class: 'hint-inline' }, t('也可在标尺上按住 Shift 拖动')))));
  return col;
}
function chainPanel(target) {
  const master = target === 'master';
  const l = master ? null : lane(target);
  const chain = master ? S.project.master.plugins || [] : l?.plugins || [];
  const wrap = h('div', { class: 'chain-wrap' });
  const title = h('div', { class: 'chain-head' }, h('span', { class: 'chain-title' }, master ? t('主输出效果链') : t('{name} · 效果链', { name: l.name })), h('span', { class: 'chain-count' }, `${chain.length} / 16`), h('div', { class: 'grow' }), h('span', { class: 'hint' }, t('声音从左到右依次经过')), addEffectButton(target, chain));
  const flow = h('div', { class: 'chain-flow' });
  flow.append(node(h('div', { class: 'chain-node chain-io' }, h('span', { html: icon(master ? 'mixer' : l.type === 'midi' ? 'keys' : l.type === 'video' ? 'film' : 'wave', 22) }), h('span', {}, master ? t('所有音轨') : l.type === 'midi' ? t('乐器') : l.type === 'video' ? t('视频声音') : t('音频片段')))));
  for (const p of chain) { flow.append(arrow(), pluginCard(target, p, chain)); }
  flow.append(arrow(), addCard(target, chain), arrow(), outputCard(target));
  wrap.append(title, flow);
  if (!S.vstHost) wrap.append(h('p', { class: 'hint chain-note' }, t('VST3 宿主未构建：效果链可以编辑并在导出时生效。运行 scripts/install-web.sh 可在网页中试听 VST3。')));
  else if (S.freeze.native) wrap.append(h('p', { class: 'hint chain-note' }, S.freeze.busy ? t('原生实时播放正在载入改动…') : t('原生实时播放：旁通、参数和预设改动立即生效（声音从系统默认输出）。')));
  else if (Object.keys(S.freeze.lanes).length && (master || S.freeze.lanes[target])) wrap.append(h('p', { class: 'hint chain-note' }, S.freeze.busy ? t('正在渲染 VST3 音轨用于试听…') : t('VST3 音轨在网页中以“冻结渲染”方式试听；编辑后会自动重新渲染。')));
  if (master && chain.some((p) => !p.bypass) && !S.freeze.native) wrap.append(h('p', { class: 'hint chain-note' }, t('主输出效果只在导出时处理（网页试听不包含主输出效果）。')));
  return wrap;
}
function node(el) { return el; }
function arrow() { return h('span', { class: 'chain-arrow', html: icon('arrow', 14) }); }
function addEffectButton(target, chain) {
  return h('button', { class: 'btn btn-soft btn-sm', type: 'button', disabled: chain.length >= 16, onclick: (e) => effectMenu(target, e.currentTarget) }, h('span', { html: icon('plus', 14) }), t('添加效果器'));
}
/** One first-level item per vendor; the second level lists that vendor's plugins under their library category. */
function vendorItems(list, isCurrent, pick, currentVendor = '') {
  const vendors = new Map();
  for (const d of list) { const v = d.vendor || 'VST3'; if (!vendors.has(v)) vendors.set(v, []); vendors.get(v).push(d); }
  return [...vendors].sort((a, b) => a[0].localeCompare(b[0], locale())).map(([vendor, items]) => {
    const groups = new Map();
    for (const d of items.sort((a, b) => a.name.localeCompare(b.name, locale()))) { const key = pluginCategory(d); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(d); }
    const children = [];
    for (const [key, ds] of [...groups].sort((a, b) => a[0].localeCompare(b[0], locale()))) { if (key && groups.size > 1) children.push({ title: key }); for (const d of ds) children.push({ label: d.name, checked: !!isCurrent(d), onClick: () => pick(d) }); }
    const chosen = items.find((d) => isCurrent(d));
    return { label: vendor, icon: 'plug', hint: chosen ? chosen.name : `${items.length}`, checked: vendor === currentVendor, children };
  });
}
function effectMenu(target, anchor, before) {
  const fx = S.library.filter((d) => !d.instrument);
  const items = vendorItems(fx, () => false, (d) => act.vstAdd(target, [`${d.path}:${d.cid}`], before));
  if (!fx.length) items.push({ label: S.vstHost ? t('还没有扫描到效果器') : t('需要先构建 VST3 宿主（scripts/install-web.sh）'), disabled: true });
  items.push('-', { label: t('扫描本机 VST3…'), icon: 'plug', disabled: !S.vstHost || S.scanning, onClick: () => vstScanDialog() }, { label: t('导入 .vst3 文件…'), icon: 'import', disabled: !S.vstHost, onClick: () => importDialog('vst3', { target }) });
  menu(items, { anchor });
}
function addCard(target, chain) {
  const card = h('div', { class: 'chain-node chain-add', onclick: (e) => effectMenu(target, e.currentTarget) }, h('span', { html: icon('plus', 26) }), h('span', {}, t('添加效果器')), h('span', { class: 'hint' }, t('也可从音色库拖入')));
  card.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-soundframes')) { e.preventDefault(); card.classList.add('is-target'); } });
  card.addEventListener('dragleave', () => card.classList.remove('is-target'));
  card.addEventListener('drop', (e) => { e.preventDefault(); card.classList.remove('is-target'); const item = JSON.parse(e.dataTransfer.getData('application/x-soundframes') || '{}'); if (item.kind === 'effect') act.vstAdd(target, [item.id], undefined, item.preset); else if (item.kind === 'plugin') act.vstPlugin(item.id, 'move', {}); });
  if (chain.length >= 16) card.classList.add('is-disabled');
  return card;
}
function pluginCard(target, p, chain) {
  const card = h('div', { class: `chain-node chain-plugin ${p.bypass ? 'is-bypassed' : ''}`, draggable: !p.instrument, dataset: { plugin: p.id } });
  const head = h('div', { class: 'plugin-head' }, h('span', { class: 'plugin-grip', html: p.instrument ? icon('keys', 14) : icon('grip', 14) }), h('span', { class: 'plugin-name', title: p.path }, p.name), h('span', { class: 'plugin-kind' }, p.instrument ? t('乐器') : 'FX'));
  const hint = p.bypass ? t('已旁通（暂时关闭，设置保留）') : S.freeze.native ? t('原生实时播放中：改动立即可听') : p.instrument && S.vstLive ? t('演奏、点音符时经原生助手实时试听（系统默认输出）；播放和导出走冻结渲染') : !p.instrument && S.vstChain && lane(target)?.type === 'midi' ? t('乐器轨演奏时连同效果链原生实时试听；播放和导出走冻结渲染') : S.vstEditor ? t('在插件自己的窗口中调整声音') : t('插件设置在导出时生效');
  const body = h('div', { class: 'plugin-body' }, h('span', { class: 'hint' }, hint));
  const presetsRow = presetRow(p);
  const foot = h('div', { class: 'plugin-foot' },
    btn(p.bypass ? t('启用') : t('旁通'), { icon: 'power', iconOnly: true, tip: p.bypass ? t('启用效果器') : t('旁通（暂时关闭，保留设置）'), cls: `btn-ghost btn-sm ${p.bypass ? '' : 'is-active'}`, onClick: () => act.vstPlugin(p.id, 'bypass', {}) }),
    btn(t('打开窗口'), { cls: 'btn-soft btn-sm', disabled: !S.vstEditor || p.bypass, tip: S.vstEditor ? t('打开插件原厂界面（关闭窗口后自动保存设置）') : t('当前宿主不支持在网页版打开插件窗口'), onClick: () => act.vstEditor(p.id) }),
    h('div', { class: 'grow' }),
    btn(t('更多'), { icon: 'more', iconOnly: true, cls: 'btn-ghost btn-sm', onClick: (e) => menu([
      { label: t('向前移动'), disabled: p.instrument || chain.indexOf(p) <= (chain[0]?.instrument ? 1 : 0), onClick: () => act.vstPlugin(p.id, 'move', { before: chain[chain.indexOf(p) - 1].id }) },
      { label: t('向后移动'), disabled: p.instrument || chain.indexOf(p) >= chain.length - 1, onClick: () => act.vstPlugin(p.id, 'move', { before: chain[chain.indexOf(p) + 2]?.id }) },
      { label: t('重新定位 .vst3…'), onClick: async () => { const r = await act.choose({ kind: 'vst3', prompt: t('找到 {name} 的 .vst3', { name: p.name }) }).catch(() => null); if (r?.paths?.[0]) act.vstPlugin(p.id, 'relocate', { path: r.paths[0] }); } },
      '-', { label: p.instrument ? t('移除乐器（回到内置乐器）') : t('移除效果器'), icon: 'trash', danger: true, onClick: () => act.vstPlugin(p.id, 'remove', {}) },
    ], { anchor: e.currentTarget, align: 'right' }) }));
  card.append(head, presetsRow, body, foot);
  card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-soundframes', JSON.stringify({ kind: 'plugin', id: p.id, target })); e.dataTransfer.effectAllowed = 'move'; card.classList.add('is-dragging'); });
  card.addEventListener('dragend', () => card.classList.remove('is-dragging'));
  card.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-soundframes') && !p.instrument) { e.preventDefault(); card.classList.add('is-target'); } });
  card.addEventListener('dragleave', () => card.classList.remove('is-target'));
  card.addEventListener('drop', (e) => { e.preventDefault(); card.classList.remove('is-target'); const item = JSON.parse(e.dataTransfer.getData('application/x-soundframes') || '{}'); if (item.kind === 'plugin' && item.id !== p.id && item.target === target) act.vstPlugin(item.id, 'move', { before: p.id }); else if (item.kind === 'effect') act.vstAdd(target, [item.id], p.id, item.preset); });
  return card;
}
/** Preset selector of a chain card: factory .vstpreset files (bundle / preset folders) and the user's own snapshots. Works for every VST3 plugin: a preset is just a saved state. */
function presetRow(p) {
  const select = h('select', { class: 'select select-sm plugin-preset', 'aria-label': t('{name} 预设', { name: p.name }), disabled: true });
  select.append(h('option', { value: '' }, t('预设…')));
  const save = btn(t('保存'), { icon: 'save', iconOnly: true, cls: 'btn-ghost btn-xs', tip: t('把当前设置保存为预设（.vstpreset）'), onClick: async () => {
    const name = await promptText({ title: t('保存 {name} 的预设', { name: p.name }), label: t('名称'), value: p.preset?.mine ? p.preset.name : '', placeholder: t('例如 暖一点'), ok: t('保存') });
    if (name) { const r = await act.vstPlugin(p.id, 'savePreset', { name }); if (r?.preset) toast('ok', t('已保存预设 {name}', { name: r.preset.name }), t('文件已保存到 {path}，其他宿主也能读取。', { path: r.preset.file || '~/.minimal-daw/presets' })); }
  } });
  const row = h('div', { class: 'plugin-presets' }, select, save);
  act.vstPresets(p.id).then(({ presets, current, modified }) => {
    select.replaceChildren();
    const groups = new Map();
    for (const x of presets) { if (!groups.has(x.group)) groups.set(x.group, []); groups.get(x.group).push(x); }
    const head = current ? `${current.name}${modified ? t(' · 已修改') : ''}` : presets.length ? t('选择预设…') : t('没有预设（可保存当前设置）');
    select.append(h('option', { value: '', selected: !current, disabled: !!presets.length }, head));
    for (const [group, items] of groups) { const g = h('optgroup', { label: t(group) }); for (const x of items) g.append(h('option', { value: x.file, selected: current?.file === x.file && !modified }, x.name)); select.append(g); }
    if (current?.mine && !modified) row.append(btn(t('删除'), { icon: 'trash', iconOnly: true, cls: 'btn-ghost btn-xs', tip: t('删除这个预设'), onClick: async () => { await act.vstPlugin(p.id, 'deletePreset', { file: current.file }); } }));
    select.disabled = !presets.length;
    select.title = presets.length ? t('{n} 个预设 · 出厂来自插件自带的 .vstpreset，我的来自「保存」', { n: presets.length }) : t('这个插件没有自带预设文件；调整后点「保存」即可建立自己的预设');
    select.addEventListener('change', () => { if (select.value) act.vstPlugin(p.id, 'preset', { file: select.value }); });
  }).catch(() => { select.replaceChildren(h('option', { value: '' }, t('预设不可用'))); });
  return row;
}
function outputCard(target) {
  const master = target === 'master';
  const l = master ? null : lane(target);
  const gain = master ? S.project.master.gain : l.gain;
  const k = knob({ value: gain, min: -60, max: master ? 6 : 12, reset: master ? -3 : 0, label: master ? t('主输出音量') : t('音轨音量'), size: 46, format: fmtDb, onChange: (v) => { master ? act.setMaster({ gain: v }, t('主输出音量'), { live: true }) : act.setLane(l.id, { gain: v }, t('音量'), { live: true }); val.textContent = fmtDb(v); }, onCommit: (v) => (master ? act.setMaster({ gain: v }, t('主输出音量')) : act.setLane(l.id, { gain: v }, t('音量'))) });
  const val = h('span', { class: 'field-value' }, fmtDb(gain));
  const card = h('div', { class: 'chain-node chain-out' }, h('span', { class: 'plugin-kind' }, t('输出')), k.el, val);
  if (!master) { const p = knob({ value: l.pan, min: -1, max: 1, reset: 0, label: t('声像'), size: 30, format: fmtPan, onChange: (v) => { act.setLane(l.id, { pan: v }, t('声像'), { live: true }); pv.textContent = fmtPan(v); }, onCommit: (v) => act.setLane(l.id, { pan: v }, t('声像')) }); const pv = h('span', { class: 'field-value' }, fmtPan(l.pan)); card.append(h('div', { class: 'chain-out-pan' }, p.el, pv)); }
  return card;
}
