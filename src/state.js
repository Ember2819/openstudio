import { Emitter, COLORS, ROOT_NOTE, arrayBufferToBase64, base64ToArrayBuffer } from './util.js';
import { pruneGroups } from './playlistops.js';
import { validZones } from './audio/zones.js';
import { defaultParams } from './audio/instruments.js';

export const STEPS_PER_BEAT = 4;
export const STEPS_PER_BAR = 16; // in 4/4; a project's bar length is barSteps(project)
export const MIXER_TRACKS = 126; // 0 = master, 1..125 inserts
export const PLAYLIST_TRACKS = 125;
const UNDO_BUDGET = 96 * 1024 * 1024; // characters kept in the undo history (~190 MB of UTF-16)

const makeMixer = () =>
  Array.from({ length: MIXER_TRACKS }, (_, i) => ({
    name: i === 0 ? 'Master' : `Insert ${i}`,
    vol: 0.8,
    pan: 0,
    mute: false,
    solo: false,
    color: null,
    fx: Array.from({ length: 10 }, () => null), // {type, params, on}
    sends: {}, // destination track -> level (fader law)
  }));

// Time signature: [beats per bar, beat unit]. A step is always a 16th note, so a beat is 16 / unit steps.
export const TIME_SIG_UNITS = [2, 4, 8, 16];
export const validTimeSig = (ts) => Array.isArray(ts) && Number.isInteger(ts[0]) && ts[0] >= 1 && ts[0] <= 32 && TIME_SIG_UNITS.includes(ts[1]);
export const beatSteps = (proj) => 16 / (validTimeSig(proj?.timeSig) ? proj.timeSig[1] : 4);
export const barSteps = (proj) => (validTimeSig(proj?.timeSig) ? proj.timeSig[0] : 4) * beatSteps(proj);

const makeTracks = () => Array.from({ length: PLAYLIST_TRACKS }, (_, i) => ({ name: `Track ${i + 1}`, color: null, mute: false, mixer: 0 }));

export function blankProject() {
  const p = {
    version: 1,
    name: 'Untitled',
    bpm: 130,
    timeSig: [4, 4],
    masterPitch: 0,
    mode: 'pattern',
    nextId: 1,
    channels: [],
    patterns: [],
    mixer: makeMixer(),
    playlist: { tracks: makeTracks(), clips: [] },
    automations: [],
    markers: [], // time markers in the playlist: { id, step, name }
    controllerLinks: [], // MIDI CC -> control (src/controllers.js)
    loop: null, // { start, end } in steps
    swing: 0,
    selected: { channel: null, pattern: null, mixer: 0 },
  };
  return p;
}

function sameFrame(a, b) {
  if (a.text !== b.text || a.samples.size !== b.samples.size) return false;
  for (const [id, sample] of a.samples) if (sample !== b.samples.get(id)) return false;
  return true;
}

export class Store extends Emitter {
  constructor() {
    super();
    this.rev = 0; // bumped on every event: lets caches (the tempo map) know the project may have changed
    this.project = blankProject();
    this.samples = new Map(); // sampleId -> { name, data: ArrayBuffer, buffer: AudioBuffer|null }
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.filePath = null;
    this.session = 0; // counts the projects opened since the start
    this.resetToDefault();
  }

  uid() { return this.project.nextId++; }

  emit(evt, data) {
    this.rev++;
    super.emit(evt, data);
  }

  // ---------- project lifecycle ----------
  resetToDefault() {
    this.filePath = null;
    this.project = blankProject();
    this.samples.clear();
    const kit = [
      ['Kick', 36, 1],
      ['Clap', 39, 2],
      ['Hat', 42, 3],
      ['Snare', 38, 4],
    ];
    for (const [name, fixedKey, mixer] of kit) this._addChannel({ name, type: 'sf', bank: 128, program: 25, fixedKey, mixer });
    const pat = this._addPattern();
    this.project.selected.channel = this.project.channels[0].id;
    this.project.selected.pattern = pat.id;
    this.finishLoad();
  }

  finishLoad() {
    this.session++;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.emit('project');
  }

  snapshot() { return JSON.stringify(this.project); }

