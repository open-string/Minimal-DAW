// Welcome screen and dialogs: new/open project, import, export, VST3 scan, shortcuts, about.
import { S, bus, lanes, fmtTime, duration, bars, save, load } from './state.js';
import { act, api } from './api.js';
import { h, btn, dialog, confirm, toast, numberField } from './ui.js';
import { icon } from './icons.js';
import { STUDIO, scoringActions, scoringSetup } from './scoring.js';
import { credits } from './credits.js';
import { t, serverText } from './i18n.js';

export function renderWelcome(root) {
  root.innerHTML = '';
  const recent = S.recent || [];
  const card = h('div', { class: 'welcome-card' },
    h('img', { class: 'welcome-logo', src: 'mark.svg', alt: '' }),
    h('h1', {}, STUDIO),
    h('p', { class: 'welcome-sub' }, t('在 Codex 中描述视频和想要的风格，让它完成编曲并导出纯音乐 WAV。')),
    scoringSetup(),
    scoringActions(),
    h('div', { class: 'welcome-actions' },
      btn(t('打开示例 · 纯音频'), { icon: 'keys', cls: 'btn-soft audio-demo', onClick: () => act.demo().catch(() => {}) }),
      btn(t('新建项目…'), { icon: 'plus', cls: 'btn-soft', onClick: () => newProjectDialog() }),
      btn(t('打开项目…'), { icon: 'folder', cls: 'btn-soft', onClick: () => openProjectDialog() })),
    recent.length ? h('div', { class: 'welcome-recent' }, h('h3', {}, t('最近打开')), ...recent.slice(0, 6).map((r) => h('button', { class: 'recent-item', type: 'button', onclick: () => act.open(r.path).catch((e) => toast('error', e.message)) }, h('span', { html: icon('folder', 14) }), h('span', { class: 'recent-name' }, r.name), h('span', { class: 'recent-path' }, shortPath(r.path))))) : null,
    h('p', { class: 'welcome-foot' }, t('想对着画面试听或微调音符时，可以在这里打开工程。')),
  );
  root.append(card);
}
function shortPath(p) { return p.replace(/^\/Users\/[^/]+/, '~').replace(/\/soundframes\.json$/, ''); }

