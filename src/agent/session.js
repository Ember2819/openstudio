import { Emitter } from '../util.js';

const HISTORY_LIMIT = 24;

/** Per-window activity. Never keep arguments, return values or file paths. */
export class AgentSession extends Emitter {
  constructor(info, api) {
    super();
    this.url = info.url;
    this.port = info.port;
    this.access = info.access;
    this.saving = false;
    this.warning = '';
    this.api = api;
    this.active = new Map();
    this.recent = [];
    this.calls = 0;
  }

  async setAccess(mode) {
    if (this.saving || (this.access === mode && !this.warning)) return;
    this.saving = true;
    this.warning = '';
    this.emit('access');
    try {
      const error = await this.api.setAccess(mode, this.access);
      this.access = mode;
      if (error) this.warning = 'Changed for this session only. Select the mode again to retry saving.';
    } catch (err) {
      this.warning = `Could not change access. ${err.message}`;
    } finally {
      this.saving = false;
      this.emit('access');
    }
  }

  activity({ id, name, status }) {
    const running = status === 'running';
    const entry = this.active.get(id) ?? { id, name, time: Date.now(), start: performance.now() };
    entry.status = status;
    if (running) this.active.set(id, entry);
    else {
      this.active.delete(id);
      entry.ms = Math.round(performance.now() - entry.start);
      this.calls++;
      this.recent.unshift(entry);
      if (this.recent.length > HISTORY_LIMIT) this.recent.pop();
    }
    this.emit('activity', { name, running, ok: status === 'done' });
  }

  get rows() {
    return [...this.active.values(), ...this.recent].slice(0, HISTORY_LIMIT);
  }

  clear() {
    this.recent.length = 0;
    this.emit('activity');
  }
}
