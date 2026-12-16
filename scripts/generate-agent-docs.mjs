#!/usr/bin/env node
// The callable registry is the only source of truth for CLI/MCP discovery and coverage docs.
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS } from '../server/agent-tools.mjs';
const target = path.resolve(import.meta.dirname, '../docs/AGENT-TOOLS.md');
const cell = (s) => String(s).replaceAll('|', '\\|').replaceAll('\n', ' ');
const lines = [
  '# Agent tool catalog', '',
  `Generated from server/agent-tools.mjs. ${TOOLS.length} tools share CLI and MCP validation and execution. Regenerate with \`node scripts/generate-agent-docs.mjs\`.`, '',
  'Every tool is callable as `minimal-daw call daw_name \'{"field":"value"}\' --json`, or with `--args-file file.json` (`-` reads stdin). `soundframes-web tools daw_name --json` returns the full JSON Schema. The same name and JSON arguments work through MCP.', '',
  'Short forms use hyphens or namespaces: `track move m1 --before a1`, `vst preset apply <id> <file>`, `settings get`, `live note --lane m1 --key 60 --on true`. Legacy engine verbs remain available; use `call` when a short form overlaps one of them.', '',
  '| MCP tool | Required arguments | Optional arguments | Behavior |', '| --- | --- | --- | --- |',
  ...TOOLS.map((t) => { const req = t.inputSchema.required || []; return `| \`${t.name}\` | ${req.join(', ') || '—'} | ${Object.keys(t.inputSchema.properties).filter((k) => !req.includes(k)).join(', ') || '—'} | ${cell(t.description)} |`; }), '',
  `<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/third-party/vst-compatible-negative.png">
  <img src="../web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

VST is a registered trademark of Steinberg Media Technologies GmbH. [Third-party notices](../THIRD_PARTY_NOTICES.md)`, '',
];
const text = lines.join('\n');
if (process.argv.includes('--check')) {
  if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== text) { process.stderr.write('Agent catalog is stale. Run node scripts/generate-agent-docs.mjs\n'); process.exitCode = 1; }
} else fs.writeFileSync(target, text);
