#!/usr/bin/env node
// The installed Codex plugin includes a runtime. Source checkouts and legacy
// Claude integrations can also locate the server outside the plugin folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const candidates = [process.env.SOUNDFRAMES_WEB_ROOT, path.join(import.meta.dirname, '../runtime')];
try {
  const dir = process.env.SOUNDFRAMES_HOME || path.join(os.homedir(), '.minimal-daw');
  candidates.push(JSON.parse(fs.readFileSync(path.join(dir, 'install.json'), 'utf8')).root);
} catch {}
candidates.push(path.resolve(import.meta.dirname, '../..'));
const root = candidates.find(c => c && fs.existsSync(path.join(c, 'server/mcp.mjs')));
if (!root) {
  process.stderr.write('Minimal-DAW runtime missing. Run node bin/minimal-daw.mjs install --codex from the source checkout.\n');
  process.exit(2);
}
const { serveMCP } = await import(pathToFileURL(path.join(root, 'server/mcp.mjs')).href);
serveMCP({ project: process.env.SOUNDFRAMES_PROJECT });