  // Offline renders can outlive an edit, undo or a project switch. Keep their own
  // event listeners and project state, sharing only immutable audio and its decode cache.
  renderCopy({ mode = this.project.mode, pattern = this.project.selected.pattern, solo } = {}) {
    const copy = new Store();
    copy.project = structuredClone(this.project);
    copy.project.mode = mode;
    copy.project.selected.pattern = pattern;
    if (solo != null) for (const c of copy.project.channels) c.solo = c.id === solo;
    copy.samples = new Map(this.samples);
    return copy;
  }

  // Each snapshot owns only the membership of the sample bank. Audio bytes and
  // decoded buffers are immutable and shared with the live session and renders.
  _frame() { return { text: this.snapshot(), samples: new Map(this.samples) }; }

  _restore(frame) {
    this.project = JSON.parse(frame.text);
    this.samples = frame.samples;
    this.emit('project', { history: true });
  }

  _remember(frame) {
    const top = this.undoStack.at(-1);
    if (!top || !sameFrame(top, frame)) this.undoStack.push(frame);
    let total = 0;
    for (const x of this.undoStack) total += x.text.length;
    while (this.undoStack.length > 200 || (total > UNDO_BUDGET && this.undoStack.length > 10)) total -= this.undoStack.shift().text.length;
    this.redoStack = [];
    this.dirty = true;
  }

  checkpoint() {
    if (!this.editing) this._remember(this._frame());
  }

  /** One synchronous edit, including any nested model actions. Stage asynchronous work first. */
  transaction(fn) {
    if (this.editing) return fn();
    const before = this._frame();
    const dirty = this.dirty;
    this.editing = true;
    this.dirty = true;
    try {
      const result = fn();
      if (sameFrame(before, this._frame())) this.dirty = dirty;
      else this._remember(before);
      return result;
    } catch (err) {
      this.dirty = dirty;
      if (!sameFrame(before, this._frame())) this._restore(before);
      throw err;
    } finally {
      this.editing = false;
    }
  }

  undo() {
    if (!this.undoStack.length || this.editing) return false;
    this.redoStack.push(this._frame());
    this.dirty = true;
    this._restore(this.undoStack.pop());
    return true;
  }

  redo() {
    if (!this.redoStack.length || this.editing) return false;
    this.undoStack.push(this._frame());
    this.dirty = true;
    this._restore(this.redoStack.pop());
    return true;
  }

  serialize(name = this.project.name) {
    const samples = {};
    for (const [id, s] of this.samples) samples[id] = { name: s.name, data: arrayBufferToBase64(s.data) };
    return JSON.stringify({ ...this.project, name, samples });
  }

  /**
   * Load a project from its JSON text. Samples come from the text (base64, as saved in .osp files) or, with
   * `opts.samples` ([{ id, name, data: ArrayBuffer }]), as raw buffers (autosave recovery).
   */
  load(text, filePath = null, opts = {}) {
    const raw = JSON.parse(text);
    if (!raw || !Array.isArray(raw.channels) || !Array.isArray(raw.patterns)) throw new Error('Not an OpenStudio project');
    const { samples = {}, ...project } = raw;
    const list = opts.samples
      ? opts.samples.map((s) => [Number(s.id), s.name, s.data])
      : Object.entries(samples).map(([id, s]) => [Number(id), s.name, base64ToArrayBuffer(s.data)]);
    // Normalize off to the side. A failure must leave the current session and its undo history intact.
    const next = new Store();
    const base = blankProject();
    next.project = { ...base, ...project, mixer: this._mergeMixer(base.mixer, project.mixer) };
    next._normalizeLoaded(base, list.map(([id]) => id));
    for (const [id, name, data] of list) next.samples.set(id, { name, data, buffer: null });
    this.project = next.project;
    this.samples = next.samples;
    this.filePath = filePath;
    this.finishLoad();
  }

