// VST3 presets for the chain cards. Two universal sources: `.vstpreset` files (the Steinberg
// container every VST3 host understands — shipped inside a bundle under Contents/Resources/Presets,
// or in the standard preset folders) and snapshots the user saves here, written as the same
// `.vstpreset` files so other hosts see them too. Applying a preset just restores the plugin state.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR, sha1, exists } from './util.mjs';

const HEADER = 48; // 'VST3' + int32 version + 32-char class id + int64 list offset
const safeName = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_').trim();

/** Parse a .vstpreset buffer: class id plus the component / controller chunks (base64) and the meta XML. */
export function parseVstPreset(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < HEADER || buf.toString('ascii', 0, 4) !== 'VST3') throw new Error('不是 VST3 预设文件');
  const classId = buf.toString('ascii', 8, 40).toUpperCase();
  const listOffset = Number(buf.readBigInt64LE(40));
  if (listOffset < HEADER || listOffset + 8 > buf.length || buf.toString('ascii', listOffset, listOffset + 4) !== 'List') throw new Error('预设文件的块列表损坏');
  const count = buf.readInt32LE(listOffset + 4);
  const out = { classId, component: undefined, controller: undefined, info: undefined };
  for (let i = 0; i < count; i++) {
    const at = listOffset + 8 + i * 20;
    if (at + 20 > buf.length) break;
    const id = buf.toString('ascii', at, at + 4);
    const offset = Number(buf.readBigInt64LE(at + 4)), size = Number(buf.readBigInt64LE(at + 12));
    if (offset < 0 || size < 0 || offset + size > buf.length) continue;
    const chunk = buf.subarray(offset, offset + size);
    if (id === 'Comp') out.component = chunk.toString('base64');
    else if (id === 'Cont') out.controller = size ? chunk.toString('base64') : undefined;
    else if (id === 'Info') out.info = chunk.toString('utf8');
  }
  return out;
}
/** Build a .vstpreset buffer around a plugin state ({component, controller} base64 strings). */
export function buildVstPreset({ classId, component, controller, pluginName = '', vendor = '' }) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const info = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<MetaInfo>\n\t<Attribute id="MediaType" value="VstPreset" type="string" flags="writeProtected"/>\n\t<Attribute id="PlugInName" value="${esc(pluginName)}" type="string" flags="writeProtected"/>\n\t<Attribute id="PlugInVendor" value="${esc(vendor)}" type="string" flags="writeProtected"/>\n</MetaInfo>\n`, 'utf8');
  const comp = Buffer.from(component || '', 'base64'), cont = Buffer.from(controller || '', 'base64');
  const header = Buffer.alloc(HEADER);
  header.write('VST3', 0, 'ascii'); header.writeInt32LE(1, 4); header.write(String(classId).toUpperCase().padEnd(32, '0').slice(0, 32), 8, 'ascii');
  const chunks = [['Comp', comp], ['Cont', cont], ['Info', info]];
  let offset = HEADER; const entries = [];
  for (const [id, data] of chunks) { entries.push([id, offset, data.length]); offset += data.length; }
  header.writeBigInt64LE(BigInt(offset), 40);
  const list = Buffer.alloc(8 + entries.length * 20);
  list.write('List', 0, 'ascii'); list.writeInt32LE(entries.length, 4);
  entries.forEach(([id, off, size], i) => { const at = 8 + i * 20; list.write(id, at, 'ascii'); list.writeBigInt64LE(BigInt(off), at + 4); list.writeBigInt64LE(BigInt(size), at + 12); });
  return Buffer.concat([header, ...chunks.map(([, d]) => d), list]);
}

/** Where presets for a plugin live, most authoritative first. */
export function presetRoots({ path: bundle, vendor, name }) {
  const roots = [];
  if (bundle) roots.push({ dir: path.join(bundle, 'Contents/Resources/Presets'), group: '出厂', mine: false });
  if (process.env.OPENSOUND_PRESET_DIR) roots.push({ dir: path.join(process.env.OPENSOUND_PRESET_DIR, name || ''), group: '出厂', mine: false });
  for (const base of [path.join(os.homedir(), 'Library/Audio/Presets'), '/Library/Audio/Presets']) {
    if (vendor && name) roots.push({ dir: path.join(base, safeName(vendor), safeName(name)), group: '预设库', mine: false });
  }
  roots.push({ dir: userPresetDir({ vendor, name }), group: '我的', mine: true });
  return roots;
}
export function userPresetDir({ vendor, name }) { return path.join(CONFIG_DIR, 'presets', safeName(vendor || 'VST3'), safeName(name || 'plugin')); }
function walk(dir, depth, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, 'zh'))) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 3) walk(full, depth + 1, out); }
    else if (e.name.toLowerCase().endsWith('.vstpreset')) out.push(full);
  }
}
/** Presets whose class id matches the plugin, deduplicated by name across the roots. */
export function listPresets(descriptor) {
  const cid = String(descriptor.cid || '').toUpperCase();
  const out = [];
  const seen = new Set();
  for (const root of presetRoots(descriptor)) {
    const files = [];
    walk(root.dir, 0, files);
    for (const file of files) {
      let header;
      try { const fd = fs.openSync(file, 'r'); header = Buffer.alloc(40); fs.readSync(fd, header, 0, 40, 0); fs.closeSync(fd); } catch { continue; }
      if (header.toString('ascii', 0, 4) !== 'VST3' || header.toString('ascii', 8, 40).toUpperCase() !== cid) continue;
      // Display name: the path inside the preset folder, minus the vendor / plugin folders every bundle repeats.
      const parts = path.relative(root.dir, file).replace(/\.vstpreset$/i, '').split(path.sep).filter((x) => x !== safeName(descriptor.vendor || '') && x !== safeName(descriptor.name || ''));
      const name = parts.join(' / ');
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ id: sha1(file), name, group: root.group, mine: root.mine, file });
    }
  }
  return out;
}
/** Read one preset file and check that it belongs to the plugin. */
export function loadPreset(file, cid) {
  const preset = parseVstPreset(fs.readFileSync(file));
  if (String(cid || '').toUpperCase() !== preset.classId) throw new Error('这个预设属于另一个插件');
  const state = { component: preset.component || '' };
  if (preset.controller) state.controller = preset.controller;
  return { state, name: path.basename(file, path.extname(file)) };
}
/** Write a user preset for the plugin; returns the file path. */
export function saveUserPreset(descriptor, name, state) {
  const dir = userPresetDir(descriptor);
  fs.mkdirSync(dir, { recursive: true });
  const clean = safeName(name).slice(0, 80) || '预设';
  const file = path.join(dir, `${clean}.vstpreset`);
  fs.writeFileSync(file, buildVstPreset({ classId: descriptor.cid, component: state.component, controller: state.controller, pluginName: descriptor.name, vendor: descriptor.vendor }));
  return file;
}
/** Delete a preset only if it is one of the user's own files under the DAW's preset folder. */
export function deleteUserPreset(descriptor, file) {
  const dir = userPresetDir(descriptor);
  const full = path.resolve(file);
  if (!full.startsWith(dir + path.sep) || !exists(full)) throw new Error('只能删除自己保存的预设');
  fs.unlinkSync(full);
}
