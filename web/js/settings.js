// Settings: audio output / microphone / recording, MIDI devices, interface preferences. Stored per browser.
import { STUDIO } from './scoring.js';
import { S, bus, save, load, SNAPS } from './state.js';
import { api, act } from './api.js';
import { engine } from './audio.js';
import { Recorder } from './record.js';
import { h, btn, dialog, meterBar, toast, numberField } from './ui.js';
import { icon } from './icons.js';
import { credits } from './credits.js';
import { initMidi, midiState, refreshMidi, setMidiEnabled } from './midi.js';
import { t, LANGS, DEFAULT_LANGUAGE } from './i18n.js';

export const DEFAULTS = { outputId: '', inputId: '', channels: 1, monitor: false, latencyMs: null, countIn: 1, clickWhileRecording: true, quantizeRecord: 0, midi: false, midiInputs: {}, theme: 'auto', language: DEFAULT_LANGUAGE, autoScroll: true, hints: true, keyboardOctave: 3 };
export function loadSettings() { S.settings = { ...DEFAULTS, ...(load('settings', {}) || {}) }; if (!S.settings.midiInputs) S.settings.midiInputs = {}; return S.settings; }
export function saveSettings(patch = {}) { Object.assign(S.settings, patch); save('settings', S.settings); bus.emit('settings', S.settings); }
export function applyTheme() {
  const t = S.settings?.theme || load('theme', 'auto');
  const dark = t === 'dark' || (t === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  bus.emit('theme', dark ? 'dark' : 'light');
}
export async function applySettings() {
  applyTheme();
  if (S.settings.outputId && engine.ctx) engine.setSink(S.settings.outputId).catch(() => {});
  if (S.settings.midi) initMidi();
}

export function openSettings(section = 'audio') {
  let paneController;
  const d = dialog({ title: t('设置'), width: 620, cls: 'settings', onClose: () => paneController?.abort(), body: (c) => {
    const nav = h('div', { class: 'settings-nav' });
    const pane = h('div', { class: 'settings-pane' });
    const sections = { audio: t('音频与录音'), midi: t('MIDI 设备'), ui: t('界面'), about: t('关于') };
    const show = key => {
      paneController?.abort();
      paneController = new AbortController();
      for (const b of nav.children) b.classList.toggle('is-active', b.dataset.key === key);
      const render = { audio: audioPane, midi: midiPane, ui: uiPane, about: aboutPane }[key];
      pane.replaceChildren(render(paneController.signal));
    };
    for (const [key, label] of Object.entries(sections)) nav.append(h('button', { class: 'settings-tab', type: 'button', dataset: { key }, onclick: () => show(key) }, label));
    c.append(h('div', { class: 'settings-body' }, nav, pane));
    show(section);
  }, actions: [{ label: t('完成'), primary: true }] });
  return d;
}
function field(label, control, hint) { return h('div', { class: 'settings-field' }, h('div', { class: 'settings-label' }, label), h('div', { class: 'settings-control' }, control, hint ? h('div', { class: 'hint' }, hint) : null)); }
function select(options, value, onChange) { const el = h('select', { class: 'select' }); for (const o of options) el.append(h('option', { value: o.value, selected: o.value === value }, o.label)); el.addEventListener('change', () => onChange(el.value)); return el; }
function check(label, value, onChange, hint) { return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!value, onchange: (e) => onChange(e.target.checked) }), label, hint ? h('span', { class: 'hint-inline' }, hint) : null); }

