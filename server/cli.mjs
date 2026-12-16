// `soundframes-web` command line: serve the app, open projects, drive the transport, run engine verbs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { APP_NAME, ROOT, VERSION, STATE_FILE, INSTALL_FILE, CONFIG_DIR, DEFAULT_PORT, runningServer, readJSON, writeJSON, projectFile, exists, formatSeconds, openInBrowser, recentProjects } from './util.mjs';
import { DawClient, ENGINE_VERBS, parsePosition } from './client.mjs';
import { doctor, findEngine, findHost, EngineError } from './engine.mjs';
import { TOOLS, callTool } from './agent-tools.mjs';

const HELP = `${APP_NAME} ${VERSION} · 和 Codex 一起为视频配乐的本地音乐工作室

为视频配乐
  minimal-daw demo --video
  minimal-daw call daw_score_video '{"path":"/path/to/scene.mp4"}' --json
  接入 Codex 后，试着说「第 3 秒进钢琴，旁白段留白。先让我对着画面试听。」
  minimal-daw call daw_export_score '{"stems":true,"video_preview":true}' --json
  配乐导出默认只包含 MIDI 轨。可用 music_tracks 指定所有配乐轨。

用法：minimal-daw <命令> [参数] [--json]

  tools [daw_name]                                            列出所有功能及 JSON Schema
  call daw_name '<JSON>' | --args-file file.json               调用任意 MCP 工具；--args-file - 读取 stdin
  track move <id> [--before id]                               按相同 schema 调用；也可用 track-move --id ...
  vst presets <id> | vst preset apply <id> <file>               插件预设；其它功能见 tools

  serve [--port 4850] [--project <路径>] [--open|--no-open]   启动本地网页版（默认自动打开浏览器）
  open <项目文件夹或 soundframes.json>                        在网页版中打开项目（服务未运行时自动启动）
  new <文件夹> [--name 名称] [--bpm 120] [--bars 16]            新建项目并打开
  demo [--video] [--fresh] [--no-browser]                    打开 Sunday Sketch，加 --video 新建视频配乐示例
  status                                                     当前项目、播放状态、连接数
  play [--at 位置] | pause | stop | seek <位置> | toggle       播放控制（位置：秒、小节:拍 如 3:1、拍数 如 8b）
  record [--at 位置]                                          在网页中开始录音（选中的音轨：音频轨录麦克风，乐器轨录音符）；stop 结束
  loop on|off [--start 拍] [--end 拍]                          循环播放与范围（拍数，从 0 起）
  click on|off                                               节拍器（仅试听）
  select <音轨或片段 id>                                       在网页中选中
  undo | redo                                                撤销 / 重做
  import <文件…> [--lane id] [--at 位置] [--kind audio|midi|video]   导入音频 / MIDI / 视频（视频轨：画面在编辑区右下角预览，声音进混音）
  export <输出.wav> [--no-stems] [--normalize] [--lufs -14] [--ceiling -1]   导出混音并给出响度报告
  <引擎动词> …                                                直接透传给引擎：${ENGINE_VERBS.filter((v) => v !== 'help').join(' ')}
      例：lane add midi --name Keys · midi new --lane m1 --at 0 --dur 8 · note add r3 --at 0 --dur 0.5 --key 60
  mcp                                                        以 MCP 服务运行（stdio），供 Claude Code / Codex 调用
  install [--claude] [--codex] [--all] [--no-build]           注册到 Claude Code / Codex，并安装 CLI 快捷方式
  doctor                                                     检查引擎、ffmpeg、VST3 宿主
  stop-server                                                停止后台网页服务

全局：--project <路径> 指定项目（否则使用网页版当前项目或当前目录的 soundframes.json）；--json 输出机器可读 JSON。`;

function parseArgs(argv) {
  const words = [], opts = {};
  const flags = new Set(['json', 'help', 'open', 'browser', 'quiet', 'fresh', 'video', 'normalize', 'stems', 'claude', 'codex', 'all', 'build', 'force', 'dry-run']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { words.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const [key, ...assigned] = a.slice(2).split('=');
      const next = argv[i + 1];
      if (assigned.length) { const value = assigned.join('='); opts[key] = flags.has(key) && ['true', 'false'].includes(value) ? value === 'true' : value; }
      else if (key.startsWith('no-')) opts[key.slice(3)] = false;
      else if (flags.has(key)) { if (next === 'true' || next === 'false') { opts[key] = next === 'true'; i++; } else opts[key] = true; }
      else if (next !== undefined && !next.startsWith('--')) { opts[key] = next; i++; }
      else opts[key] = true;
    } else words.push(a);
  }
  return { words, opts };
}
const out = (obj, human) => { if (globalThis.__json) console.log(JSON.stringify(obj, null, 2)); else console.log(typeof human === 'function' ? human(obj) : human ?? JSON.stringify(obj, null, 2)); };