  /** Fill in anything an older or hand-edited file is missing so the rest of the app can rely on it. */
  _normalizeLoaded(base, sampleIds = []) {
    const p = this.project;
    p.selected = { ...base.selected, ...(p.selected || {}) };
    p.automations = Array.isArray(p.automations) ? p.automations : [];
    p.controllerLinks = (Array.isArray(p.controllerLinks) ? p.controllerLinks : []).filter((l) => l && Number.isInteger(l.cc) && l.target && typeof l.target.kind === 'string');
    p.markers = (Array.isArray(p.markers) ? p.markers : []).filter((m) => m && Number.isFinite(m.step) && m.step >= 0)
      .map((m) => ({ id: m.id, step: m.step, name: String(m.name ?? 'Marker') }));
    const pl = p.playlist && typeof p.playlist === 'object' ? p.playlist : {};
    const tracks = Array.isArray(pl.tracks) ? pl.tracks : [];
    p.playlist = {
      tracks: base.playlist.tracks.map((t, i) => ({ ...t, ...(tracks[i] || {}), mixer: tracks[i]?.mixer ?? 0 })),
      clips: (Array.isArray(pl.clips) ? pl.clips : []).filter((c) => c && Number.isFinite(c.start) && Number.isFinite(c.len) && c.len > 0),
    };
    for (const c of p.playlist.clips) {
      c.type ||= 'pattern';
      c.offset ??= 0;
      c.track = Math.min(Math.max(0, c.track | 0), PLAYLIST_TRACKS - 1);
    }
    for (const a of p.automations) {
      if (!a?.target || !Array.isArray(a.points) || a.points.some((pt) => !Number.isFinite(pt?.x) || !Number.isFinite(pt.y))) {
        throw new Error('Invalid automation curve');
      }
    }
    for (const pat of p.patterns) {
      if (!pat || typeof pat !== 'object' || Array.isArray(pat)) throw new Error('Invalid pattern');
      pat.notes ??= {};
      if (typeof pat.notes !== 'object' || Array.isArray(pat.notes)) throw new Error('Invalid pattern notes');
      for (const list of Object.values(pat.notes)) {
        if (!Array.isArray(list) || list.some((n) => !Number.isInteger(n?.p) || !Number.isFinite(n.s) || !(n.l > 0 && Number.isFinite(n.l)))) {
          throw new Error(`Invalid notes in ${pat.name || 'pattern'}`);
        }
      }
      pat.bars = Math.max(1, pat.bars | 0);
    }
    for (const ch of p.channels) {
      if (!ch || typeof ch !== 'object' || Array.isArray(ch)) throw new Error('Invalid channel');
      ch.params = { ...defaultParams(ch.type, ch.voice), ...(ch.params || {}) };
      if (!Number.isFinite(ch.vol)) ch.vol = 0.78;
      if (!Number.isFinite(ch.pan)) ch.pan = 0;
      ch.color ||= COLORS[(ch.id * 5) % COLORS.length];
      ch.rootPitch ??= ROOT_NOTE;
      if (!(ch.mixer >= 0 && ch.mixer < MIXER_TRACKS)) ch.mixer = 0;
      // sampler slices: sorted fractions starting at 0
      if (ch.zones !== undefined && !(validZones(ch.zones) && ch.zones.every((z) => sampleIds.includes(z.sampleId)))) delete ch.zones;
      if (ch.slices !== undefined && !(Array.isArray(ch.slices) && ch.slices.length && ch.slices.every((x, i) => Number.isFinite(x) && x >= 0 && x < 1 && (i === 0 || x > ch.slices[i - 1])))) delete ch.slices;
    }
    if (!p.patterns.length) this._addPattern();
    if (!this.pattern(p.selected.pattern)) p.selected.pattern = p.patterns[0].id;
    if (!this.channel(p.selected.channel)) p.selected.channel = p.channels[0]?.id ?? null;
    if (!(p.selected.mixer >= 0 && p.selected.mixer < MIXER_TRACKS)) p.selected.mixer = 0;
    // ids must stay unique even if nextId was lost
    let maxId = 0;
    const seen = (id) => { if (Number.isFinite(id)) maxId = Math.max(maxId, id); };
    p.channels.forEach((c) => seen(c.id));
    p.patterns.forEach((x) => seen(x.id));
    p.playlist.clips.forEach((c) => {
      seen(c.id);
      if (/^g[0-9]{1,15}$/.test(c.group)) seen(Number(c.group.slice(1)));
    });
    p.automations.forEach((a) => seen(a.id));
    p.markers.forEach((m) => seen(m.id));
    sampleIds.forEach(seen);
    p.nextId = Math.max(p.nextId || 1, maxId + 1);
    for (const m of p.markers) if (!Number.isFinite(m.id)) m.id = p.nextId++;
    if (!Number.isFinite(p.bpm) || p.bpm <= 0) p.bpm = base.bpm;
    if (!validTimeSig(p.timeSig)) p.timeSig = [4, 4];
  }

