// Keep the project menu and Settings > About in sync.
import { h } from './ui.js';
import { t } from './i18n.js';

export function credits() {
  return [
    h('p', { class: 'dialog-text' }, t('直接在 Codex 中为视频编曲，导出纯音乐 WAV。也可在浏览器中对照画面试听、编辑 MIDI 和调整混音。')),
    h('p', { class: 'hint' }, t('Apache-2.0 · 工程保存在本机。接入的智能助手或插件可能按各自的隐私政策处理数据。')),
    h('p', { class: 'hint' }, t('本项目独立开发，与 OpenAI 无隶属、赞助或背书关系。Codex 是 OpenAI 的商标。')),
    h('div', { class: 'plugin-credit hint' },
      h('img', { src: 'third-party/vst-compatible.png', width: 76, alt: 'VST® Compatible' }),
      h('span', {}, 'VST is a registered trademark of Steinberg Media Technologies GmbH.')),
  ];
}
