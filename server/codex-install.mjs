// A local marketplace with its own runtime. Codex caches only the plugin folder.
// Do not require the source checkout, npm, or a browser when an installed tool runs.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, ROOT, VERSION, readJSON, writeJSON } from './util.mjs';
import { EngineError } from './engine.mjs';

const id = 'minimal-daw@minimal-daw-local';

export function installCodex(run) {
  const codex = (...args) => {
    const result = run('codex', args);
    if (!result.ok) throw new EngineError(result.missing ? 'Install the Codex CLI first.' : result.out.trim());
    return result.out;
  };
  codex('--version');
  const engine = path.join(ROOT, 'core/target/release/soundframes');
  fs.accessSync(engine, fs.constants.X_OK);
  const target = path.join(CONFIG_DIR, 'marketplace');
  const marker = '.minimal-daw-install.json';
  const prior = fs.lstatSync(target, { throwIfNoEntry: false });
  if (prior && (!prior.isDirectory() || readJSON(path.join(target, marker))?.plugin !== id)) {
    throw new EngineError('Existing marketplace directory is not managed by Minimal-DAW: ' + target);
  }
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(CONFIG_DIR, '.install-'));
  const stage = path.join(tmp, 'marketplace');
  const backup = path.join(tmp, 'previous');
  const plugin = path.join(stage, 'plugin');
  const runtime = path.join(plugin, 'runtime');
  let complete = false;
  const copy = (relative, dest) => fs.cpSync(path.join(ROOT, relative), path.join(dest, relative), {
    recursive: true,
    filter(file) {
      if (fs.lstatSync(file).isSymbolicLink()) throw new EngineError('Unexpected symlink in plugin files: ' + file);
      return path.basename(file) !== '.DS_Store';
    },
  });
  try {
    for (const file of ['.agents/plugins/marketplace.json', 'plugin/.codex-plugin/plugin.json',
      'plugin/assets', 'plugin/skills', 'plugin/bin/mcp.mjs', 'plugin/README.md', 'plugin/codex-mcp.json']) copy(file, stage);
    for (const file of ['server', 'web', 'package.json', 'bin/minimal-daw.mjs', 'bin/soundframes-web.mjs',
      'LICENSE', 'THIRD_PARTY_NOTICES.md', 'docs/third-party', 'docs/media/sunday-sketch.mp4',
      'core/target/release/soundframes']) copy(file, runtime);
    // A desktop app may have a shorter PATH than the shell that ran this installer.
    const configFile = path.join(plugin, 'codex-mcp.json');
    const config = readJSON(configFile);
    const nodePath = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'].find(
      bin => fs.existsSync(bin) && fs.realpathSync(bin) === process.execPath);
    config.mcpServers['minimal-daw'].command = nodePath || process.execPath;
    writeJSON(configFile, config);
    writeJSON(path.join(stage, marker), { plugin: id, version: VERSION });
    if (prior) fs.renameSync(target, backup);
    fs.renameSync(stage, target);
    const added = codex('plugin', 'marketplace', 'add', target, '--json');
    const market = JSON.parse(added);
    if (market.marketplaceName !== 'minimal-daw-local' || fs.realpathSync(market.installedRoot) !== fs.realpathSync(target)) {
      throw new EngineError('Codex identified a different local marketplace.');
    }
    const installed = JSON.parse(codex('plugin', 'add', id, '--json'));
    if (installed.pluginId !== id || installed.version !== VERSION) throw new EngineError('Codex installed an unexpected plugin version.');
    const cached = path.join(installed.installedPath, 'runtime');
    fs.accessSync(path.join(cached, 'server/mcp.mjs'));
    fs.accessSync(path.join(cached, 'core/target/release/soundframes'), fs.constants.X_OK);
    complete = true;
    return { id, version: installed.version, path: installed.installedPath, bin: path.join(target, 'plugin/runtime/bin/minimal-daw.mjs') };
  } catch (error) {
    if (!fs.existsSync(stage) && fs.existsSync(target) && (!prior || fs.existsSync(backup))) fs.renameSync(target, stage);
    if (fs.existsSync(backup)) fs.renameSync(backup, target);
    throw error;
  } finally {
    // Leave a recovery copy alone if the rollback itself failed.
    if (complete || !fs.existsSync(backup)) fs.rmSync(tmp, { recursive: true, force: true });
  }
}