  _mergeMixer(base, saved) {
    if (!Array.isArray(saved)) return base;
    return base.map((b, i) => {
      const m = saved[i];
      if (!m) return b;
      const out = { ...b, ...m, fx: b.fx.map((_, k) => m.fx?.[k] ?? null), sends: m.sends ?? {} };
      if (!Number.isFinite(out.vol)) out.vol = b.vol;
      if (!Number.isFinite(out.pan)) out.pan = b.pan;
      if (out.group !== undefined && !(i > 0 && Number.isInteger(out.group) && out.group >= 1 && out.group <= 8)) delete out.group;
      return out;
    });
  }

  // ---------- accessors ----------
  channel(id) { return this.project.channels.find((c) => c.id === id) || null; }
  pattern(id) { return this.project.patterns.find((p) => p.id === id) || null; }
  get currentPattern() { return this.pattern(this.project.selected.pattern) || this.project.patterns[0]; }
  get selectedChannel() { return this.channel(this.project.selected.channel) || this.project.channels[0] || null; }

  notesOf(pat, chId) {
    if (!pat.notes[chId]) pat.notes[chId] = [];
    return pat.notes[chId];
  }

  patternSteps(pat) {
    let end = 0;
    for (const list of Object.values(pat.notes)) for (const n of list) end = Math.max(end, n.s + n.l);
    const bar = barSteps(this.project);
    return Math.max(pat.bars, Math.ceil(end / bar - 1e-6)) * bar;
  }

  /** Steps in a bar / a beat of the project's time signature. */
  get barSteps() { return barSteps(this.project); }
  get beatSteps() { return beatSteps(this.project); }

  /** Grow the pattern if a note extends past its end (like FL's auto-extending patterns). */
  normalizePattern(pat) {
    let end = 0;
    for (const list of Object.values(pat.notes)) for (const n of list) end = Math.max(end, n.s + n.l);
    pat.bars = Math.max(pat.bars, Math.ceil(end / barSteps(this.project) - 1e-6), 1);
  }

  // ---------- channels ----------
  _addChannel({ name, type, voice = null, preset = null, mixer = 0, sampleId = null, color = null, bank = 0, program = 0, fixedKey = null, rootPitch = ROOT_NOTE }) {
    const id = this.uid();
    const ch = {
      id,
      name,
      type, // 'sf' | 'drum' | 'sampler' | a generator from ENGINES (synth, fm, organ, pluck, sfx)
      voice,
      params: { ...defaultParams(type, voice), ...(preset || {}) },
      vol: 0.78,
      pan: 0,
      mixer,
      mute: false,
      solo: false,
      color: color || COLORS[(id * 5) % COLORS.length],
      sampleId,
      rootPitch,
    };
    if (type === 'sf') Object.assign(ch, { bank, program, fixedKey });
    this.project.channels.push(ch);
    return ch;
  }

  addChannel(spec) {
    this.checkpoint();
    const ch = this._addChannel(spec);
    this.project.selected.channel = ch.id;
    this.emit('channels');
    this.emit('selection');
    return ch;
  }

  removeChannel(id) {
    const i = this.project.channels.findIndex((c) => c.id === id);
    if (i < 0) return;
    this.checkpoint();
    this.project.channels.splice(i, 1);
    this.removeBindings((t) => (t.kind === 'channel' || t.kind === 'chparam') && t.id === id);
    for (const p of this.project.patterns) delete p.notes[id];
    if (this.project.selected.channel === id) this.project.selected.channel = this.project.channels[Math.max(0, i - 1)]?.id ?? null;
    this.emit('channels');
    this.emit('selection');
    this.emit('notes');
  }

  cloneChannel(id) {
    const src = this.channel(id);
    if (!src) return null;
    this.checkpoint();
    const copy = { ...JSON.parse(JSON.stringify(src)), id: this.uid(), name: `${src.name} #2` };
    const idx = this.project.channels.indexOf(src);
    this.project.channels.splice(idx + 1, 0, copy);
    for (const p of this.project.patterns) {
      if (p.notes[id]) p.notes[copy.id] = p.notes[id].map((n) => ({ ...n }));
    }
    this.project.selected.channel = copy.id;
    this.emit('channels');
    this.emit('selection');
    this.emit('notes');
    return copy;
  }

