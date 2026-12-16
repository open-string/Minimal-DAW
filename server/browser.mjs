// Acknowledged commands to exactly one ready browser; SSE observers never claim playback success.
import crypto from 'node:crypto';
export class BrowserBridge {
  constructor(broadcast) { this.broadcast = broadcast; this.clients = new Map(); this.commands = new Map(); this.controller = null; }
  attach() { const id = crypto.randomUUID(); this.clients.set(id, null); return id; }
  detach(id) {
    this.clients.delete(id);
    if (this.controller === id) this.controller = [...this.clients].find(([, s]) => s)?.[0] || null;
    for (const command of this.commands.values()) if (command.clientId === id && !command.completed) this.finish(command, { ok: false, error: 'Browser disconnected' });
    this.broadcast('browser-controller', { clientId: this.controller });
  }
  report(id, state) {
    if (!this.clients.has(id)) return false;
    this.clients.set(id, { ...state, updated: Date.now() });
    if (!this.controller) { this.controller = id; this.broadcast('browser-controller', { clientId: id }); }
    return true;
  }
  snapshot() { return { connected: !!this.controller, controller: this.controller, clients: [...this.clients].map(([id, state]) => ({ id, ready: !!state, controller: id === this.controller })), state: this.clients.get(this.controller) || null }; }
  send(kind, args, event = 'browser-command') {
    const commandId = crypto.randomUUID(), clientId = this.controller;
    const command = { commandId, clientId, kind, args, accepted: !!clientId, executed: false, created: Date.now() };
    if (!clientId) { command.reason = 'NO_BROWSER'; command.completed = true; }
    this.commands.set(commandId, command);
    while (this.commands.size > 128) this.commands.delete(this.commands.keys().next().value);
    this.broadcast(event, event === 'transport' ? { ...args, commandId, clientId } : { kind, args, commandId, clientId });
    return this.result(commandId);
  }
  result(id) { const c = this.commands.get(id); if (!c) return { ok: false, executed: false, reason: 'COMMAND_EXPIRED' }; const { resolve, ...data } = c; return { ...data, ok: c.executed && !c.error }; }
  finish(c, result) {
    if (c.completed) return;
    Object.assign(c, { completed: true, executed: result.ok === true, error: result.error, reason: result.ok ? undefined : 'BROWSER_ERROR', result: result.state });
    c.resolve?.(this.result(c.commandId));
  }
  ack(id, clientId, result) { const c = this.commands.get(id); if (!c || c.clientId !== clientId || c.completed) return false; if (result.state) this.report(clientId, result.state); this.finish(c, result); return true; }
  async wait(id, timeout = 5000) {
    const c = this.commands.get(id);
    if (!c || c.completed) return this.result(id);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { c.resolve = null; resolve({ ...this.result(id), ok: false, reason: 'ACK_TIMEOUT' }); }, timeout);
      c.resolve = (result) => { clearTimeout(timer); c.resolve = null; resolve(result); };
    });
  }
}