function audioPane(signal) {
  const s = S.settings;
  const root = h('div', { class: 'settings-section' });
  const canSelectOutput = typeof globalThis.AudioContext?.prototype?.setSinkId === 'function';
  const outSel = select([{ value: '', label: t('系统默认输出') }], s.outputId, async (v) => { try { await engine.setSink(v); saveSettings({ outputId: v }); toast('ok', t('已切换输出设备')); } catch (e) { outSel.value = s.outputId; toast('error', t('切换输出失败'), e.message); } });
  const inSel = select([{ value: '', label: t('系统默认麦克风') }], s.inputId, (v) => { saveSettings({ inputId: v }); if (probe) startProbe(); });
  const meter = meterBar();
  let probe = null;
  const testMic = btn(t('测试麦克风'), { cls: 'btn-soft btn-sm', disabled: !navigator.mediaDevices?.getUserMedia, onClick: () => probe ? stopProbe() : startProbe() });
  function stopProbe() {
    if (!probe) return;
    cancelAnimationFrame(probe.raf);
    probe.source?.disconnect();
    for (const track of probe.stream?.getTracks() || []) track.stop();
    probe = null; meter.set(0); testMic.textContent = t('测试麦克风');
  }
  async function startProbe() {
    stopProbe();
    const attempt = {};
    probe = attempt; testMic.textContent = t('停止测试');
    try {
      const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      if (s.inputId && s.inputId !== 'default') audio.deviceId = { exact: s.inputId };
      const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
      // Permission may arrive after the dialog closed or the input changed.
      if (probe !== attempt) { for (const track of stream.getTracks()) track.stop(); return; }
      attempt.stream = stream;
      await engine.ensure();
      if (probe !== attempt) return;
      fill();
      attempt.source = engine.ctx.createMediaStreamSource(stream);
      const an = engine.ctx.createAnalyser(); an.fftSize = 512; attempt.source.connect(an);
      const buf = new Float32Array(an.fftSize);
      const tick = () => {
        if (probe !== attempt) return;
        an.getFloatTimeDomainData(buf);
        let peak = 0;
        for (const value of buf) peak = Math.max(peak, Math.abs(value));
        meter.set(peak); attempt.raf = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) {
      if (probe !== attempt) return;
      stopProbe(); toast('error', t('无法打开麦克风'), e.message);
    }
  }
  signal.addEventListener('abort', stopProbe, { once: true });
  async function fill() {
    const dev = await Recorder.devices().catch(() => ({ inputs: [], outputs: [], supported: false }));
    for (const [sel, list, keep] of [[outSel, dev.outputs, s.outputId], [inSel, dev.inputs, s.inputId]]) {
      for (const o of [...sel.options].slice(1)) o.remove();
      for (const dv of list) if (dv.deviceId !== 'default') sel.append(h('option', { value: dv.deviceId, selected: dv.deviceId === keep }, dv.label || t('{kind}设备 {n}', { kind: sel === outSel ? t('输出') : t('输入'), n: sel.options.length })));
    }
    outSel.disabled = !canSelectOutput;
  }
  fill();
  navigator.mediaDevices?.addEventListener?.('devicechange', fill, { signal });
  root.append(
    h('h3', {}, t('播放')),
    field(t('输出设备'), outSel, canSelectOutput ? t('延迟约 {ms} ms', { ms: Math.round(engine.latencySeconds() * 1000) }) : t('此浏览器不支持选择输出设备（Chrome 110+ 支持），将使用系统默认输出。')),
    check(t('有 VST3 插件时用原生实时播放'), S.player?.enabled !== false, (v) => { act.nativePlayback(v).then(() => toast('ok', v ? t('原生实时播放已开启') : t('已改回冻结渲染试听'))).catch(() => {}); }, S.player?.available ? t('整条时间线在原生宿主里实时播放（系统默认输出），效果器改动立即生效；关闭则按冻结渲染试听') : t('需要先构建 VST3 宿主（scripts/install-web.sh）')),
    h('h3', {}, t('录音')),
    field(t('麦克风'), [inSel, h('div', { class: 'settings-row' }, testMic, h('div', { class: 'settings-meter' }, meter.el))], t('测试时会请求麦克风权限并显示电平，不保存录音。')),
    field(t('声道'), select([{ value: 1, label: t('单声道（人声、乐器）') }, { value: 2, label: t('立体声（键盘、接口的左右两路）') }], s.channels, (v) => saveSettings({ channels: Number(v) }))),
    check(t('录音时监听输入（从扬声器听到麦克风）'), s.monitor, (v) => saveSettings({ monitor: v }), t('用扬声器时可能啸叫，建议戴耳机')),
    field(t('数拍'), select([{ value: 0, label: t('不数拍，立即开始') }, { value: 1, label: t('1 小节') }, { value: 2, label: t('2 小节') }], s.countIn, (v) => saveSettings({ countIn: Number(v) })), t('按 R 开始录音前先响几拍节拍器，方便进入节奏。')),
    check(t('录音时打开节拍器'), s.clickWhileRecording, (v) => saveSettings({ clickWhileRecording: v })),
    field(t('录音延迟补偿'), latencyControl(), t('把录下来的声音往前挪，抵消设备延迟。留空为自动（按浏览器报告的输出延迟）。')),
    field(t('录音音符量化'), select([{ value: 0, label: t('不量化（保留演奏）') }, ...SNAPS.filter((x) => x.v).map((x) => ({ value: x.v, label: t(x.l) }))], s.quantizeRecord, (v) => saveSettings({ quantizeRecord: Number(v) })), t('用 ⌘K 音乐键盘或 MIDI 设备录音符时对齐到网格。')),
  );
  return root;
}
function latencyControl() {
  const s = S.settings;
  const input = h('input', { class: 'input input-num', type: 'text', inputmode: 'decimal', value: s.latencyMs == null ? '' : String(s.latencyMs), placeholder: t('自动'), style: { width: '90px' } });
  input.addEventListener('change', () => { const v = input.value.trim(); saveSettings({ latencyMs: v === '' ? null : Math.max(0, Math.min(500, Number(v) || 0)) }); });
  input.addEventListener('keydown', (e) => e.stopPropagation());
  return h('div', { class: 'settings-row' }, input, h('span', { class: 'unit' }, 'ms'), btn(t('自动'), { cls: 'btn-soft btn-sm', onClick: () => { input.value = ''; saveSettings({ latencyMs: null }); } }));
}
function midiPane(signal) {
  const s = S.settings;
  const root = h('div', { class: 'settings-section' });
  const list = h('div', { class: 'settings-list' });
  const last = h('div', { class: 'hint' });
  const render = () => {
    list.innerHTML = '';
    const m = midiState();
    if (!m.supported) { list.append(h('p', { class: 'hint' }, t('此浏览器不支持 Web MIDI。请使用 Chrome 或 Edge 连接 MIDI 键盘；⌘K 音乐键盘不受影响。'))); return; }
    if (!s.midi) { list.append(btn(t('启用 MIDI 设备'), { kind: 'primary', cls: 'btn-sm', onClick: async () => { saveSettings({ midi: true }); await initMidi(); render(); } }), h('p', { class: 'hint' }, t('浏览器会询问是否允许访问 MIDI 设备。'))); return; }
    if (m.error) list.append(h('p', { class: 'warn' }, t('无法访问 MIDI 设备：{error}', { error: m.error })));
    if (!m.inputs.length) list.append(h('p', { class: 'hint' }, t('没有检测到 MIDI 输入设备。插上设备后会自动出现。')));
    for (const i of m.inputs) list.append(h('label', { class: 'check settings-device' }, h('input', { type: 'checkbox', checked: s.midiInputs[i.id] !== false, onchange: (e) => { setMidiEnabled(i.id, e.target.checked); } }), h('span', { class: 'device-name' }, i.name || i.id), h('span', { class: 'hint-inline' }, `${i.manufacturer || ''} · ${i.state === 'connected' ? t('已连接') : t('已断开')}`)));
    last.textContent = m.last ? t('最近收到：{name} · {note}', { name: m.last.name, note: m.last.label }) : t('演奏设备时这里会显示收到的音符。');
  };
  render();
  const off1 = bus.on('midi', render), off2 = bus.on('midi-activity', render);
  root.append(h('h3', {}, t('MIDI 输入')), list, last, h('div', { class: 'settings-row' }, btn(t('重新检测'), { cls: 'btn-soft btn-sm', onClick: () => s.midi ? initMidi() : refreshMidi() })), h('p', { class: 'hint' }, t('MIDI 设备演奏当前选中的乐器轨；按 R 录音时会记录为音符。延音踏板（CC64）会被识别。')));
  signal.addEventListener('abort', () => { off1(); off2(); }, { once: true });
  return root;
}
function uiPane() {
  const s = S.settings;
  const root = h('div', { class: 'settings-section' });
  root.append(
    h('h3', {}, t('外观')),
    field(t('主题'), select([{ value: 'auto', label: t('跟随系统') }, { value: 'light', label: t('浅色') }, { value: 'dark', label: t('深色') }], s.theme, (v) => { saveSettings({ theme: v }); save('theme', v); applyTheme(); })),
    field(t('语言'), select(LANGS.map((l) => ({ value: l.value, label: t(l.label) })), s.language || DEFAULT_LANGUAGE, (v) => { saveSettings({ language: v }); location.reload(); }), t('界面默认使用英文。可选择中文或跟随浏览器；切换后页面会重新载入。')),
    h('h3', {}, t('编辑')),
    field(t('默认吸附网格'), select(SNAPS.map((x) => ({ value: x.v, label: t(x.l) })), S.ui.snap, (v) => { S.ui.snap = Number(v); save('snap', S.ui.snap); bus.emit('ui', {}); })),
    field(t('音乐键盘起始八度'), select([1, 2, 3, 4, 5].map((o) => ({ value: o, label: `C${o}` })), s.keyboardOctave, (v) => saveSettings({ keyboardOctave: Number(v) })), t('GarageBand 风格：A 键 = 该八度的 C，Z / X 切换八度。')),
    check(t('播放时自动滚动时间线'), s.autoScroll, (v) => saveSettings({ autoScroll: v })),
    check(t('显示新手提示'), s.hints, (v) => saveSettings({ hints: v }), t('空音轨里的引导文字和状态栏提示')),
  );
  return root;
}
function aboutPane() {
  const root = h('div', { class: 'settings-section' });
  const info = h('div', { class: 'hint' }, t('正在检查…'));
  api('GET', '/api/doctor').then((d) => { info.innerHTML = ''; info.append(h('div', {}, t('引擎：{engine}', { engine: (d.engine || t('未找到')) + (d.engineVersion ? ' v' + d.engineVersion : '') })), h('div', {}, t('VST3 宿主：{state}', { state: (d.host ? t('可用') : t('未构建（scripts/install-web.sh）')) + (d.capabilities?.editor ? t(' · 支持打开插件窗口') : '') })), ...(d.tools || []).map((tool) => h('div', {}, t('{tool}：{path}', { tool: tool.tool, path: tool.available ? tool.path : t('未找到') }))), h('div', {}, `Node ${d.node} · ${d.platform}`)); }).catch((e) => { info.textContent = e.message; });
  root.append(h('h3', {}, `${STUDIO} ${S.version}`), ...credits(), info, h('p', { class: 'hint' }, t('按 ? 查看快捷键。命令行工具为 minimal-daw，Codex 通过 daw_* 工具编辑工程。')));
  return root;
}
