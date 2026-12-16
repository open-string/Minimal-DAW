// Parse the engine's float32 stereo WAV clips exactly (no decoder resampling or dithering).
import { t } from './i18n.js';
export function parseWav(buffer) {
  const v = new DataView(buffer);
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error(t('不是 WAV 文件'));
  let pos = 12, format = null, data = null;
  while (pos + 8 <= v.byteLength) {
    const id = tag(pos), size = v.getUint32(pos + 4, true);
    if (id === 'fmt ') {
      format = { code: v.getUint16(pos + 8, true), channels: v.getUint16(pos + 10, true), sampleRate: v.getUint32(pos + 12, true), bits: v.getUint16(pos + 22, true) };
      // WAVE_FORMAT_EXTENSIBLE: the real format code is the first field of the SubFormat GUID.
      if (format.code === 65534 && size >= 40) format.code = v.getUint16(pos + 8 + 24, true);
    }
    else if (id === 'data') { data = { offset: pos + 8, size: Math.min(size, v.byteLength - pos - 8) }; break; }
    pos += 8 + size + (size % 2);
  }
  if (!format || !data) throw new Error(t('WAV 缺少 fmt/data 块'));
  const { channels, sampleRate, bits } = format;
  const bytes = bits / 8;
  const frames = Math.floor(data.size / (bytes * channels));
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  if (format.code === 3 && bits === 32) {
    const f = new Float32Array(buffer, data.offset, frames * channels);
    for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) out[c][i] = f[i * channels + c];
  } else if (bits === 16) {
    const s = new Int16Array(buffer, data.offset, frames * channels);
    for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) out[c][i] = s[i * channels + c] / 32768;
  } else if (bits === 24) {
    const b = new Uint8Array(buffer, data.offset, frames * channels * 3);
    for (let i = 0; i < frames * channels; i++) { const x = (b[i * 3] | (b[i * 3 + 1] << 8) | (b[i * 3 + 2] << 16)) << 8 >> 8; out[i % channels][Math.floor(i / channels)] = x / 8388608; }
  } else throw new Error(t('不支持的 WAV 格式 ({code}/{bits}bit)', { code: format.code, bits }));
  return { sampleRate, channels, frames, data: out };
}
export function toAudioBuffer(ctx, parsed) {
  const buf = ctx.createBuffer(Math.max(2, parsed.channels), Math.max(1, parsed.frames), parsed.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) buf.copyToChannel(parsed.data[Math.min(c, parsed.channels - 1)], c);
  return buf;
}
