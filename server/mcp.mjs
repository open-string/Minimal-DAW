// Newline-delimited JSON-RPC over stdio. Stdout contains protocol messages only.
import readline from 'node:readline';
import { APP_NAME, VERSION } from './util.mjs';
import { DawClient } from './client.mjs';
import { TOOLS, callTool } from './agent-tools.mjs';
export { TOOLS } from './agent-tools.mjs';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const RESOURCES = [
  { uri: 'soundframes://project', name: 'Current DAW project', mimeType: 'application/json' },
  { uri: 'soundframes://status', name: `${APP_NAME} status`, mimeType: 'application/json' },
  { uri: 'soundframes://capabilities', name: 'Agent capabilities and limits', mimeType: 'application/json' },
  { uri: 'soundframes://tools', name: 'CLI and MCP tool schemas', mimeType: 'application/json' },
];
const rpcError = (rpc, message) => Object.assign(new Error(message), { rpc });
export async function handle(req, client) {
  switch (req.method) {
    case 'initialize': return {
      protocolVersion: VERSIONS.includes(req.params?.protocolVersion) ? req.params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: 'minimal-daw', title: APP_NAME, version: VERSION },
      instructions: `${APP_NAME} lets Codex score videos with editable audio and MIDI tracks. Start with daw_status and daw_capabilities. Use daw_score_video with a local video path for a new project or daw_import to add media to an existing one. Reuse clips already on the timeline. Work without a browser by default. Write music with daw_clip_new, then use daw_export_score for a verified music WAV. Include audio music tracks explicitly via music_tracks. For a video deliverable set video_preview=true on one intact clip at 0. Only open the editor or start playback when requested. daw_export is the full audio mix and includes audible video sound. For concurrent edits read daw_project_snapshot and use expected_revision. daw_batch commits a set of engine edits as one undo step. Browser controls report accepted/executed separately. Check executed before claiming playback or recording succeeded.`,
    };
    case 'ping': return {};
    case 'tools/list': return { tools: TOOLS };
    case 'resources/list': return { resources: RESOURCES };
    case 'resources/templates/list': return { resourceTemplates: [] };
    case 'resources/read': {
      const uri = req.params?.uri;
      const tool = { 'soundframes://project': 'daw_project', 'soundframes://status': 'daw_status', 'soundframes://capabilities': 'daw_capabilities' }[uri];
      if (!tool && uri !== 'soundframes://tools') throw rpcError(-32602, 'Resource not found');
      const value = tool ? await callTool(tool, {}, client) : { tools: TOOLS };
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(value) }] };
    }
    case 'tools/call': {
      const name = req.params?.name;
      if (!TOOLS.some((t) => t.name === name)) throw rpcError(-32602, `Unknown tool ${name}`);
      try {
        const value = await callTool(name, req.params?.arguments === undefined ? {} : req.params.arguments, client);
        const structuredContent = value && typeof value === 'object' && !Array.isArray(value) ? value : { value };
        return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], structuredContent, isError: !!(value?.passed === false || value?.ok === false) };
      } catch (e) {
        return { content: [{ type: 'text', text: `错误：${e.message}${e.detail ? '\n' + e.detail : ''}` }], structuredContent: { error: { code: e.code || 'TOOL_ERROR', message: e.message } }, isError: true };
      }
    }
    default: throw rpcError(-32601, 'Method not found');
  }
}

export function serveMCP({ project, port } = {}) {
  const client = new DawClient({ project, port });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
  // Ordered execution preserves causality even when a caller pipelines edits then reads or closes stdin.
  let pending = Promise.resolve();
  rl.on('line', (line) => {
    pending = pending.then(async () => {
      let req;
      try { req = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
      if (!req || Array.isArray(req) || req.jsonrpc !== '2.0' || typeof req.method !== 'string' || (req.id !== undefined && typeof req.id !== 'string' && !Number.isSafeInteger(req.id))) { send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }); return; }
      if (req.id === undefined) return;
      try { send({ jsonrpc: '2.0', id: req.id, result: await handle(req, client) }); }
      catch (e) { send({ jsonrpc: '2.0', id: req.id, error: { code: e.rpc || -32603, message: e.message } }); }
    }).catch((e) => process.stderr.write(`MCP dispatch error: ${e.message}\n`));
  });
  // Do not process.exit() here: drain queued operations and stdout after piped input reaches EOF.
  rl.on('close', () => { pending.catch(() => {}); });
}
