// Local HTTP server: static web app, JSON API, Server-Sent Events and clip streaming.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { APP_NAME, ROOT, VERSION, STATE_FILE, DEFAULT_PORT, writeJSON, readJSON, recentProjects, chooseFiles, reveal, openInBrowser, PROJECTS_DIR, exists, log } from './util.mjs';
import { Session, INSTRUMENTS } from './session.mjs';
import { createScore } from './score.mjs';
import { exportScore } from './score-export.mjs';
import { EngineError, doctor } from './engine.mjs';
import * as vst from './vst.mjs';
import { BrowserBridge } from './browser.mjs';
import { TOOLS, settingsSchema } from './agent-tools.mjs';
import { validate } from './schema.mjs';
import { describeVst, setVstParameters, probeVst } from './vst-control.mjs';
import { sfxSemantics } from './vst-semantics.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8' };
const WEB = path.join(ROOT, 'web');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export async function startServer({ port = DEFAULT_PORT, host = '127.0.0.1', project, open = false, quiet = false } = {}) {
  const session = new Session();
  const clients = new Set();
  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) { try { c.write(payload); } catch {} }
  };
  const browser = new BrowserBridge(broadcast);
  for (const ev of ['state', 'plan', 'plan-error', 'freeze', 'progress', 'status', 'toast', 'transport', 'transport-state', 'ui', 'library', 'exported', 'closed', 'live', 'player']) session.on(ev, (d) => broadcast(ev, d));
  session.hostCaps = await vst.hostCapabilities();

  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, pattern: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readBody = (req, limit = 4 * 1024 * 1024) => new Promise((resolve, reject) => { const chunks = []; let size = 0; req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, '请求体过大')); chunks.length = 0; } else chunks.push(c); }); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject); });
  const readJSONBody = async (req) => { const b = await readBody(req); if (!b.length) return {}; try { return JSON.parse(b.toString('utf8')); } catch { throw new HttpError(400, '请求体不是合法 JSON'); } };
  const num = (v, d) => (v === undefined || v === null || v === '' ? d : Number(v));

  // ----- status / project lifecycle -----
  route('GET', '/api/status', async () => ({ ...session.snapshot(), version: VERSION, port, url: `http://${host}:${port}`, pid: process.pid, clients: clients.size }));
  route('GET', '/api/doctor', async () => ({ ...(await doctor()), host: vst.hostAvailable(), capabilities: await vst.hostCapabilities() }));
  route('GET', '/api/recent', async () => ({ recent: recentProjects(), projectsDir: PROJECTS_DIR }));
  route('GET', '/api/instruments', async () => ({ instruments: INSTRUMENTS }));
  route('POST', '/api/open', async (req) => { const b = await readJSONBody(req); if (!b.path) throw new HttpError(400, '缺少 path'); return session.openProject(b.path); });
  route('POST', '/api/new', async (req) => {
    const b = await readJSONBody(req);
    let dir = b.dir;
    if (!dir) { const name = (b.name || '新项目').replace(/[\\/:*?"<>|]/g, '_'); dir = path.join(b.parent || PROJECTS_DIR, name); let n = 2; while (exists(dir)) dir = path.join(b.parent || PROJECTS_DIR, `${name} ${n++}`); }
    return session.createProject(dir, { name: b.name, bpm: num(b.bpm, 120), bars: num(b.bars, 16) });
  });
  route('POST', '/api/demo', async (req) => {
    const b = await readJSONBody(req);
    if (b.video === true) return session.openProject(await createScore());
    return session.openDemo({ fresh: !!b.fresh });
  });
  route('POST', '/api/score', async (req, _params, url) => {
    if (session.open) throw new HttpError(409, 'Close the current project before starting a video score.');
    const filename = url.searchParams.get('name') || '';
    const data = await readBody(req, 512 * 1024 * 1024);
    if (!data.length) throw new HttpError(400, 'Empty video file');
    return session.openProject(await createScore({ filename, data }));
  });
  route('POST', '/api/score/file', async (req) => {
    const body = await readJSONBody(req);
    validate(TOOLS.find(t => t.name === 'daw_score_video').inputSchema, body);
    const file = await createScore({ sourcePath: body.path });
    const { project, revision } = await session.openProject(file);
    const picture = project.regions.find(r => r.type === 'video');
    return {
      path: file, name: project.name, revision, bpm: project.bpm, bars: project.bars,
      videoDurationSeconds: picture.dur, projectDurationSeconds: session.duration(project),
      videoClipId: picture.id, videoTrackId: picture.lane,
      audioTrackId: project.lanes.find(l => l.type === 'audio').id,
      midiTrackId: project.lanes.find(l => l.type === 'midi').id,
    };
  });
  route('POST', '/api/close', async () => { await session.closeProject(); return { ok: true }; });
  route('GET', '/api/project', async () => { session.requireOpen(); return { path: session.file, project: session.project, revision: session.revision }; });
  route('POST', '/api/save', async () => session.saveProject());
  route('PUT', '/api/project', async (req) => { const b = await readJSONBody(req); return { project: await session.replace(b.project, { label: b.label }), revision: session.revision }; });
  route('POST', '/api/command', async (req) => {
    const b = await readJSONBody(req);
    if (!Array.isArray(b.args) || !b.args.length) throw new HttpError(400, 'args 必须是非空数组');
    const verb = String(b.args[0]);
    if (['init', 'mcp', 'put', 'render', 'prepare', 'help', 'doctor'].includes(verb)) throw new HttpError(400, `不能通过 /api/command 调用 ${verb}`);
    const r = await session.command(b.args, { label: b.label });
    return { result: r, revision: session.revision };
  });
  route('POST', '/api/batch', async (req) => { const b = await readJSONBody(req); return session.batch(b.commands, { label: b.label, dryRun: b.dry_run }); });
  route('POST', '/api/undo', async () => ({ project: await session.undo(), revision: session.revision }));
  route('POST', '/api/redo', async () => ({ project: await session.redo(), revision: session.revision }));
  route('POST', '/api/prepare', async () => { session.schedulePrepare(0); return { ok: true }; });
  route('GET', '/api/plan', async () => ({ plan: session.planSummary(), freeze: session.freezeSummary() }));

  // ----- edits -----
  route('POST', '/api/lane', async (req) => { const b = await readJSONBody(req); if (!['audio', 'midi', 'video'].includes(b.type)) throw new HttpError(400, '未知轨道类型'); return { lane: await session.addLane(b.type, b.name), revision: session.revision }; });
  route('PATCH', '/api/lane/:id', async (req, p) => { const b = await readJSONBody(req); const fields = pick(b, ['name', 'gain', 'pan', 'muted', 'solo']); await session.setLane(p.id, fields, b.label); return { ok: true, revision: session.revision }; });
  route('POST', '/api/lane/:id/move', async (req, p) => { const b = await readJSONBody(req); await session.moveLane(p.id, b.before || null); return { ok: true, revision: session.revision }; });
  route('DELETE', '/api/lane/:id', async (req, p, url) => { await session.removeLane(p.id, { force: url.searchParams.get('force') === '1' }); return { ok: true, revision: session.revision }; });
  route('POST', '/api/lane/:id/instrument', async (req, p) => { const b = await readJSONBody(req); await session.setInstrument(p.id, b.instrument, b.preset); return { ok: true, revision: session.revision }; });
  route('POST', '/api/region/midi', async (req) => { const b = await readJSONBody(req); return { region: await session.newMidi(b), revision: session.revision }; });
  route('PATCH', '/api/region/:id', async (req, p) => { const b = await readJSONBody(req); const fields = pick(b, ['name', 'lane', 'at', 'dur', 'offset', 'gain', 'loop', 'fade_in', 'fade_out', 'instrument']); await session.setRegion(p.id, fields, b.label); return { ok: true, revision: session.revision }; });
  route('PUT', '/api/region/:id/notes', async (req, p) => {
    const b = await readJSONBody(req);
    if (!Array.isArray(b?.notes)) throw new HttpError(400, 'Provide a notes array. Use [] to clear all notes.');
    await session.setNotes(p.id, b.notes, b.label);
    return { ok: true, revision: session.revision };
  });
  route('POST', '/api/region/:id/duplicate', async (req, p) => { const b = await readJSONBody(req); return { region: await session.duplicateRegion(p.id, b.at), revision: session.revision }; });
  route('POST', '/api/region/:id/split', async (req, p) => { const b = await readJSONBody(req); return { region: await session.splitRegion(p.id, num(b.at, 0)), revision: session.revision }; });
  route('DELETE', '/api/region/:id', async (req, p) => { await session.removeRegions(p.id.split(',')); return { ok: true, revision: session.revision }; });
  route('POST', '/api/master', async (req) => { const b = await readJSONBody(req); await session.setMaster(pick(b, ['gain', 'normalize', 'target_lufs', 'ceiling']), b.label); return { ok: true, revision: session.revision }; });
  route('POST', '/api/loop', async (req) => { const b = await readJSONBody(req); await session.setLoop(pick(b, ['enabled', 'start', 'end']), b.label); return { ok: true, revision: session.revision }; });
  route('POST', '/api/tempo', async (req) => { const b = await readJSONBody(req); await session.setTempo(b.bpm); return { ok: true, revision: session.revision }; });
  route('POST', '/api/bars', async (req) => { const b = await readJSONBody(req); await session.setBars(b.bars); return { ok: true, revision: session.revision }; });
  route('POST', '/api/name', async (req) => { const b = await readJSONBody(req); await session.mutate('重命名项目', (p) => { p.name = String(b.name || '').trim() || p.name; }); return { ok: true }; });

  // ----- import -----
  route('POST', '/api/import', async (req) => {
    const b = await readJSONBody(req);
    const paths = b.paths || (b.path ? [b.path] : []);
    if (!paths.length) throw new HttpError(400, '缺少文件路径');
    const regions = await session.importFiles(paths, b.kind, { lane: b.lane, at: num(b.at, 0), name: b.name });
    return { regions, revision: session.revision };
  });
  route('POST', '/api/upload', async (req, p, url) => {
    const buffer = await readBody(req, 512 * 1024 * 1024);
    if (!buffer.length) throw new HttpError(400, '空文件');
    if (buffer.length > 512 * 1024 * 1024) throw new HttpError(413, '文件超过 512 MB');
    const name = url.searchParams.get('name') || 'import';
    const region = await session.importBuffer(name, buffer, url.searchParams.get('kind') || undefined, { lane: url.searchParams.get('lane') || undefined, at: num(url.searchParams.get('at'), 0) });
    return { region, revision: session.revision };
  });
  route('POST', '/api/choose', async (req) => {
    const b = await readJSONBody(req);
    const types = b.kind === 'audio' ? ['public.audio'] : b.kind === 'video' ? ['public.movie', 'mp4', 'mov', 'm4v', 'webm'] : b.kind === 'midi' ? ['public.midi-audio', 'mid', 'midi'] : b.kind === 'vst3' ? ['vst3'] : b.kind === 'project' ? ['json', 'public.folder'] : [];
    return chooseFiles({ prompt: b.prompt || '选择文件', kind: b.folder ? 'folder' : 'file', multiple: !!b.multiple, types, save: !!b.save, defaultName: b.defaultName || '' });
  });
  route('POST', '/api/reveal', async (req) => { const b = await readJSONBody(req); const target = b.path || session.file; if (!target) throw new HttpError(400, '没有可显示的文件'); return { ok: reveal(target) }; });
  route('GET', '/api/browse', async (req, p, url) => {
    const dir = path.resolve(url.searchParams.get('dir') || PROJECTS_DIR);
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new HttpError(404, '无法读取目录'); }
    const items = entries.filter((e) => !e.name.startsWith('.')).map((e) => ({ name: e.name, dir: e.isDirectory(), path: path.join(dir, e.name), project: e.isDirectory() && exists(path.join(dir, e.name, 'soundframes.json')) })).sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'zh') : a.dir ? -1 : 1));
    return { dir, parent: path.dirname(dir), items };
  });

  // ----- transport / ui (executed by the connected browser) -----
  route('POST', '/api/transport', async (req) => { const b = await readJSONBody(req); session.requireOpen(); if (!['play', 'pause', 'stop', 'seek', 'toggle', 'loop', 'metronome', 'record'].includes(b.action)) throw new HttpError(400, '未知动作'); if (b.position !== undefined && (!Number.isFinite(b.position) || b.position < 0 || b.position > session.duration())) throw new HttpError(400, 'Invalid transport position'); const args = { action: b.action, ...pick(b, ['position', 'enabled', 'start', 'end']) }; if (session.playerActive && b.action !== 'record') return { ...(await session.playerTransport(args)), clients: clients.size }; return { ...args, ...browser.send('transport', args, 'transport') }; });
  route('POST', '/api/transport/state', async (req) => { const b = await readJSONBody(req); session.setTransport(pick(b, ['playing', 'position', 'metronome', 'audioBlocked', 'recording']), b.client); return { ok: true }; });
  route('POST', '/api/ui', async (req) => { const b = await readJSONBody(req); return session.uiCommand(pick(b, ['select', 'lane', 'region', 'deck', 'library', 'zoom', 'theme'])); });
  route('GET', '/api/player', async () => session.playerSummary());
  route('POST', '/api/player', async (req) => { const b = await readJSONBody(req); return session.setNativePlay(b.enabled !== false); });
  route('GET', '/api/browser', async () => browser.snapshot());
  route('POST', '/api/browser/state', async (req) => { const b = await readJSONBody(req); return { ok: browser.report(b.clientId, b.state) }; });
  route('POST', '/api/browser/ack', async (req) => { const b = await readJSONBody(req); return { ok: browser.ack(b.commandId, b.clientId, b) }; });
  route('GET', '/api/browser/result/:id', async (req, p) => browser.result(p.id));
  route('POST', '/api/browser/command', async (req) => {
    const b = await readJSONBody(req), args = b.args ?? {};
    const tool = { settings: 'daw_settings_set', ui: 'daw_ui_set', note: 'daw_browser_note', panic: 'daw_browser_panic', snapshot: 'daw_settings_get' }[b.kind];
    if (!tool) throw new HttpError(400, 'Unknown browser command');
    validate(TOOLS.find((t) => t.name === tool).inputSchema, args);
    const sent = browser.send(b.kind, args);
    return browser.wait(sent.commandId);
  });

  // ----- export -----
  route('POST', '/api/export/score', async (req) => {
    const body = await readJSONBody(req);
    validate(TOOLS.find(t => t.name === 'daw_export_score').inputSchema, body);
    session.assertRevision(body.expected_revision);
    return session.audioExclusive(() => exportScore(session, body));
  });
  route('POST', '/api/export', async (req) => {
    const b = await readJSONBody(req);
    session.requireOpen();
    if (b.output !== undefined && typeof b.output !== 'string') throw new HttpError(400, 'Expected a WAV output path');
    let output = b.output;
    if (!output) { const base = (session.project?.name || 'mix').replace(/[\\/:*?"<>|]/g, '_'); output = path.join(session.root, 'exports', `${base}.wav`); }
    const result = await session.exportMix(output, { stems: b.stems !== false, normalize: b.normalize, targetLufs: b.targetLufs, ceiling: b.ceiling });
    return { result, revision: session.revision };
  });
  route('POST', '/api/check', async (req) => { const b = await readJSONBody(req); if (!b.output) throw new HttpError(400, '缺少 output'); return session.check(b.output); });

  // ----- VST3 -----
  route('GET', '/api/vst/library', async (_req, _params, url) => {
    const query = (url.searchParams.get('query') || '').toLowerCase().trim();
    const library = session.library.map((d) => { const s = sfxSemantics(d); return { ...d, sfx: { known: s.known, tags: s.tags } }; }).filter((d) => !query || [d.name, d.category, ...d.sfx.tags].join(' ').toLowerCase().includes(query));
    return { library, host: vst.hostAvailable(), capabilities: await vst.hostCapabilities(), scanning: session.scanning, status: session.scanStatus, errors: session.scanErrors, installed: vst.installedPaths() };
  });
  route('POST', '/api/vst/describe', async (req) => describeVst(session, await readJSONBody(req)));
  route('POST', '/api/vst/parameters', async (req) => {
    if (req.headers['if-match'] === undefined) throw new HttpError(428, 'If-Match project revision is required');
    return setVstParameters(session, await readJSONBody(req));
  });
  route('POST', '/api/vst/probe', async (req) => probeVst(session, await readJSONBody(req)));
  route('POST', '/api/vst/scan', async (req) => { const b = await readJSONBody(req); const r = await session.scanPlugins(b.paths); return { library: r.library, found: r.found, failures: r.failures }; });
  route('POST', '/api/vst/chain/:target', async (req, p) => {
    const b = await readJSONBody(req);
    if (!Array.isArray(b.plugins) || !b.plugins.length) throw new HttpError(400, '缺少插件');
    const descriptors = b.plugins.map((id) => session.library.find((d) => vst.descriptorId(d) === id));
    if (descriptors.some((d) => !d)) throw new HttpError(400, '没有找到所选插件，请先扫描。');
    await session.addEffects(p.target, descriptors, b.before, b.preset);
    return { ok: true, revision: session.revision };
  });
  // The library's sounds: every scanned plugin's factory and user presets, keyed by `path:cid`.
  route('GET', '/api/vst/sounds', async () => session.soundList());
  route('PATCH', '/api/vst/plugin/:id', async (req, p) => {
    const b = await readJSONBody(req);
    const found = session.findPlugin(p.id);
    if (!found) throw new HttpError(404, '找不到插件');
    if (b.action === 'bypass') await session.editPlugin(found.target, p.id, (chain, i) => { chain[i].bypass = b.value ?? !chain[i].bypass; }, '旁通效果器');
    else if (b.action === 'move') await session.movePlugin(found.target, p.id, b.before);
    else if (b.action === 'remove') await session.editPlugin(found.target, p.id, (chain, i) => { chain.splice(i, 1); }, '移除效果器');
    else if (b.action === 'relocate') await session.editPlugin(found.target, p.id, (chain, i) => { chain[i].path = b.path; }, '重新定位插件');
    else if (b.action === 'preset') return { ...(await session.applyPreset(p.id, b.file)), revision: session.revision };
    else if (b.action === 'savePreset') return { ...(await session.savePreset(p.id, b.name)), revision: session.revision };
    else if (b.action === 'deletePreset') return { ...(await session.deletePreset(p.id, b.file)), revision: session.revision };
    else throw new HttpError(400, '未知动作');
    return { ok: true, revision: session.revision };
  });
  // Presets of one chain entry: factory .vstpreset files from the bundle / preset folders plus the user's own snapshots.
  route('GET', '/api/vst/presets/:id', async (req, p) => session.presetList(p.id));
  // ----- live audition of a track's VST3 instrument (native helper on the system output) -----
  route('GET', '/api/live', async () => session.liveSummary());
  route('POST', '/api/live/note', async (req) => {
    const b = await readJSONBody(req);
    const key = Math.round(num(b.key, 60));
    if (!(key >= 0 && key <= 127)) throw new HttpError(400, '音高超出范围');
    return session.liveNote(b.lane, { key, on: b.on !== false, velocity: Math.max(0, Math.min(1, num(b.velocity, 0.8))), channel: Math.max(0, Math.min(15, Math.round(num(b.channel, 0)))), instrument: b.instrument });
  });
  route('POST', '/api/live/panic', async (req) => { const b = await readJSONBody(req); session.livePanic(b.lane); return { ok: true }; });
  route('POST', '/api/live/stop', async (req) => {
    const b = await readJSONBody(req);
    const stops = session.liveStop(b.lane);
    await Promise.all(stops.map((x) => Promise.race([x.exited, new Promise((r) => setTimeout(r, 3000))])));
    return { stopped: stops.map((x) => ({ lane: x.lane, capture: x.capture })) };
  });
  route('POST', '/api/vst/editor/:id', async (req, p) => {
    const found = session.findPlugin(p.id);
    if (!found) throw new HttpError(404, '找不到插件');
    if (session.editors?.has(p.id)) return { ok: true, opened: true, existing: true };
    const caps = await vst.hostCapabilities();
    if (!caps.editor || !caps.editorReady) throw new HttpError(501, '当前宿主助手需要更新才能打开插件窗口。请重新运行 scripts/install-web.sh 构建最新助手。');
    const projectPath = session.file;
    // The window process runs the whole track chain (instrument or built-in voice, then the effects) so
    // playing into it sounds like the track; the target plugin's window is the one shown.
    let chain = { plugins: [found.config] };
    if (caps.chain && found.target !== 'master') {
      const lane = session.project.lanes.find((l) => l.id === found.target);
      const active = vst.activePlugins(lane?.plugins);
      const plugins = active.some((x) => x.id === found.config.id) ? active : [...active, found.config];
      chain = { plugins, builtin: lane?.type === 'midi' && !plugins.some((x) => x.instrument) ? session.builtinInstrument(lane) : undefined };
    }
    const editor = await vst.openEditor({ ...found.config, ...chain, id: found.config.id, bpm: session.project?.bpm });
    session.registerEditor(p.id, editor);
    broadcast('toast', { kind: 'info', text: '{name} 的窗口已打开，关闭窗口后设置会自动保存。', args: { name: found.config.name } });
    editor.saved = editor.closed.then(async (state) => {
      return session.exclusive(async () => {
        if (session.file !== projectPath || !session.open || !session.findPlugin(p.id)) return { saved: false };
        await session.storePluginState(p.id, state);
        broadcast('toast', { kind: 'ok', text: '{name} 的设置已保存。', args: { name: found.config.name } });
        return { saved: true, revision: session.revision };
      });
    });
    editor.saved.catch((e) => broadcast('toast', { kind: 'error', text: '插件窗口出错', detail: e.message }));
    return { ok: true, opened: true };
  });
  route('POST', '/api/vst/editor/:id/close', async (req, p) => {
    const editor = session.editors?.get(p.id);
    if (!editor) return { ok: true, closed: false, reason: 'NOT_OPEN' };
    editor.close();
    let timer;
    try { return { ok: true, closed: true, ...(await Promise.race([editor.saved, new Promise((_, reject) => { timer = setTimeout(() => reject(new HttpError(504, 'Plugin editor did not close')), 10000); })])) }; }
    finally { clearTimeout(timer); }
  });

  // ----- streams -----
  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const requestHost = new URL(`http://${req.headers.host || 'localhost'}`).hostname;
      if (!['127.0.0.1', 'localhost', '[::1]', host].includes(requestHost)) throw new HttpError(403, '拒绝未知 Host');
      if (req.headers.origin && !allowedOrigin(req.headers.origin)) throw new HttpError(403, '拒绝跨站请求');
      if (url.pathname === '/api/events') return sse(req, res);
      if (url.pathname.startsWith('/api/clip/')) return streamFile(res, session.clipFile(path.basename(url.pathname, '.wav')), true);
      if (url.pathname.startsWith('/api/freeze/')) { const [, , , sig, file] = url.pathname.split('/'); return streamFile(res, session.freezeFile(sig, path.basename(file || '', '.wav')), true); }
      if (url.pathname.startsWith('/api/asset/')) return streamAsset(req, res, session.assetFile(decodeURIComponent(url.pathname.slice('/api/asset/'.length))));
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && !allowedMutation(req)) throw new HttpError(403, '拒绝跨站请求');
        for (const r of routes) {
          const m = r.pattern.exec(url.pathname);
          if (m && r.method === req.method) {
            const params = Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
            const execute = async () => {
              let target = req.headers['x-soundframes-project'];
              if (req.headers['x-soundframes-project-encoding'] === 'uri') {
                try { target = decodeURIComponent(target || ''); }
                catch { throw new HttpError(400, 'Invalid encoded project path'); }
              }
              if (target !== undefined && path.resolve(target) !== session.file) throw new HttpError(409, 'PROJECT_MISMATCH: the server has another project open');
              if (req.headers['if-match'] !== undefined) session.assertRevision(req.headers['if-match'].replace(/^"|"$/g, ''));
              return r.handler(req, params, url);
            };
            const realtime = ['/api/transport', '/api/transport/state', '/api/ui', '/api/player', '/api/live/note', '/api/live/panic', '/api/live/stop', '/api/browser/state', '/api/browser/ack', '/api/browser/command'].includes(url.pathname) || /^\/api\/vst\/editor\/[^/]+\/close$/.test(url.pathname);
            const body = req.method === 'GET' || realtime ? await execute() : await session.exclusive(execute);
            return json(res, 200, body);
          }
        }
        throw new HttpError(404, '未知 API');
      }
      return serveStatic(url.pathname, res);
    } catch (e) {
      const status = e.status || (e instanceof EngineError ? 422 : 500);
      if (status === 500) log('server error', e.stack || e.message);
      else if (req.method !== 'GET') log(`api ${req.method} ${url?.pathname} → ${status}: ${e.message}`);
      return json(res, status, { error: e.message, code: e.code, detail: e.stderr || undefined });
    }
  });
  function allowedMutation(req) {
    return req.headers['x-soundframes'] === '1' && (!req.headers.origin || allowedOrigin(req.headers.origin));
  }
  function allowedOrigin(origin) {
    try { const o = new URL(origin); return o.protocol === 'http:' && ['127.0.0.1', 'localhost', host].includes(o.hostname) && String(o.port || 80) === String(port); } catch { return false; }
  }
  function sse(req, res) {
    const clientId = browser.attach();
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`event: hello\ndata: ${JSON.stringify({ ...session.snapshot(), clientId, version: VERSION, recent: recentProjects(), instruments: INSTRUMENTS, projectsDir: PROJECTS_DIR })}\n\n`);
    clients.add(res);
    const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 15000);
    req.on('close', () => { clearInterval(beat); clients.delete(res); browser.detach(clientId); });
  }
  function streamFile(res, file, immutable) {
    if (!file || !exists(file)) { res.writeHead(404); return res.end('not found'); }
    const stat = fs.statSync(file);
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': stat.size, 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }
  // Project assets for the browser's video preview: content-addressed files under <project>/assets,
  // served with HTTP range support so <video> can seek.
  const ASSET_MIME = { '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.wav': 'audio/wav' };
  function streamAsset(req, res, file) {
    if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    const stat = fs.statSync(file);
    const type = ASSET_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=31536000, immutable' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && stat.size > 0 && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      if (!(start >= 0 && start <= end && start < stat.size)) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}` });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }
  function serveStatic(pathname, res) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(WEB, rel));
    if (!file.startsWith(WEB + path.sep) || !exists(file) || fs.statSync(file).isDirectory() || !fs.realpathSync(file).startsWith(fs.realpathSync(WEB) + path.sep)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  port = server.address().port;
  const url = `http://${host}:${port}`;
  const info = { pid: process.pid, port, host, url, started: new Date().toISOString(), version: VERSION, root: ROOT };
  try {
    // Publish discovery metadata only after the requested project has loaded.
    if (project) await session.openProject(project);
    writeJSON(STATE_FILE, info);
  } catch (e) {
    clearInterval(session.watchTimer);
    clearTimeout(session.prepareTimer);
    server.close();
    throw e;
  }
  const cleanup = () => { const cur = readJSON(STATE_FILE); if (cur && cur.pid === process.pid) { try { fs.unlinkSync(STATE_FILE); } catch {} } };
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { cleanup(); process.exit(0); });
  if (!quiet) log(`${APP_NAME} ${VERSION} · ${url}`);
  if (open) openInBrowser(url);
  return { server, session, url, port, close: () => { cleanup(); for (const c of clients) c.end(); session.liveStop(); session.closeEditors(); session.playerRelease(); clearTimeout(session.prepareTimer); server.close(); clearInterval(session.watchTimer); } };
}

function pick(obj, keys) { const out = {}; for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k]; return out; }