export async function main(argv) {
  const { words, opts } = parseArgs(argv);
  globalThis.__json = !!opts.json;
  const cmd = words[0] || 'help';
  try {
    if (opts.help || cmd === '-h') return out({ help: HELP }, HELP);
    if (opts.version || cmd === '-v') return out({ version: VERSION }, VERSION);
    if (opts.project !== undefined && (typeof opts.project !== 'string' || !opts.project.trim())) throw new EngineError('--project requires a path');
    const port = opts.port === undefined ? undefined : Number(opts.port);
    if (port !== undefined && (typeof opts.port !== 'string' || !/^\d+$/.test(opts.port) || port > 65535 || (port === 0 && cmd !== 'serve'))) throw new EngineError('--port requires an integer from 1 to 65535 (serve also accepts 0)');
    const client = new DawClient({ project: opts.project, port });
    if (cmd === 'tools') {
      const tool = words[1] ? TOOLS.find((t) => t.name === normalizeTool(words[1])) : null;
      if (words[1] && !tool) throw new EngineError(`Unknown tool ${words[1]}`);
      return out(tool || { tools: TOOLS });
    }
    if (cmd === 'call' || cmd.startsWith('daw_') || !['serve', 'open', 'new', 'demo', 'status', 'play', 'record', 'pause', 'stop', 'toggle', 'seek', 'loop', 'click', 'metronome', 'select', 'undo', 'redo', 'import', 'export', 'mcp', 'install', 'doctor', 'stop-server', 'help', 'version', ...ENGINE_VERBS].includes(cmd)) {
      const result = await runToolCLI(words, opts, client);
      if (result?.passed === false || result?.ok === false) process.exitCode = 1;
      return out(result);
    }
    switch (cmd) {
      case 'help': return out({ help: HELP }, HELP);
      case 'version': return out({ version: VERSION }, VERSION);
      case 'serve': {
        const { startServer } = await import('./index.mjs');
        const running = runningServer();
        if (running && (port === undefined || port === running.port)) {
          // Honor a project pin even if another session is already listening.
          if (opts.project) await client.status();
          out({ running: true, ...running }, `${APP_NAME} 已在运行：${running.url}`);
          if (opts.open !== false) openInBrowser(running.url);
          return;
        }
        const project = opts.project ? projectFile(opts.project) : undefined;
        const s = await startServer({ port: port ?? DEFAULT_PORT, project, open: opts.open !== false, quiet: !!opts.quiet });
        if (!opts.quiet) out({ running: true, url: s.url, port: s.port, pid: process.pid }, `${APP_NAME} 已启动：${s.url}\n按 Ctrl+C 停止。`);
        await new Promise(() => {});
        return;
      }
      case 'stop-server': {
        const info = client.server();
        if (!info) return out({ stopped: false }, '没有正在运行的服务。');
        // A PID from a stale web.json can now belong to an unrelated application.
        const status = await client.api('GET', '/api/status', undefined, { timeout: 3000 });
        if (status.pid !== info.pid || status.url !== info.url || status.version !== info.version) throw new EngineError(`Cannot confirm the running ${APP_NAME} server. No process was stopped.`);
        process.kill(info.pid, 'SIGTERM');
        return out({ stopped: true, pid: info.pid }, `已停止服务（pid ${info.pid}）。`);
      }
      case 'open': {
        if (!words[1]) throw new EngineError('用法：open <项目文件夹或 soundframes.json>');
        const r = await client.open(words[1], { browser: opts.browser !== false });
        return out({ ok: true, path: r.path, name: r.project?.name }, `已打开 ${r.project?.name || r.path}`);
      }
      case 'new': {
        if (!words[1]) throw new EngineError('用法：new <文件夹> [--name 名称] [--bpm 120] [--bars 16]');
        await client.ensureServer();
        const r = await client.api('POST', '/api/new', { dir: path.resolve(words[1]), name: opts.name, bpm: opts.bpm, bars: opts.bars });
        if (opts.browser !== false) openInBrowser(client.server().url);
        return out({ ok: true, path: r.path }, `已新建项目 ${r.path}`);
      }
      case 'demo': {
        const r = await callTool('daw_demo', { fresh: !!opts.fresh, video: opts.video ?? false }, client);
        if (opts.browser !== false) openInBrowser(r.url);
        return out({ ok: true, path: r.path }, `已打开示例 ${r.path}`);
      }
      case 'status': {
        const s = await client.status();
        return out(s, (s) => {
          if (!s.running) return `网页服务未运行。引擎：${s.engine || '未找到'}`;
          const t = s.transport || {};
          const lines = [`${APP_NAME} ${s.version} · ${s.url} · ${s.clients} 个浏览器连接`];
          if (!s.open) lines.push('未打开项目。');
          else {
            const p = s.project;
            lines.push(`项目：${p.name} (${s.path})`, `速度 ${p.bpm} BPM · ${p.bars} 小节 · ${p.lanes.length} 条音轨 · ${p.regions.length} 个片段`, `播放：${t.playing ? '播放中' : '已停止'} · 位置 ${formatSeconds(t.position || 0)} · 状态 ${s.status}${s.preparing ? '（准备声音中）' : ''}`);
            for (const l of p.lanes) lines.push(`  ${l.id.padEnd(4)} ${l.type === 'midi' ? '乐器' : l.type === 'video' ? '视频' : '音频'}  ${l.name}  ${l.gain >= 0 ? '+' : ''}${l.gain} dB  pan ${l.pan}${l.muted ? ' [静音]' : ''}${l.solo ? ' [独奏]' : ''}${(l.plugins || []).length ? ' · ' + l.plugins.map((x) => x.name + (x.bypass ? '(旁通)' : '')).join(' → ') : ''}`);
            for (const r of p.regions) lines.push(`    ${r.id.padEnd(4)} ${r.lane.padEnd(4)} ${r.name}  @${formatSeconds(r.at)} +${formatSeconds(r.dur)}${r.loop ? ' 循环' : ''}${r.type === 'midi' ? ` · ${r.notes.length} 音符 · ${r.instrument}` : ''}`);
          }
          return lines.join('\n');
        });
      }
      case 'play': case 'pause': case 'stop': case 'toggle': case 'seek': case 'record': {
        const s = await client.api('GET', '/api/status');
        const bpm = s.project?.bpm || 120;
        const params = {};
        if ((cmd === 'play' || cmd === 'record') && opts.at !== undefined) params.position = parsePosition(opts.at, bpm);
        if (cmd === 'seek') { if (words[1] === undefined) throw new EngineError('用法：seek <位置>'); params.position = parsePosition(words[1], bpm); }
        if (cmd === 'record' && opts.track) await client.api('POST', '/api/ui', { select: opts.track });
        const r = await client.transport(cmd, params);
        if (!r.executed) process.exitCode = 1;
        return out(r, (r) => (r.executed ? `${r.transport.recording ? '录音中' : r.transport.playing ? '播放中' : '已停止'} · ${formatSeconds(r.transport.position)}` : `未执行：${r.reason || r.error || '浏览器未确认'}。请打开网页并检查音频权限。`));
      }
      case 'loop': {
        if (!['on', 'off'].includes(words[1])) throw new EngineError('用法：loop on|off');
        const s = await client.api('GET', '/api/status');
        const params = { enabled: words[1] !== 'off' };
        if (opts.start !== undefined) params.start = Number(opts.start);
        if (opts.end !== undefined) params.end = Number(opts.end);
        await client.api('POST', '/api/loop', params);
        return out({ ok: true, ...params }, `循环 ${params.enabled ? '开' : '关'}`);
      }
      case 'click': case 'metronome': {
        if (!['on', 'off'].includes(words[1])) throw new EngineError('用法：click on|off');
        const r = await client.transport('metronome', { enabled: words[1] !== 'off' });
        if (!r.executed) process.exitCode = 1;
        return out(r, `节拍器 ${words[1] !== 'off' ? '开' : '关'}`);
      }
      case 'select': {
        if (!words[1]) throw new EngineError('用法：select <音轨或片段 id>');
        const r = await callTool('daw_select', { id: words[1] }, client);
        if (!r.executed) process.exitCode = 1;
        return out(r, r.executed ? `已选中 ${words[1]}` : `未执行：${r.reason}`);
      }
      case 'undo': case 'redo': {
        const r = await client.api('POST', `/api/${cmd}`);
        return out({ ok: true, revision: r.revision }, cmd === 'undo' ? '已撤销' : '已重做');
      }
      case 'import': {
        const files = words.slice(1).map((f) => path.resolve(f));
        if (!files.length) throw new EngineError('用法：import <文件…> [--lane id] [--at 位置] [--kind audio|midi|video]');
        const s = await client.api('GET', '/api/status');
        const r = await client.api('POST', '/api/import', { paths: files, lane: opts.lane, at: parsePosition(opts.at, s.project?.bpm), kind: opts.kind });
        return out(r, `已导入 ${r.regions.map((x) => `${x.id} ${x.name}`).join(', ')}`);
      }
      case 'export': {
        const output = words[1] ? path.resolve(words[1]) : undefined;
        const body = { output, stems: opts.stems !== false };
        if (opts.normalize !== undefined) body.normalize = !!opts.normalize;
        if (opts.lufs !== undefined) body.targetLufs = Number(opts.lufs);
        if (opts.ceiling !== undefined) body.ceiling = Number(opts.ceiling);
        const r = await client.api('POST', '/api/export', body);
        const a = r.result.analysis || {};
        return out(r.result, `已导出 ${r.result.output}\n响度 ${a.lufs == null ? '—' : a.lufs.toFixed(1) + ' LUFS'} · 真峰值 ${a.true_peak == null ? '—' : a.true_peak.toFixed(1) + ' dBTP'} · ${r.result.stems?.length || 0} 个分轨`);
      }
      case 'mcp': { const { serveMCP } = await import('./mcp.mjs'); return serveMCP({ project: opts.project, port: client.port }); }
      case 'install': return await install(opts);
      case 'doctor': {
        const d = await doctor();
        d.hostHelper = findHost();
        return out(d, (d) => [`引擎：${d.engine || '未找到（运行 cargo build --release --manifest-path core/Cargo.toml）'} ${d.engineVersion ? 'v' + d.engineVersion : ''}`, `VST3 宿主：${d.hostHelper || '未构建（可选，运行 scripts/install-web.sh）'}`, ...(d.tools || []).map((t) => `${t.tool}：${t.available ? t.path : '未找到，请安装 ffmpeg'}`), `Node ${d.node} · ${d.platform}`, d.ready ? '一切就绪。' : '尚未就绪：' + (d.error || '缺少依赖')].join('\n'));
      }
      default: {
        if (ENGINE_VERBS.includes(cmd)) {
          const raw = [];
          for (let i = 0; i < argv.length; i++) { if (argv[i] === '--json') continue; if (['--project', '--port'].includes(argv[i])) { i++; continue; } if (/^--(?:project|port|json)=/.test(argv[i])) continue; raw.push(argv[i]); }
          const r = await client.command(raw);
          if (r?.passed === false) process.exitCode = 1;
          return out(r, (r) => (r.error ? r.error : r.state ? `完成：${cmd} ${words.slice(1).join(' ')}` : JSON.stringify(r, null, 2)));
        }
        console.error(`未知命令：${cmd}\n`); console.log(HELP); process.exitCode = 2;
      }
    }
  } catch (e) {
    if (globalThis.__json) console.log(JSON.stringify({ error: e.message, code: e.code || 'CLI_ERROR', detail: e.detail || e.stderr || undefined }));
    else console.error(`错误：${e.message}${e.detail ? '\n' + e.detail : ''}`);
    process.exitCode = e.code === 1 ? 1 : 2;
  }
}

