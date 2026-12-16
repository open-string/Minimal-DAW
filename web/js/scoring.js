// The editor offers an optional prompt template. Codex controls the project via MCP.
import { S, fmtTime, videoRegions } from './state.js';
import { btn, dialog, h, toast } from './ui.js';
import { t } from './i18n.js';
import { api, upload } from './api.js';

export const STUDIO = 'Minimal-DAW';

export function scoringSetup() {
  return h('details', { class: 'score-setup' },
    h('summary', {}, t('如何连接 Codex？')),
    h('p', {}, t('在仓库根目录运行下面的命令，重启 Codex，然后确认能调用 daw_status。')),
    h('code', {}, 'node bin/minimal-daw.mjs install --codex'));
}

export function scoringActions() {
  const input = h('input', { type: 'file', class: 'score-file', accept: '.mp4,.mov,.m4v,.webm', hidden: true });
  const drop = h('button', { type: 'button', class: 'score-tile score-import', onclick: () => input.click() },
    h('span', { class: 'score-symbol', 'aria-hidden': 'true' }, '+'),
    h('strong', {}, t('选择或拖入视频')), h('span', {}, 'MP4 · MOV · M4V · WebM'));
  const demo = h('button', { type: 'button', class: 'score-tile score-demo', onclick: () => start() },
    h('span', { class: 'score-duration' }, '00:19'),
    h('strong', {}, t('体验视频配乐')), h('span', {}, 'Sunday Sketch'));
  const note = h('p', { class: 'score-note', role: 'status' }, t('视频会复制到本机的新工程。单个文件最大 512 MB。'));
  const group = h('div', { class: 'score-actions' }, input, drop, demo, note);

  async function start(file) {
    if (S.open || drop.disabled) return;
    if (file && (!/\.(mp4|mov|m4v|webm)$/i.test(file.name) || file.size === 0 || file.size > 512 * 1024 * 1024)) {
      note.textContent = t('请选择 512 MB 以内的 MP4、MOV、M4V 或 WebM 视频。');
      return;
    }
    drop.disabled = demo.disabled = true;
    note.textContent = t('正在准备视频和音轨…');
    try {
      if (file) await upload(file, { score: true });
      else await api('POST', '/api/demo', { video: true, fresh: true }, { revision: S.revision });
    } catch (error) {
      note.textContent = t('无法打开视频，请检查文件和 FFmpeg。');
      toast('error', note.textContent, error.message);
    } finally {
      drop.disabled = demo.disabled = false;
    }
  }
  input.onchange = () => {
    const file = input.files[0];
    input.value = '';
    if (file) start(file);
  };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = e => {
    e.preventDefault();
    drop.classList.remove('is-over');
    const files = e.dataTransfer.files;
    if (files.length === 1) start(files[0]);
    else note.textContent = t('一次请选择一个视频。');
  };
  return group;
}

export function scoreBrief() {
  const clips = videoRegions();
  if (!clips.length) return;
  const project = S.path;
  const start = Math.min(...clips.map(r => r.at));
  const end = Math.max(...clips.map(r => r.at + r.dur));
  const hasMusic = S.project.regions.some(r => r.type === 'midi' && r.notes?.length);
  const brief = h('textarea', { class: 'input score-brief', rows: 7, 'aria-label': t('配乐提示词') });
  brief.value = [
    t('请用 Minimal-DAW 为当前工程的视频配乐。先用 daw_project_snapshot 核对时间线。'),
    t('画面从 {start} 到 {end}，当前速度为 {bpm} BPM。', { start: fmtTime(start), end: fmtTime(end), bpm: S.project.bpm }),
    hasMusic ? t('保留原有配器，让前半段的音符更稀疏，后半段再回到原来的节奏。') : t('用柔和的电钢琴开始，后半段加入低音，在最后一个画面结束前收尾。'),
    t('用可编辑的 MIDI 音轨编曲，给对白留出空间。保留工程中的视频原声，用 daw_export_score 导出不含原声的纯音乐 WAV，并告诉我文件路径。'),
    S.project.regions.some(r => r.type === 'audio') && t('工程中还有音频片段。若它们属于配乐，请用 music_tracks 指定全部音乐轨道，排除对白和现场声。'),
  ].filter(Boolean).join('\n');
  const copy = btn(t('复制提示词'), { icon: 'copy', kind: 'primary', onClick: async () => {
    if (S.path !== project) { toast('error', t('工程已切换，请重新打开配乐提示词。')); return; }
    try {
      await navigator.clipboard.writeText(brief.value);
      toast('ok', t('提示词已复制。'));
      d.close();
    } catch {
      brief.focus(); brief.select();
      toast('info', t('无法访问剪贴板。已选中提示词，可手动复制。'));
    }
  } });
  const d = dialog({ title: t('Codex 提示词'), width: 530, body: c => {
    c.append(h('p', { class: 'dialog-text' }, t('接入 Minimal-DAW 后，直接在 Codex 中描述当前视频和配乐要求即可。需要参考时，可选用下面的提示词。')), brief,
      h('div', { class: 'score-brief-actions' },
        btn(t('插入播放头时间'), { cls: 'btn-soft btn-sm', onClick: () => {
          brief.setRangeText(fmtTime(S.position), brief.selectionStart, brief.selectionEnd, 'end');
          brief.focus();
        } }), copy),
      scoringSetup(),
      h('p', { class: 'hint' }, t('复制只会写入剪贴板，不会自动发送视频或提示词。')));
  } });
}