  /** Move a channel up (-1) or down (+1) in the rack. */
  moveChannel(id, dir) {
    const list = this.project.channels;
    const i = list.findIndex((c) => c.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return false;
    this.checkpoint();
    [list[i], list[j]] = [list[j], list[i]];
    this.emit('channels');
    return true;
  }

  /** Include reserved inserts and routing destinations even if they have no channel of their own. */
  usedMixerTracks() {
    const p = this.project;
    const used = new Set([0]);
    for (const ch of p.channels) used.add(ch.mixer);
    for (const t of p.playlist.tracks) used.add(t.mixer);
    for (const { target } of [...p.automations, ...p.controllerLinks]) {
      if (target.kind === 'mixer' || target.kind === 'fx') used.add(target.track);
    }
    p.mixer.forEach((m, i) => {
      const sends = Object.keys(m.sends);
      if (m.name !== `Insert ${i}` || m.vol !== 0.8 || m.pan !== 0 || m.mute || m.solo || m.color ||
          m.master === false || m.group || m.bus || m.fx.some(Boolean) || sends.length) used.add(i);
      for (const to of sends) used.add(Number(to));
      for (const fx of m.fx) if (fx?.params?.source != null) used.add(fx.params.source);
    });
    return used;
  }

  freeMixerTrack() {
    const used = this.usedMixerTracks();
    for (let i = 1; i < MIXER_TRACKS; i++) if (!used.has(i)) return i;
    return null;
  }

  selectChannel(id) {
    if (this.project.selected.channel === id) return;
    this.project.selected.channel = id;
    this.emit('selection');
  }

  // ---------- patterns ----------
  _addPattern(name) {
    const id = this.uid();
    const n = this.project.patterns.length + 1;
    const pat = { id, name: name || `Pattern ${n}`, color: COLORS[(n - 1 + 3) % COLORS.length], bars: 1, notes: {} };
    this.project.patterns.push(pat);
    return pat;
  }

  addPattern(name) {
    this.checkpoint();
    const pat = this._addPattern(name);
    this.project.selected.pattern = pat.id;
    this.emit('patterns');
    this.emit('selection');
    return pat;
  }

  clonePattern(id) {
    const src = this.pattern(id);
    if (!src) return null;
    this.checkpoint();
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = this.uid();
    copy.name = `${src.name} (copy)`;
    this.project.patterns.splice(this.project.patterns.indexOf(src) + 1, 0, copy);
    this.project.selected.pattern = copy.id;
    this.emit('patterns');
    this.emit('selection');
    return copy;
  }

  removePattern(id) {
    if (this.project.patterns.length <= 1) return false;
    const i = this.project.patterns.findIndex((p) => p.id === id);
    if (i < 0) return false;
    this.checkpoint();
    this.project.patterns.splice(i, 1);
    this.project.playlist.clips = this.project.playlist.clips.filter((c) => c.type !== 'pattern' || c.pat !== id);
    pruneGroups(this);
    if (this.project.selected.pattern === id) this.project.selected.pattern = this.project.patterns[Math.max(0, i - 1)].id;
    this.emit('patterns');
    this.emit('playlist');
    this.emit('selection');
    return true;
  }

  selectPattern(id) {
    if (this.project.selected.pattern === id || !this.pattern(id)) return;
    this.project.selected.pattern = id;
    this.emit('selection');
  }

  stepPattern(dir) {
    const list = this.project.patterns;
    const i = list.findIndex((p) => p.id === this.project.selected.pattern);
    const next = list[(i + dir + list.length) % list.length];
    this.selectPattern(next.id);
  }

  // ---------- notes ----------
  addNote(pat, chId, note) {
    const n = { p: note.p, s: note.s, l: note.l, v: note.v ?? 0.78 };
    // per-note extras survive copy / paste / duplicate
    if (note.pan) n.pan = note.pan;
    if (note.fine) n.fine = note.fine;
    if (note.m) n.m = true;
    if (note.mx) n.mx = note.mx;
    if (note.my) n.my = note.my;
    if (note.sl) n.sl = true;
    this.notesOf(pat, chId).push(n);
    // Only this note can extend the pattern. Rescanning it on every insertion made paste and MIDI drops quadratic.
    pat.bars = Math.max(pat.bars, 1, Math.ceil((n.s + n.l) / this.barSteps - 1e-6));
    return n;
  }

  toggleStep(pat, chId, step, on) {
    const list = this.notesOf(pat, chId);
    const hits = list.filter((n) => n.s >= step - 1e-6 && n.s < step + 1 - 1e-6);
    if (on === undefined) on = hits.length === 0;
    if (on && hits.length === 0) {
      list.push({ p: this.channel(chId)?.rootPitch ?? ROOT_NOTE, s: step, l: 1, v: 0.78 });
      this.normalizePattern(pat);
    } else if (!on && hits.length) {
      pat.notes[chId] = list.filter((n) => !hits.includes(n));
    }
    this.emit('notes');
  }

  // ---------- playlist ----------
  /** Available lanes for [start, start + len). Automatic audio placement must not insert extra effects. */
  freePlaylistTracks(start, len, { audio = false, muted = false } = {}) {
    const { clips, tracks } = this.project.playlist;
    const busy = new Set();
    for (const c of clips) if (c.start < start + len && c.start + c.len > start) busy.add(c.track);
    const free = [];
    tracks.forEach((t, i) => {
      if (!busy.has(i) && !!t.mute === muted && (!audio || t.mixer === 0)) free.push(i);
    });
    return free;
  }

  addClip(clip) {
    if (!Number.isInteger(clip.track) || !this.project.playlist.tracks[clip.track]) throw new RangeError('Invalid playlist track');
    const c = { type: 'pattern', offset: 0, mute: false, ...clip, id: this.uid() };
    this.project.playlist.clips.push(c);
    return c;
  }

  /** Remove controls with their target so a replacement cannot inherit unrelated automation. */
  removeBindings(matches) {
    const p = this.project;
    const removed = new Set(p.automations.filter((a) => matches(a.target)).map((a) => a.id));
    if (removed.size) {
      p.automations = p.automations.filter((a) => !removed.has(a.id));
      p.playlist.clips = p.playlist.clips.filter((c) => c.type !== 'auto' || !removed.has(c.autoId));
      pruneGroups(this);
      this.emit('playlist');
    }
    const links = p.controllerLinks.filter((l) => !matches(l.target));
    if (links.length !== p.controllerLinks.length) {
      p.controllerLinks = links;
      this.emit('controllers');
    }
  }

  /** Restore one insert or the whole mixer, keeping names, colors and instrument assignments. */
  resetMixer(track = null) {
    this.checkpoint();
    this.removeBindings((t) => t.kind === 'fx' && (track == null || t.track === track));
    this.project.mixer.forEach((m, i) => {
      if (track != null && track !== i) return;
      Object.assign(m, { vol: 0.8, pan: 0, mute: false, solo: false, fx: m.fx.map(() => null), sends: {} });
      delete m.master;
      delete m.group;
      delete m.bus;
    });
  }

  replaceEffect(track, slot, effect) {
    const fx = this.project.mixer[track].fx;
    if (fx[slot]?.type !== effect?.type) {
      this.removeBindings((t) => t.kind === 'fx' && t.track === track && t.slot === slot);
    }
    fx[slot] = effect;
  }

  /** Swap two effects and keep their MIDI controls and automation attached. */
  swapEffectSlots(i, k, j) {
    const fx = this.project.mixer[i].fx;
    [fx[k], fx[j]] = [fx[j], fx[k]];
    // A MIDI link and an automation lane can reference the very same target object.
    const targets = new Set([...this.project.automations, ...this.project.controllerLinks].map((binding) => binding.target));
    for (const t of targets) {
      if (t.kind !== 'fx' || t.track !== i) continue;
      if (t.slot === k) t.slot = j; else if (t.slot === j) t.slot = k;
    }
  }

  // ---------- mixer routing ----------
  /** Would sending `from` -> `to` create a feedback loop? */
  wouldCycle(from, to) {
    if (from === to) return true;
    const stack = [to];
    const seen = new Set();
    while (stack.length) {
      const n = stack.pop();
      if (n === from) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      for (const d of Object.keys(this.project.mixer[n].sends || {})) stack.push(Number(d));
    }
    return false;
  }

  // ---------- automation ----------
  automation(id) { return this.project.automations.find((a) => a.id === id) || null; }

  addAutomation({ name, target, value, len = this.barSteps }) {
    const a = { id: this.uid(), name, color: '#c9a04f', target, len, points: [{ x: 0, y: value }, { x: len, y: value }] };
    this.project.automations.push(a);
    return a;
  }

  playlistEndStep() {
    let end = 0;
    for (const c of this.project.playlist.clips) end = Math.max(end, c.start + c.len);
    return end;
  }

  // ---------- samples ----------
  addSample(name, data, buffer = null) {
    const id = this.uid();
    this.samples.set(id, { name, data, buffer });
    return id;
  }
}