function normalizeTool(name) { return name.startsWith('daw_') ? name : 'daw_' + name.replaceAll('-', '_'); }
async function runToolCLI(words, opts, client) {
  let name, consumed = 1;
  if (words[0] === 'call') { name = normalizeTool(words[1] || ''); consumed = 2; }
  else {
    for (let n = Math.min(3, words.length); n > 0; n--) {
      const candidate = normalizeTool(words.slice(0, n).join('_'));
      if (TOOLS.some((t) => t.name === candidate)) { name = candidate; consumed = n; break; }
    }
  }
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new EngineError(`Unknown command/tool: ${words.join(' ')}. Use tools to discover commands.`);
  let args = {};
  if (opts['args-file'] !== undefined) args = JSON.parse(fs.readFileSync(opts['args-file'] === '-' ? 0 : opts['args-file'], 'utf8'));
  else if (words[0] === 'call' && words[consumed]) { if (words.length > consumed + 1) throw new EngineError('call accepts one JSON argument'); args = JSON.parse(words[consumed]); }
  else {
    const positional = { daw_track_add: ['type'], daw_track_move: ['id'], daw_track_set: ['id'], daw_track_remove: ['id'], daw_track_instrument: ['id', 'instrument'], daw_clip_set: ['id'], daw_clip_duplicate: ['id'], daw_clip_split: ['id', 'at'], daw_notes_get: ['clip'], daw_notes_set: ['clip'], daw_rename: ['name'], daw_browse: ['dir'], daw_vst_presets: ['id'], daw_vst_preset_apply: ['id', 'file'], daw_vst_preset_save: ['id', 'name'], daw_vst_preset_delete: ['id', 'file'], daw_vst_editor: ['id'], daw_vst_editor_close: ['id'], daw_vst_relocate: ['id', 'path'] }[name] || [];
    const values = words.slice(consumed);
    if (values.length > positional.length) throw new EngineError(`Unexpected positional arguments. Use tools ${name} for schema.`);
    values.forEach((v, i) => { args[positional[i]] = v; });
  }
  for (const [key, value] of Object.entries(opts)) {
    if (['json', 'project', 'port', 'args-file'].includes(key)) continue;
    const field = key.replaceAll('-', '_');
    const schema = tool.inputSchema.properties[field];
    let v = value;
    if (schema && typeof value === 'string') {
      if (['number', 'integer', 'boolean', 'array', 'object'].includes(schema.type)) { try { v = JSON.parse(value); } catch { throw new EngineError(`--${key} requires JSON ${schema.type}`); } }
    }
    args[field] = v;
  }
  return callTool(name, args, client);
}

