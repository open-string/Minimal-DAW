// Left column: the library (instruments / effects / project material, draggable onto tracks).
// The video preview is a window docked in the editor area (deck.js), not part of this column.
import { S, bus, regions, lane, laneInstrument, builtinInstrument, fmtTime, save } from './state.js';
import { act } from './api.js';
import { h, btn, segmented, toast } from './ui.js';
import { icon } from './icons.js';
import { selectRegion, newClipAt, addLane } from './timeline.js';
import { importDialog, vstScanDialog } from './dialogs.js';
import { engine } from './audio.js';
import { t, lang, locale, serverText } from './i18n.js';

let root, tabs, list, search, foot, status, browse;
const TABS = [{ value: 'sounds', label: t('乐器|tab'), icon: 'keys' }, { value: 'effects', label: t('效果|tab'), icon: 'plug' }, { value: 'material', label: t('素材'), icon: 'file' }];
// The two-column browser: groups → sub-categories on the left, the classes of the chosen node on the
// right (presets are picked in the chain card or the plugin window, not here). Groups and subs come
// from each class's library token ("Bass / Synth Bass"); this table only fixes their order and Chinese
// names (docs/ENGINE-PLAN.md).
const GROUPS = [
  ['Piano & Keys', t('钢琴与键盘'), ['Piano', 'Electric Piano', 'Organ', 'Clav', 'Mallet']],
  ['Bass', t('贝斯'), ['Electric Bass', 'Upright Bass', 'Synth Bass']],
  ['Guitar & Plucked', t('吉他与拨弦'), ['Acoustic Guitar', 'Electric Guitar', 'World Strings', 'Harp']],
  ['Drums & Percussion', t('鼓与打击乐'), ['Drum Kit', 'Electronic Drum Kit', 'Percussion', 'World Percussion']],
  ['Synthesizer', t('合成器'), ['Basics', 'Lead', 'Pad', 'Bell', 'Pluck', 'Chord', 'Strings', 'Brass', 'Arpeggiator', 'Chiptune']],
  ['Orchestral & Ensemble', t('管弦与合奏'), ['Strings', 'Brass', 'Woodwinds', 'Hits', 'Orchestral Percussion']],
  ['Voice & Choir', t('人声与合唱'), ['Vocal', 'Choir']],
  ['Texture & SFX', t('纹理与音效'), ['Ambience', 'Texture', 'Riser & Transition', 'Impact & Hit', 'UI & Foley', 'Phrase']],
  ['EQ & Filter', t('均衡与滤波'), ['EQ', 'Filter']],
  ['Dynamics', t('动态'), ['Compressor', 'Limiter', 'Gate & Expander', 'De-esser', 'Multiband', 'Transient Shaper']],
  ['Saturation & Distortion', t('饱和与失真'), ['Saturator', 'Distortion', 'Amp & Cab']],
  ['Modulation', t('调制'), ['Chorus', 'Phaser & Flanger', 'Tremolo & Pan', 'Rotary', 'Pitch & Doubler']],
  ['Delay & Echo', t('延迟与回声'), ['Tape Echo', 'Delay', 'Granular']],
  ['Reverb & Space', t('混响与空间'), ['Algorithmic Reverb', 'Spatializer']],
  ['Lo-fi & Character', t('Lo-fi 与质感'), ['Degradation', 'Glitch', 'Tape Stop']],
  ['Utility', t('工具'), ['Gain & Meter']],
];
const OTHER = 'Other VST3';
export function initLibrary(el) {
  root = el; root.innerHTML = '';
  tabs = segmented(TABS, S.ui.libraryTab, (v) => { S.ui.libraryTab = v; save('ui.libraryTab', v); render(); }, { cls: 'lib-tabs' });
  search = h('input', { class: 'input lib-search', type: 'search', placeholder: t('搜索…'), 'aria-label': t('搜索音色库') });
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => e.stopPropagation());
  list = h('div', { class: 'lib-list' });
  status = h('div', { class: 'lib-status' });
  foot = h('div', { class: 'lib-foot' });
  browse = h('div', { class: 'lib-browse' }, tabs.el, h('div', { class: 'lib-search-wrap' }, h('span', { html: icon('search', 14) }), search), list, status, foot);
  root.append(h('div', { class: 'lib-head' }, h('span', { class: 'lib-title' }, t('音色库')), h('div', { class: 'grow' }), btn(t('关闭'), { icon: 'close', iconOnly: true, cls: 'btn-ghost', tip: t('收起左栏 · 4'), onClick: () => { S.ui.library = false; save('ui.library', false); bus.emit('layout', {}); } })), browse);
  bus.on('state', render); bus.on('selection', render); bus.on('library', render); bus.on('theme', render);
  render();
}
function render() {
  tabs.set(S.ui.libraryTab);
  list.innerHTML = ''; foot.innerHTML = ''; status.innerHTML = '';
  const q = search.value.trim().toLowerCase();
  const match = (s) => !q || String(s).toLowerCase().includes(q);
  const sel = lane(S.sel.lane);
  list.classList.toggle('is-cols', S.ui.libraryTab !== 'material');
  if (S.ui.libraryTab === 'sounds') {
    renderBrowser('instrument', q, sel);
  } else if (S.ui.libraryTab === 'effects') {
    renderBrowser('effect', q, sel);
  } else {
    const audio = regions().filter((r) => r.type === 'audio' && match(r.name)), midi = regions().filter((r) => r.type === 'midi' && match(r.name)), videos = regions().filter((r) => r.type === 'video' && match(r.name));
    list.append(h('div', { class: 'lib-group' }, t('视频素材'), btn(t('导入'), { icon: 'import', cls: 'btn-ghost btn-xs', tip: t('导入视频文件（mp4 / mov / webm …）'), onClick: () => importDialog('video') })));
    for (const r of videos) list.append(item({ icon: 'film', color: 'var(--video)', name: r.name, hint: `${fmtTime(r.dur)} · ${lane(r.lane)?.name || ''}`, active: S.sel.region === r.id, drag: { kind: 'region', id: r.id }, action: t('预览'), onAction: () => { selectRegion(r.id); engine.seek(r.at); bus.emit('ui-command', { deck: 'video' }); } }));
    if (!videos.length) list.append(h('p', { class: 'lib-empty' }, t('把 mp4 / mov 文件拖到时间线上，或点「导入」。视频放在视频轨上：画面在编辑区右下角的预览窗里跟随播放头，声音进入混音和导出。')));
    list.append(h('div', { class: 'lib-group' }, t('音频片段'), btn(t('导入'), { icon: 'import', cls: 'btn-ghost btn-xs', tip: t('导入音频文件'), onClick: () => importDialog('audio') })));
    for (const r of audio) list.append(item({ icon: 'wave', color: 'var(--audio)', name: r.name, hint: `${fmtTime(r.dur)} · ${lane(r.lane)?.name || ''}`, active: S.sel.region === r.id, drag: { kind: 'region', id: r.id }, action: t('定位'), onAction: () => { selectRegion(r.id); engine.seek(r.at); } }));
    if (!audio.length) list.append(h('p', { class: 'lib-empty' }, t('把 wav / mp3 / m4a 文件拖到音频轨上即可导入。')));
    list.append(h('div', { class: 'lib-group' }, t('乐器片段'), btn(t('导入 MIDI'), { icon: 'import', cls: 'btn-ghost btn-xs', tip: t('导入 .mid 文件'), onClick: () => importDialog('midi') })));
    for (const r of midi) list.append(item({ icon: 'keys', color: 'var(--midi)', name: r.name, hint: t('{n} 个音符', { n: r.notes.length }) + ' · ' + (lane(r.lane)?.name || ''), active: S.sel.region === r.id, drag: { kind: 'region', id: r.id }, action: t('编辑'), onAction: () => selectRegion(r.id, { open: true }) }));
    if (!midi.length) list.append(h('p', { class: 'lib-empty' }, t('在乐器轨上双击空白处新建片段，或导入 .mid。')));
    list.append(h('p', { class: 'lib-tip' }, t('拖动片段到时间线可以复制一份。')));
  }
  if (S.scanning || S.scanErrors.length) status.append(h('div', { class: `lib-scan ${S.scanErrors.length ? 'has-errors' : ''}` }, S.scanning ? h('span', { class: 'spinner' }) : h('span', { html: icon('warning', 14) }), h('span', {}, serverText(S.scanStatus)), S.scanErrors.length ? btn(t('详情'), { cls: 'btn-ghost btn-xs', onClick: () => toast('info', t('VST3 扫描'), S.scanErrors.join('\n'), { ms: 12000 }) }) : null));
  // Scan lives here, in the always-visible foot, so it does not depend on the tab or on scrolling the tree.
  foot.append(btn(t('导入…'), { icon: 'import', cls: 'btn-soft btn-sm', tip: t('导入音频 / 视频 / MIDI / VST3 · ⌘I'), onClick: () => importDialog() }), h('div', { class: 'grow' }), btn(t('扫描 VST3'), { icon: 'plug', cls: 'btn-soft btn-sm lib-scan-btn', tip: S.vstHost ? t('扫描本机的 VST3 插件（乐器和效果器）') : t('VST3 宿主未构建：运行 scripts/install-web.sh 后即可扫描'), disabled: S.scanning, onClick: () => vstScanDialog() }));
}
/** The library category of a plugin: the last VST3 sub-category token ("Instrument|Synth|Bass / Synth Bass" → "Bass / Synth Bass"). */
export function pluginCategory(d) {
  const parts = String(d.category || '').split('|').map((s) => s.trim()).filter(Boolean);
  const last = parts[parts.length - 1] || '';
  return ['Instrument', 'Fx', 'Audio Module Class'].includes(last) ? '' : last;
}
/** Group / sub of a plugin from its library token: "Bass / Synth Bass" → ['Bass', 'Synth Bass']; foreign plugins fall under OTHER / vendor. */
function groupSub(d) {
  const cat = pluginCategory(d);
  const i = cat.indexOf(' / ');
  if (i > 0) return [cat.slice(0, i).trim(), cat.slice(i + 3).trim()];
  return [OTHER, d.vendor || 'VST3'];
}
/** The navigation tree of one tab: groups in taxonomy order (unknown groups after, OTHER last), each with its subs. */
function buildNodes(plugins) {
  const groups = new Map();
  for (const d of plugins) {
    const [g, sub] = groupSub(d);
    if (!groups.has(g)) groups.set(g, new Map());
    const subs = groups.get(g);
    if (!subs.has(sub)) subs.set(sub, []);
    subs.get(sub).push(d);
  }
  const order = GROUPS.map((g) => g[0]);
  const rank = (g) => (g === OTHER ? 1e6 : order.includes(g) ? order.indexOf(g) : 1000);
  const out = [];
  for (const [g, subs] of [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0], locale()))) {
    const def = GROUPS.find((x) => x[0] === g);
    const subOrder = def ? def[2] : [];
    const srank = (x) => (subOrder.includes(x) ? subOrder.indexOf(x) : 1000);
    const list = [...subs.entries()].sort((a, b) => srank(a[0]) - srank(b[0]) || a[0].localeCompare(b[0], locale())).map(([sub, items]) => ({ key: `s:${g}/${sub}`, label: sub, items: items.sort((a, b) => a.name.localeCompare(b.name, locale())) }));
    out.push({ key: `g:${g}`, label: g === OTHER ? t('其他 VST3') : def ? def[1] : g, en: def && lang() === 'zh' ? g : '', items: list.flatMap((n) => n.items), subs: list });
  }
  return out;
}
function renderBrowser(kind, q, sel) {
  const isInst = kind === 'instrument';
  const plugins = S.library.filter((d) => !!d.instrument === isInst);
  const nodes = buildNodes(plugins);
  const nodeKey = isInst ? 'libNodeSounds' : 'libNodeEffects';
  const allNodes = nodes.flatMap((g) => [g, ...g.subs]);
  let cur = allNodes.find((n) => n.key === S.ui[nodeKey]) || null;
  if (!cur && !isInst && !q) cur = nodes[0] || null;
  const builtin = isInst && (!cur || S.ui[nodeKey] === 'builtin');
  const pick = (key) => { S.ui[nodeKey] = key; save('ui.' + nodeKey, key); search.value = ''; render(); };
  const match = (s) => !q || String(s).toLowerCase().includes(q);
  // ----- left: groups → subs
  const nav = h('div', { class: 'lib-nav', role: 'tree', 'aria-label': isInst ? t('乐器分类') : t('效果器分类') });
  const navItem = (key, label, count, { en, depth = 0 } = {}) => {
    const active = !q && (key === 'builtin' ? builtin : cur?.key === key);
    const el = h('div', { class: `lib-nav-item ${active ? 'is-active' : ''} ${depth ? 'is-sub' : 'is-group'}`, role: 'treeitem', tabindex: 0, 'aria-selected': active ? 'true' : 'false', 'data-node': key }, h('span', { class: 'lib-nav-label' }, label, en ? h('small', {}, en) : null), h('span', { class: 'lib-count' }, String(count)));
    el.addEventListener('click', () => pick(key));
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(key); } });
    return el;
  };
  if (isInst) nav.append(navItem('builtin', t('内置乐器'), S.instruments.length));
  for (const g of nodes) {
    nav.append(navItem(g.key, g.label, g.items.length, { en: g.en }));
    for (const n of g.subs) nav.append(navItem(n.key, n.label, n.items.length, { depth: 1 }));
  }
  // ----- right: the classes of the chosen node
  const pane = h('div', { class: 'lib-sounds', role: 'list', 'aria-label': isInst ? t('乐器') : t('效果器') });
  const vi = sel ? laneInstrument(sel) : null;
  const target = S.ui.deckTarget === 'master' ? 'master' : sel?.id;
  const shortName = (d) => (d.vendor && d.name.startsWith(d.vendor + ' ') ? d.name.slice(d.vendor.length + 1) : d.name);
  const classRow = (d) => h('div', { class: 'lib-class' }, item({ icon: 'plug', name: shortName(d), hint: `${d.vendor} · ${isInst ? t('VST3 乐器') : t('VST3 效果器')}${pluginCategory(d) ? ' · ' + pluginCategory(d) : ''}`, active: isInst && vi && vi.path === d.path && vi.cid === d.cid, drag: { kind, id: `${d.path}:${d.cid}` }, action: isInst ? (sel?.type === 'midi' ? t('用于音轨') : t('新建轨')) : (S.ui.deckTarget === 'master' ? t('加到主输出') : t('添加')), onAction: () => (isInst ? useInstrument(d) : target ? act.vstAdd(target, [`${d.path}:${d.cid}`]) : toast('info', t('先选一条音轨'), t('效果器加到所选音轨或主输出。'))) }));
  if (q) {
    // searching looks across the whole tab: built-ins and every class
    let count = 0;
    if (isInst) for (const i of S.instruments.filter((i) => match(i.name + t(i.hint)))) { pane.append(builtinRow(i, sel)); count++; }
    for (const d of plugins.filter((d) => match(d.name + ' ' + d.vendor + ' ' + pluginCategory(d)))) { pane.append(classRow(d)); count++; }
    if (!count) pane.append(h('p', { class: 'lib-empty' }, t('没有匹配“{q}”的{kind}。', { q: search.value.trim(), kind: isInst ? t('乐器|plural') : t('效果器|plural') })));
  } else if (builtin) {
    pane.append(h('div', { class: 'lib-crumb' }, t('内置乐器 · 确定性合成，随工程走')));
    for (const i of S.instruments) pane.append(builtinRow(i, sel));
    if (!plugins.length) pane.append(h('p', { class: 'lib-empty' }, S.vstHost ? t('还没有扫描 VST3 乐器。点击左下角“扫描 VST3”。') : t('构建 VST3 宿主后可使用本机 VST3 乐器（scripts/install-web.sh）。')));
  } else if (cur) {
    const parent = nodes.find((g) => g.subs.includes(cur));
    pane.append(h('div', { class: 'lib-crumb' }, (parent ? parent.label + ' › ' : '') + cur.label + t(' · {n} 个类', { n: cur.items.length })));
    for (const d of cur.items) pane.append(classRow(d));
  } else {
    pane.append(h('p', { class: 'lib-empty' }, S.vstHost ? (isInst ? t('还没有扫描 VST3 乐器。点击左下角“扫描 VST3”。') : t('还没有扫描到效果器。点击左下角“扫描 VST3”查找本机 VST3。')) : (isInst ? t('构建 VST3 宿主后可使用本机 VST3 乐器（scripts/install-web.sh）。') : t('构建 VST3 宿主后可使用本机效果器。效果链在导出时处理。'))));
  }
  pane.append(h('p', { class: 'lib-tip' }, isInst ? t('双击或点按钮 = 把这个类放到所选乐器轨，也可拖到乐器轨上；预设在下方效果链卡片的预设菜单或插件窗口里选。效果器在「效果」页。') : t('双击或点按钮 = 把效果器加到所选音轨（或主输出）；也可拖到音频轨、视频轨、乐器轨或效果链的任意位置。预设在效果链卡片里选。')));
  list.append(h('div', { class: 'lib-cols' }, nav, pane));
}
function builtinRow(i, sel) {
  const current = sel?.type === 'midi' && !laneInstrument(sel) ? builtinInstrument(sel) : null;
  return item({ icon: 'keys', name: i.name, hint: t(i.hint) + t(' · 内置'), active: current === i.id, drag: { kind: 'instrument', id: i.id, builtin: true }, action: sel?.type === 'midi' ? t('用于所选音轨') : t('新建乐器轨'), onAction: () => useInstrument(i.id) });
}
function item({ icon: ic, color, name, hint, active, drag, action, onAction }) {
  const el = h('div', { class: `lib-item ${active ? 'is-active' : ''}`, draggable: !!drag, tabindex: 0, role: 'listitem' },
    h('span', { class: 'lib-ic', style: color ? { color } : undefined, html: icon(ic, 16) }), h('div', { class: 'lib-text' }, h('div', { class: 'lib-name' }, name), h('div', { class: 'lib-hint' }, hint)), action ? btn(action, { cls: 'btn-soft btn-xs lib-action', onClick: (e) => { e.stopPropagation(); onAction?.(); } }) : null);
  if (drag) { el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-soundframes', JSON.stringify(drag)); e.dataTransfer.effectAllowed = 'copy'; el.classList.add('is-dragging'); }); el.addEventListener('dragend', () => el.classList.remove('is-dragging')); }
  el.addEventListener('dblclick', () => onAction?.());
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') onAction?.(); });
  return el;
}
async function useInstrument(inst, preset) {
  let l = lane(S.sel.lane);
  if (!l || l.type !== 'midi') { l = await addLane('midi'); if (!l) return; }
  await act.instrument(l.id, inst, preset);
  if (!regions().some((r) => r.lane === l.id)) newClipAt(l.id, S.position, typeof inst === 'string' ? inst : undefined);
}
