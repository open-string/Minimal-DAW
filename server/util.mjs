// Shared helpers for the web server, CLI and MCP bridge. Zero dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Keep the new service separate from legacy SoundFrames sessions.
export const APP_NAME = 'Minimal-DAW';
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
export const CONFIG_DIR = process.env.SOUNDFRAMES_HOME || path.join(os.homedir(), '.minimal-daw');
export const STATE_FILE = path.join(CONFIG_DIR, 'web.json');
export const RECENT_FILE = path.join(CONFIG_DIR, 'recent.json');
export const INSTALL_FILE = path.join(CONFIG_DIR, 'install.json');
export const DEFAULT_PORT = 4850;
export const PROJECTS_DIR = process.env.SOUNDFRAMES_PROJECTS || path.join(os.homedir(), 'Music', 'Minimal-DAW');

export function readJSON(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
export function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(temp, file);
}
export function sha1(text) { return crypto.createHash('sha1').update(text).digest('hex'); }
export function isAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
export function projectFile(p) {
  // A project is a folder holding soundframes.json; accept either form.
  if (!p) return null;
  const abs = path.resolve(p);
  if (abs.endsWith('.json')) return abs;
  return path.join(abs, 'soundframes.json');
}
export function projectDir(file) { return path.dirname(file); }
export function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }

// Missing desktop launchers (e.g. on a headless Linux box) emit an async
// error event. Never take down the server or an otherwise successful CLI edit.
function launch(command, args, fallback) {
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.once('error', () => log(fallback));
    child.unref();
    return child.pid !== undefined;
  } catch { log(fallback); return false; }
}
export function openInBrowser(url) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  return launch(command, args, `Open ${APP_NAME} in your browser at ${url}`);
}
export function reveal(target) {
  const [command, args] = process.platform === 'darwin' ? ['open', ['-R', target]] : process.platform === 'win32' ? ['explorer', ['/select,', target]] : ['xdg-open', [path.dirname(target)]];
  return launch(command, args, `Could not open the file manager for ${target}`);
}

/** Native file chooser (macOS only). Returns [] when cancelled or unsupported. */
export function chooseFiles({ prompt = '选择文件', kind = 'file', multiple = false, types = [], save = false, defaultName = '' } = {}) {
  if (process.platform !== 'darwin') return Promise.resolve({ supported: false, paths: [] });
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  let script;
  if (save) {
    script = `set f to choose file name with prompt "${esc(prompt)}" default name "${esc(defaultName)}"\nreturn POSIX path of f`;
  } else if (kind === 'folder') {
    script = `set f to choose folder with prompt "${esc(prompt)}"\nreturn POSIX path of f`;
  } else {
    const typeList = types.length ? ` of type {${types.map((t) => `"${esc(t)}"`).join(',')}}` : '';
    const multi = multiple ? ' with multiple selections allowed' : '';
    // choose file returns a list when multiple selections are allowed.
    script = multiple
      ? `set fs to choose file with prompt "${esc(prompt)}"${typeList}${multi}\nset out to ""\nrepeat with f in fs\nset out to out & POSIX path of f & linefeed\nend repeat\nreturn out`
      : `set f to choose file with prompt "${esc(prompt)}"${typeList}\nreturn POSIX path of f`;
  }
  return new Promise((resolve) => {
    execFile('osascript', ['-e', script], { timeout: 10 * 60 * 1000 }, (err, stdout) => {
      if (err) return resolve({ supported: true, paths: [], cancelled: true });
      const paths = String(stdout).split('\n').map((s) => s.trim()).filter(Boolean);
      resolve({ supported: true, paths });
    });
  });
}

export function rememberRecent(file) {
  const list = (readJSON(RECENT_FILE, []) || []).filter((r) => r.path !== file);
  let name = path.basename(path.dirname(file));
  try { name = JSON.parse(fs.readFileSync(file, 'utf8')).name || name; } catch {}
  list.unshift({ path: file, name, opened: new Date().toISOString() });
  writeJSON(RECENT_FILE, list.slice(0, 12));
}
export function recentProjects() {
  return (readJSON(RECENT_FILE, []) || []).filter((r) => exists(r.path));
}

export function runningServer() {
  const info = readJSON(STATE_FILE);
  if (!info || !isAlive(info.pid)) return null;
  return info;
}
export function formatSeconds(s) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
}
export function log(...args) { process.stderr.write(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n'); }