export function newProjectDialog() {
  const name = h('input', { class: 'input', type: 'text', value: t('我的歌'), placeholder: t('项目名称') });
  const parent = h('input', { class: 'input', type: 'text', value: S.projectsDir, placeholder: t('存放位置') });
  let bpm = 120, nbars = 16;
  dialog({ title: t('新建项目'), width: 460, body: (c) => {
    c.append(h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('名称')), name),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('存放位置（会创建同名文件夹）')), h('div', { class: 'field-row' }, parent, btn(t('选择…'), { cls: 'btn-soft btn-sm', onClick: async () => { const r = await act.choose({ kind: 'folder', folder: true, prompt: t('选择存放项目的文件夹') }).catch(() => null); if (r?.paths?.[0]) parent.value = r.paths[0]; } }))),
      h('div', { class: 'field-row two' }, numberField({ value: bpm, min: 30, max: 300, label: t('速度'), unit: 'BPM', onCommit: (v) => { bpm = v; } }), numberField({ value: nbars, min: 1, max: 512, label: t('长度'), unit: t('小节'), onCommit: (v) => { nbars = Math.round(v); } })),
      h('p', { class: 'hint' }, t('新项目自带一条音频轨和一条乐器轨。项目会自动保存到一个文件夹里（soundframes.json + 素材）。')));
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') c.closest('.dialog').querySelector('.btn-primary')?.click(); });
  }, actions: [{ label: t('取消') }, { label: t('创建'), primary: true, onClick: async () => { c(); try { await act.create({ name: name.value.trim() || t('新项目'), parent: parent.value.trim() || undefined, bpm, bars: nbars }); } catch (e) { toast('error', e.message); return false; } } }] });
  function c() { for (const f of document.querySelectorAll('.dialog input.input-num')) f.dispatchEvent(new Event('change')); }
}
export async function openProjectDialog() {
  // Prefer the native chooser; fall back to a simple folder browser.
  const r = await act.choose({ kind: 'project', prompt: t('选择项目文件夹或 soundframes.json') }).catch(() => ({ supported: false }));
  if (r.supported) { if (r.paths?.[0]) act.open(r.paths[0]).catch((e) => toast('error', e.message)); return; }
  browseDialog({ title: t('打开项目'), pick: 'project', onPick: (p) => act.open(p).catch((e) => toast('error', e.message)) });
}
export function browseDialog({ title, pick, onPick, start }) {
  let dir = start || S.projectsDir;
  const listEl = h('div', { class: 'browse-list' });
  const pathEl = h('div', { class: 'browse-path' });
  const d = dialog({ title, width: 520, body: (c) => { c.append(pathEl, listEl); load(); }, actions: [{ label: t('取消') }] });
  async function load() {
    const r = await api('GET', `/api/browse?dir=${encodeURIComponent(dir)}`).catch((e) => ({ error: e.message, items: [] }));
    pathEl.innerHTML = ''; pathEl.append(btn(t('上一级'), { icon: 'chevron', cls: 'btn-ghost btn-sm', onClick: () => { dir = r.parent; load(); } }), h('span', { class: 'browse-dir' }, r.dir || dir));
    listEl.innerHTML = '';
    if (r.error) { listEl.append(h('p', { class: 'hint' }, r.error)); return; }
    for (const it of r.items) {
      if (pick === 'project' && !it.dir) continue;
      if (pick === 'audio' && it.dir === false && !/\.(wav|aiff?|mp3|m4a|flac|ogg|caf)$/i.test(it.name)) continue;
      if (pick === 'midi' && it.dir === false && !/\.midi?$/i.test(it.name)) continue;
      const row = h('button', { class: `browse-item ${it.project ? 'is-project' : ''}`, type: 'button' }, h('span', { html: icon(it.project ? 'wave' : it.dir ? 'folder' : 'file', 15) }), h('span', {}, it.name), it.project ? h('span', { class: 'browse-tag' }, t('项目')) : null);
      row.addEventListener('click', () => { if (it.project && pick === 'project') { d.close(); onPick(it.path); } else if (it.dir) { dir = it.path; load(); } else { d.close(); onPick(it.path); } });
      listEl.append(row);
    }
    if (!listEl.children.length) listEl.append(h('p', { class: 'hint' }, t('这里没有可选的内容')));
  }
}
export function importDialog(kind, { lane, at, target } = {}) {
  const l = lanes().find((x) => x.id === (lane || S.sel.lane));
  const desc = { audio: [t('导入音频'), 'wav / aiff / mp3 / m4a / flac …', 'audio'], video: [t('导入视频'), t('mp4 / mov / m4v / webm … 画面在编辑区右下角预览，声音进混音'), 'video'], midi: [t('导入 MIDI'), t('.mid 文件会变成可编辑的音符'), 'midi'], vst3: [t('导入 VST3 插件'), t('选择 .vst3 文件加入效果链'), 'vst3'] };
  const rows = (kind ? [kind] : ['audio', 'video', 'midi', 'vst3']).map((k) => {
    const [title, hint] = desc[k];
    return h('button', { class: 'import-row', type: 'button', onclick: () => go(k) }, h('span', { html: icon(k === 'audio' ? 'wave' : k === 'video' ? 'film' : k === 'midi' ? 'keys' : 'plug', 18) }), h('div', {}, h('div', { class: 'import-title' }, title), h('div', { class: 'hint' }, hint)));
  });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true });
  const d = dialog({ title: kind ? desc[kind][0] : t('导入'), width: 420, body: (c) => { c.append(...rows, h('p', { class: 'hint' }, t('目标：{target} · 位置 {at} · 也可以直接把文件拖到时间线上', { target: target === 'master' ? t('主输出效果链') : l ? l.name : t('自动选择音轨'), at: fmtTime(at ?? S.position) })), fileInput); } });
  async function go(k) {
    if (k === 'vst3') {
      const r = await act.choose({ kind: 'vst3', prompt: t('选择 .vst3 插件'), multiple: true }).catch(() => ({ supported: false }));
      if (!r.supported) { toast('info', t('请在 macOS 上使用原生选择器，或把 .vst3 放到 /Library/Audio/Plug-Ins/VST3 后扫描。')); return; }
      d.close(); if (!r.paths?.length) return;
      const res = await act.vstScan(r.paths); const fx = (res?.found || []).filter((x) => !x.instrument);
      if (target && fx.length) act.vstAdd(target, fx.map((x) => `${x.path}:${x.cid}`));
      else if (res) toast('ok', t('已加入 {n} 个插件到音色库', { n: res.found.length }));
      return;
    }
    const r = await act.choose({ kind: k, prompt: desc[k][0], multiple: true }).catch(() => ({ supported: false }));
    if (r.supported) { d.close(); if (r.paths?.length) importPaths(r.paths, k); return; }
    fileInput.accept = k === 'midi' ? '.mid,.midi' : k === 'video' ? 'video/*,.mp4,.mov,.m4v,.webm,.mkv' : 'audio/*';
    fileInput.onchange = async () => { d.close(); for (const f of fileInput.files) { const res = await act.upload(f, { kind: k, lane: l?.id, at: at ?? S.position }).catch(() => null); if (res?.region) bus.emit('select-region', res.region.id); } };
    fileInput.click();
  }
  async function importPaths(paths, k) {
    const res = await act.importPaths(paths, { kind: k, lane: l && l.type === k ? l.id : undefined, at: at ?? S.position }).catch(() => null);
    if (res?.regions?.length) { toast('ok', t('已导入 {n} 个片段', { n: res.regions.length })); bus.emit('select-region', res.regions[res.regions.length - 1].id); }
  }
}
export function exportDialog() {
  if (!S.project) return;
  const p = S.project;
  let stems = load('export.stems', true), normalize = !!p.master.normalize, lufs = p.master.target_lufs, ceiling = p.master.ceiling;
  const defaultOut = `${S.path.replace(/\/soundframes\.json$/, '')}/exports/${p.name.replace(/[\\/:*?"<>|]/g, '_')}.wav`;
  const output = h('input', { class: 'input', type: 'text', value: defaultOut });
  const normBox = h('div', { class: 'export-norm', hidden: !normalize });
  const d = dialog({ title: t('导出混音'), width: 520, body: (c) => {
    c.append(
      h('div', { class: 'export-meta' }, h('span', {}, t('WAV · 48 kHz · 24 bit · 立体声')), h('span', {}, t('{n} 小节 · {time}', { n: bars(), time: fmtTime(duration()) }))),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('保存到')), h('div', { class: 'field-row' }, output, btn(t('选择…'), { cls: 'btn-soft btn-sm', onClick: async () => { const r = await act.choose({ save: true, prompt: t('导出混音'), defaultName: output.value.split('/').pop() }).catch(() => null); if (r?.paths?.[0]) output.value = r.paths[0].endsWith('.wav') ? r.paths[0] : r.paths[0] + '.wav'; } }))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: stems, onchange: (e) => { stems = e.target.checked; save('export.stems', stems); } }), t('同时导出每条音轨的独立 WAV（分轨）')),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: normalize, onchange: (e) => { normalize = e.target.checked; normBox.hidden = !normalize; } }), t('规范化响度'), h('span', { class: 'hint-inline' }, t('把整体响度调到流媒体常用的目标值'))),
      normBox,
      h('p', { class: 'hint' }, t('导出整个项目。分轨包含各音轨的音量、左右、静音和独奏，不含主输出效果。节拍器不会进入文件。') + (S.freeze.masterFx || Object.keys(S.freeze.lanes).length ? t(' VST3 效果会在导出时完整处理。') : '')));
    normBox.append(h('div', { class: 'field-row two' }, numberField({ value: lufs, min: -24, max: -9, step: 1, label: t('目标响度'), unit: 'LUFS', onCommit: (v) => { lufs = v; } }), numberField({ value: ceiling, min: -6, max: -0.1, step: 0.1, label: t('峰值上限'), unit: 'dBTP', format: (v) => v.toFixed(1), onCommit: (v) => { ceiling = v; } })));
  }, actions: [{ label: t('取消') }, { label: t('导出'), primary: true, keep: true, onClick: async (close) => {
    for (const f of document.querySelectorAll('.dialog input.input-num')) f.dispatchEvent(new Event('change'));
    close();
    const prog = progressDialog(t('正在导出…'));
    try {
      const r = await act.export({ output: output.value.trim() || undefined, stems, normalize, targetLufs: normalize ? lufs : undefined, ceiling: normalize ? ceiling : undefined });
      prog.close();
      reportDialog(r.result);
    } catch (e) { prog.close(); toast('error', t('导出失败'), e.message); }
  } }] });
}
export function progressDialog(title) {
  const bar = h('div', { class: 'progress' }, h('div', { class: 'progress-fill', style: { width: '3%' } }));
  const msg = h('div', { class: 'hint' }, t('准备中…'));
  const off = bus.on('progress', (d) => { if (d.task === 'export' || d.task === 'prepare' || d.task === 'freeze') { bar.firstChild.style.width = Math.max(3, d.fraction * 100) + '%'; msg.textContent = serverText(d.message); } });
  const d = dialog({ title, width: 380, body: (c) => c.append(bar, msg), onClose: off });
  return d;
}
export function reportDialog(r) {
  const a = r.analysis || {};
  const metric = (label, v, unit) => h('div', { class: 'metric' }, h('div', { class: 'metric-label' }, label), h('div', { class: 'metric-value' }, v == null ? '—' : v.toFixed(1)), h('div', { class: 'metric-unit' }, unit));
  const clipped = (a.true_peak != null && a.true_peak >= 0) || (r.pre_export_peak_dbfs != null && r.pre_export_peak_dbfs >= 0 && !r.normalized);
  dialog({ title: t('混音已导出'), width: 460, body: (c) => {
    c.append(h('div', { class: 'metrics' }, metric(t('响度'), a.lufs, 'LUFS'), metric(t('真峰值'), a.true_peak, 'dBTP'), metric(t('响度范围'), a.lra, 'LU')));
    if (clipped) c.append(h('p', { class: 'warn' }, t('混音到达 0 dBFS，可能有削波。降低音轨或主输出音量后重新导出。')));
    c.append(h('p', { class: 'hint' }, `${r.output}`), h('p', { class: 'hint' }, t('WAV · 48 kHz · 24 bit · {time}{stems} · 读数来自实际导出的文件', { time: fmtTime(r.duration), stems: r.stems?.length ? t(' · {n} 个分轨', { n: r.stems.length }) : '' })));
  }, actions: [{ label: t('在 Finder 中显示'), onClick: () => { act.reveal(r.output); return false; } }, { label: t('完成'), primary: true }] });
}
export function vstScanDialog() {
  if (!S.vstHost) { toast('info', t('VST3 宿主未构建'), t('在 macOS 上运行 scripts/install-web.sh 构建 soundframes-host 后即可扫描。')); return; }
  const d = dialog({ title: t('扫描 VST3'), width: 440, body: (c) => { c.append(h('p', { class: 'dialog-text' }, t('将扫描 /Library/Audio/Plug-Ins/VST3 与 ~/Library/Audio/Plug-Ins/VST3。每个插件在独立进程中打开，单个插件失败或超时会被跳过。'))); } , actions: [{ label: t('取消') }, { label: t('开始扫描'), primary: true, onClick: async () => { const r = await act.vstScan().catch(() => null); if (r) toast(r.failures.length ? 'info' : 'ok', t('扫描完成：{n} 个 VST3', { n: r.library.length }), r.failures.join('\n') || undefined); } }] });
}
export function shortcutsDialog() {
  const rows = [[t('空格'), t('播放 / 暂停')], ['R', t('录音（音频轨用麦克风，乐器轨录音符）')], ['Enter', t('停止并回到开头')], ['⌘K', t('音乐键盘：用电脑键盘演奏')], ['← / →', t('后退 / 前进一小节')], [t('L 或 C'), t('循环播放')], ['K / ⇧K', t('节拍器 / 数拍')], ['M / S', t('静音 / 独奏选中音轨')], ['1 / 2 / 3', t('轨道 / 钢琴卷帘 / 混音器')], [t('4 或 Y / E'), t('左栏 / 编辑区')], [t('拖动音轨图标'), t('上下调整音轨顺序')], ['⌘Z / ⇧⌘Z', t('撤销 / 重做')], ['⌘D', t('复制片段或音符到后面')], ['T', t('在播放头拆分片段')], ['⌫', t('删除选中')], ['⌘A', t('全选音符')], ['⌘C / ⌘V', t('复制 / 粘贴音符')], [t('方向键'), t('移动选中片段或音符（Shift 更大步）')], ['A / I', t('新建音频轨 / 乐器轨')], [t('拖入 mp4 / mov'), t('视频轨：画面在编辑区右下角的预览窗跟随播放头，声音进混音')], ['N', t('在播放头新建片段')], ['⌘I', t('导入')], ['⇧⌘E', t('导出')], ['⌘,', t('设置')], ['+ / - / F', t('缩放 / 适合窗口')], [t('⌘ + 滚轮'), t('缩放')], [t('Shift + 拖标尺'), t('设置循环范围')], [t('Alt + 拖片段'), t('拖出一份副本')], [t('钢琴卷帘：画笔拖动'), t('画音符并拖出长度')], [t('钢琴卷帘：力度栏'), t('拖手柄或涂抹改力度')], [t('钢琴卷帘：拖两端'), t('改长度')], ['P / V', t('画笔 / 选择模式')], ['?', t('本帮助')]];
  dialog({ title: t('快捷键与上手'), width: 560, body: (c) => {
    c.append(h('div', { class: 'help-steps' }, h('b', {}, t('三步上手：')), t('① 添加音轨 → ② 拖入声音、按 R 录音或双击写音符 → ③ 空格试听，导出 WAV。')),
      h('div', { class: 'shortcuts' }, ...rows.map(([k, v]) => h('div', { class: 'shortcut' }, h('kbd', {}, k), h('span', {}, v)))),
      h('p', { class: 'hint' }, t('在 Codex 中可以直接要求编曲、修改和导出纯音乐 WAV。按空格可在浏览器里对照画面试听。')));
  }, actions: [{ label: t('知道了'), primary: true }] });
}
export function aboutDialog() {
  dialog({
    title: t('关于 Minimal-DAW'), width: 420,
    body: (c) => c.append(h('strong', {}, `${STUDIO} ${S.version}`), ...credits()),
    actions: [{ label: t('好'), primary: true }],
  });
}