function run(cmd, args) { const r = spawnSync(cmd, args, { encoding: 'utf8' }); return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || ''), missing: r.error?.code === 'ENOENT' }; }

async function install(opts) {
  const all = opts.all || (!opts.claude && !opts.codex);
  let bin = path.join(ROOT, 'bin', 'minimal-daw.mjs');
  const report = { root: ROOT, steps: [] };
  const step = (name, ok, detail) => { report.steps.push({ name, ok, detail }); if (!globalThis.__json) console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' · ' + detail : ''}`); };
  const codexOnly = !!opts.codex && !all && !opts.claude;
  if (opts.build !== false) {
    const result = codexOnly
      ? run('cargo', ['build', '--release', '--locked', '--manifest-path', path.join(ROOT, 'core/Cargo.toml')])
      : run('bash', [path.join(ROOT, 'scripts', 'install-web.sh')]);
    step('构建音频引擎', result.ok, result.ok ? VERSION : result.out.trim().split('\n').slice(-3).join(' '));
    if (!result.ok) throw new EngineError('Engine build failed. Check your Rust installation. ' + result.out.trim().slice(-600));
  }
  if (!codexOnly) {
    writeJSON(INSTALL_FILE, { root: ROOT, version: VERSION, installed: new Date().toISOString() });
    step('记录安装位置', true, INSTALL_FILE);
  }
  if (all || opts.claude) {
    const add = run('claude', ['plugin', 'marketplace', 'add', ROOT]);
    if (add.missing) step('Claude Code', false, '未找到 claude 命令；可手动执行：claude mcp add soundframes -- node ' + bin + ' mcp');
    else {
      const inst = run('claude', ['plugin', 'install', 'soundframes@soundframes-local', '--scope', 'user']);
      if (inst.ok) step('Claude Code 插件', true, 'soundframes@soundframes-local · 重启 Claude Code 后可用 /soundframes:* 与 MCP 工具');
      else {
        const mcp = run('claude', ['mcp', 'add', '--scope', 'user', 'soundframes', '--', process.execPath, bin, 'mcp']);
        step('Claude Code MCP', mcp.ok, mcp.ok ? 'claude mcp add soundframes（插件安装失败，已退回为 MCP 服务器）' : (add.out + inst.out + mcp.out).trim().split('\n').slice(-2).join(' '));
      }
    }
  }
  if (all || opts.codex) {
    const { installCodex } = await import('./codex-install.mjs');
    const installed = installCodex(run);
    if (codexOnly) bin = installed.bin;
    step('Codex 插件', true, installed.id + ' · ' + installed.version + ' · ' + installed.path);
  }
  const local = path.join(os.homedir(), '.local', 'bin');
  try {
    fs.mkdirSync(local, { recursive: true });
    const link = path.join(local, 'minimal-daw');
    const stat = fs.lstatSync(link, { throwIfNoEntry: false });
    if (!stat) fs.symlinkSync(bin, link);
    else if (!stat.isSymbolicLink() || path.resolve(local, fs.readlinkSync(link)) !== bin) {
      throw new EngineError('保留已有命令 ' + link + '。插件可独立使用。');
    }
    step('CLI 快捷方式', true, link);
  } catch (e) { step('CLI 快捷方式', false, e.message); }
  report.ok = report.steps.every(s => s.ok);
  if (!report.ok) process.exitCode = 2;
  if (globalThis.__json) console.log(JSON.stringify(report, null, 2));
  else if (report.ok && (all || opts.codex)) console.log('在 Codex 新对话里直接说「用 Minimal-DAW 给这段视频配乐」。');
}
