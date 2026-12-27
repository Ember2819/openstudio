import { Emitter } from './util.js';

export const fold = (name) => name.trim().normalize('NFC').toLowerCase();

export function savedPreset(meta, type, name, values) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || /[\\/\p{Cc}]/u.test(name)) {
    throw new Error('Use a preset name of 1–80 characters without a slash or line break.');
  }
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Missing preset parameters.');
  const params = {};
  for (const m of meta) {
    if (m.type === 'track') continue;
    const value = Object.hasOwn(values, m.key) ? values[m.key] : m.def;
    const valid = m.type === 'toggle' ? typeof value === 'boolean' : m.type === 'select' ? m.options.includes(value)
      : Number.isFinite(value) && value >= m.min && value <= m.max;
    if (!valid) throw new Error('Invalid preset value for ' + m.label + '.');
    params[m.key] = value;
  }
  return Object.freeze({ type, name: name.trim(), category: 'My presets', user: true, params: Object.freeze(params) });
}

/** Local patches never store project references, routing, sample data or
 * channel ids. A project embeds its own parameters and plays without them. */
export class PresetLibrary extends Emitter {
  constructor({ key, factory, patch, storage = () => globalThis.localStorage }) {
    super();
    this.storage = storage;
    this.key = key;
    this.factory = factory;
    this.patch = patch;
    this.entries = factory;
    this.reload();
  }

  reload() {
    try {
      const raw = this.storage().getItem(this.key);
      const rows = raw == null ? [] : JSON.parse(raw);
      if (!Array.isArray(rows)) throw new Error('Expected a list of presets.');
      const taken = new Set(this.factory.map((p) => p.type + '/' + fold(p.name)));
      const programs = rows.map(({ type, name, params }) => {
        const item = this.patch(type, name, params);
        const id = type + '/' + fold(name);
        if (taken.has(id)) throw new Error('Duplicate preset name.');
        taken.add(id);
        return item;
      });
      this.error = null;
      this.raw = raw;
      this.install(programs);
    } catch (err) {
      // Preserve the last valid library. Do not overwrite unreadable data.
      this.error = 'Cannot read saved presets. ' + err.message;
    }
  }

  install(programs) {
    this.entries = Object.freeze([...programs, ...this.factory]);
    this.emit('change');
  }

  persist(programs) {
    if (this.error) throw new Error(this.error);
    const raw = JSON.stringify(programs.map(({ type, name, params }) => ({ type, name, params })));
    const storage = this.storage();
    if (storage.getItem(this.key) !== this.raw) {
      this.reload();
      throw new Error('The preset library changed in another window. Check the latest version and try again.');
    }
    storage.setItem(this.key, raw);
    this.raw = raw;
    this.install(programs);
  }

  find(type, name) {
    const match = fold(name);
    return this.entries.find((p) => p.type === type && fold(p.name) === match);
  }

  save(source, name, replace = null) {
    const p = this.patch(source.type, name, source.params);
    const taken = this.find(source.type, p.name);
    if (taken && !taken.user) throw new Error('A factory preset has this name. Choose a different name.');
    if ((taken ?? null) !== replace) throw new Error('A saved preset has this name or has changed. Check the library and try again.');
    this.persist([p, ...this.entries.filter((item) => item.user && item !== replace)]);
    return p;
  }

  remove(item) {
    if (!item?.user || !this.entries.includes(item)) throw new Error('Choose an existing saved preset.');
    this.persist(this.entries.filter((p) => p.user && p !== item));
  }
}
