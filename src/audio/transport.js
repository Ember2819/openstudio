import { checkStep, clipMuted, patternSongStep, playlistSolo } from '../timeline.js';
import { Emitter } from '../util.js';
import { STEPS_PER_BEAT, barSteps, beatSteps } from '../state.js';
import { automationLanes, channelAt, scheduleControls } from './automation-playback.js';
import { playlistSources, preparePlaylist, refreshPlaylist } from './playlist-live.js';
import { TempoMap } from '../tempo.js';
import { NoteRecorder, patternLocation, RECORD_TIMING } from './record-notes.js';
import { scheduleNote } from './mono.js';
import { notesAtSeek, resumeNotes } from './note-chase.js';
import { secondsBetween, startAudioClip } from './cliptime.js';

const LOOKAHEAD = 0.12; // seconds scheduled ahead
const TICK_MS = 25;
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// ------------------------------------------------------------------ note index
// Every scheduled step used to visit every note of every pattern that is playing, which made a long pattern (an
// imported MIDI song is one pattern per track, hundreds of bars long) cost O(all its notes) on every step. Patterns
// are indexed instead: notes are bucketed by whole step so a step only looks at the notes that can start in it.
// Notes are edited in place (a piano-roll drag moves `s` without an event), so an index is only trusted after its
// snapshot of every note (same object, same start and length, in the same order) still matches — one cheap pass per
// cache generation (`opts.lengths`: a scheduling tick live, a whole offline render), which also replaces the
// pattern-length pass that ran there before.
const BUCKETS = 1 << 20; // notes past this many steps (or before 0) are kept in a list that is always checked
const indexes = new WeakMap(); // pattern -> { gen, bars, bar, len, lists: { [channel id]: list } }

function indexList(arr) {
  const n = arr.length;
  const list = { arr, refs: arr.slice(), s: new Array(n), l: new Array(n), buckets: [], odd: [] };
  for (let i = 0; i < n; i++) {
    const note = arr[i];
    list.s[i] = note.s;
    list.l[i] = note.l;
    const k = Math.floor(note.s);
    if (k >= 0 && k < BUCKETS) (list.buckets[k] ??= []).push(i); else list.odd.push(i);
  }
  return list;
}

function indexValid(ix, pat, bar) {
  if (ix.bars !== pat.bars || ix.bar !== bar) return false;
  let keys = 0;
  for (const key in pat.notes) {
    const list = ix.lists[key];
    const arr = pat.notes[key];
    if (!list || list.arr !== arr) return false;
    keys++;
    if (!Array.isArray(arr)) continue;
    const { refs, s, l } = list;
    if (arr.length !== refs.length) return false;
    for (let i = 0; i < arr.length; i++) {
      const n = arr[i];
      if (n !== refs[i] || n.s !== s[i] || n.l !== l[i]) return false;
    }
  }
  return keys === ix.keys;
}

/** The note index of a pattern, rebuilt when its notes changed; checked once per cache generation `gen`. */
function noteIndex(store, pat, gen) {
  let ix = indexes.get(pat);
  if (ix && gen && ix.gen === gen) return ix;
  const bar = barSteps(store.project);
  if (!ix || !indexValid(ix, pat, bar)) {
    ix = { bars: pat.bars, bar, len: store.patternSteps(pat), lists: Object.create(null), keys: 0 };
    for (const key in pat.notes) {
      const arr = pat.notes[key];
      ix.lists[key] = Array.isArray(arr) ? indexList(arr) : { arr, refs: [], buckets: [], odd: [] };
      ix.keys++;
    }
    indexes.set(pat, ix);
  }
  ix.gen = gen;
  return ix;
}

/**
 * Fire everything that starts on `step`: notes, audio clips, automation. Shared by live playback and
 * offline export. opts: { metronome, first, lengths, from, to } — `first` is true on the first step after a
 * start/seek/loop jump, so audio clips that are already running get started part-way in. `from` is a
 * fractional song position when playback resumes part-way into `step`. Held instruments resume and the
 * rest keep their exact timing, so Play continues where Pause left off instead of re-playing the step. `to` is
 * a fractional song position inside `step` where playback leaves it (a loop end that is not on a step): nothing
 * from there on is played. `lengths` is an optional Map the caller may keep for a short while (a scheduling tick, a
 * render batch) while the project does not change: pattern lengths and note indexes are reused for as long as it
 * is kept instead of being checked again on every step.
 */
export function scheduleStep(store, engine, step, time, sd, opts = {}) {
  const proj = store.project;
  const over = opts.from != null ? clamp01(opts.from - step) : 0; // how much of `step` is already behind us
  const stepEnd = opts.to != null ? Math.min(step + 1, opts.to) : step + 1;
  if (opts.metronome && step % beatSteps(proj) === 0 && over < 1e-6) engine.click(time, step % barSteps(proj) === 0);
  if (!opts.refill && engine.stepped?.size) engine.stepEffects(step, time, sd);

  const anySolo = proj.channels.some((c) => c.solo);
  const swing = proj.swing || 0;
  const tempo = opts.tempo?.varies ? opts.tempo : null;
  const gen = opts.lengths;
  const lengthOf = (pat) => {
    let len = opts.lengths?.get(pat.id);
    if (len === undefined) { len = noteIndex(store, pat, gen).len; opts.lengths?.set(pat.id, len); }
    return len;
  };
  let lanes;
  const hits = [];
  // play the notes of a pattern between `lo` and `hi` (song steps, at most one apart); `local` is where `lo` is in it
  const emit = (pat, local, lo, hi, clipId = 0) => {
    const len = lengthOf(pat);
    const ix = noteIndex(store, pat, gen);
    const span = hi - lo;
    const when = time + (lo - step - over) * sd;
    // buckets that can hold a note starting in [local, local + span) (the test below has 1e-6 of slack), and the
    // start of the pattern when the window runs past its end (notes that wrap around into it)
    const k0 = Math.floor(local - 1e-6 - 1e-9);
    const k1 = Math.floor(local + span - 1e-6 + 1e-9);
    const w1 = Math.min(k0 - 1, Math.floor(local + span - len - 1e-6 + 1e-9));
    const filter = opts.refill && !opts.refill.has(clipId);
    for (const ch of proj.channels) {
      if (filter && !opts.channels.has(ch.id)) continue;
      if (ch.mute || (anySolo && !ch.solo)) continue;
      const list = ix.lists[ch.id];
      if (!list?.arr) continue;
      const notes = list.refs;
      hits.length = 0;
      let sources = 0;
      // Compare absolute endpoints. Subtracting local from the note first can round
      // a boundary hit into both adjacent steps, triggering the voice twice.
      const scan = (b) => {
        if (!b) return;
        const before = hits.length;
        for (let i = 0; i < b.length; i++) {
          const n = notes[b[i]];
          if (n.m) continue;
          // a pattern that does not sit on the grid can wrap around within the step
          if ((n.s >= local - 1e-6 ? n.s : n.s + len) < local + span - 1e-6) hits.push(b[i]);
        }
        if (hits.length > before) sources++;
      };
      for (let k = Math.max(0, k0); k <= k1; k++) scan(list.buckets[k]);
      for (let k = 0; k <= w1; k++) scan(list.buckets[k]);
      scan(list.odd);
      if (!hits.length) continue;
      if (sources > 1) hits.sort((x, y) => x - y); // the notes' own order, as before
      let slides = null;
      for (let h = 0; h < hits.length; h++) {
        const n = notes[hits[h]];
        const into = (n.s >= local - 1e-6 ? n.s : n.s + len) - local;
        const at = when + into * sd + (Math.floor(n.s + 1e-6) % 2 === 1 ? swing * sd * 0.5 : 0);
        if (opts.refill && at < opts.now) continue;
        const played = opts.monitor?.get(n);
        if (played != null && Math.abs(played - (opts.elapsed + lo + into - (opts.from ?? step))) < 1e-6) continue;
        // slide notes bend what is sounding, so they go after the notes that start with them
        let duration = tempo ? secondsBetween(tempo, sd, lo + into, lo + into + n.l) : n.l * sd;
        if (opts.until != null) {
          if (at >= opts.until) continue; // e.g. a swung onset beyond a fractional selection
          if (!n.sl) duration = Math.min(duration, opts.until - at);
        }
        if (n.sl) (slides ??= []).push([n, at, duration]);
        else {
          scheduleNote(engine, channelAt(store, lanes, ch, lo + into), n, at, duration, proj.mode === 'song' ? clipId : undefined);
        }
      }
      if (slides) for (const [n, at, duration] of slides) scheduleNote(engine, ch, n, at, duration, clipId);
    }
  };

  // An empty arrangement can preview the edited pattern. Muting the last
  // clip or track must leave silence, including during live playback.
  const songFallback = proj.mode === 'song' && !engine.offline && !opts.only && !proj.playlist.clips.length;
  const pattern = proj.mode === 'pattern' || songFallback;
  if (!pattern) {
    lanes = automationLanes(store, gen, engine.preMaster);
    if (!opts.refill) scheduleControls(store, engine, lanes, step + over, stepEnd, time, sd, opts.first);
  }
  if (opts.first && step + over > 0) {
    const events = opts.carry ?? notesAtSeek(store, step + over, sd, tempo, {
      only: opts.only, fallback: songFallback, playHeld: opts.playHeld,
    });
    resumeNotes(store, engine, lanes, events, time, opts.until);
  }
  const endTime = time + (stepEnd - step - over) * sd;
  if (pattern) {
    const pat = store.currentPattern;
    if (pat) emit(pat, (step + over) % lengthOf(pat), step + over, stepEnd);
    engine.mono?.flush(engine, endTime);
    return;
  }

  const solo = playlistSolo(proj);
  for (const original of proj.playlist.clips) {
    const clip = opts.joins?.has(original) ? opts.joins.get(original) : original;
    if (!clip) continue;
    if (opts.refill && ((clip.type || 'pattern') !== 'pattern' || (!opts.channels.size && !opts.refill.has(clip.id)))) continue;
    // clips need not start or end on a step: [lo, hi) is the part of this step the clip covers
    const lo = Math.max(step + over, clip.start);
    const hi = Math.min(stepEnd, clip.start + clip.len);
    if (hi - lo < 1e-6 || clipMuted(proj, clip, solo)) continue;
    const when = time + (lo - step - over) * sd;
    // opts.only: render just these clips (automation keeps applying)
    if (opts.only && clip.type !== 'auto' && !opts.only.has(clip.id)) continue;
    const track = proj.playlist.tracks[clip.track];
    const type = clip.type || 'pattern';
    if (type === 'pattern') {
      const pat = store.pattern(clip.pat);
      if (!pat) continue;
      const len = lengthOf(pat);
      emit(pat, (((lo - clip.start + clip.offset) % len) + len) % len, lo, hi, clip.id);
    } else if (type === 'audio') {
      if (clip.start < step + over - 1e-6 && !opts.first) continue; // already playing
      const sample = store.samples.get(clip.sampleId);
      if (!sample?.buffer) continue;
      startAudioClip(engine, clip, sample, track?.mixer ?? 0, when, lo, sd, tempo, opts.until);
    }
  }
  engine.mono?.flush(engine, endTime);
}

/**
 * Step-based sequencer. One "step" = a 16th note. Position is exposed in (fractional) steps.
 */
export class Transport extends Emitter {
  constructor(store, engine) {
    super();
    this.store = store;
    this.engine = engine;
    this.playing = false;
    this.recording = false;
    // what Record captures: notes from the keyboard / MIDI into the piano roll, audio input into the playlist
    this.recordNotes = globalThis.localStorage?.getItem('openstudio.recordNotes') !== '0';
    this.recordAudio = globalThis.localStorage?.getItem('openstudio.recordAudio') === '1';
    const bars = Number(globalThis.localStorage?.getItem('openstudio.countIn'));
    this.countIn = [1, 2, 4].includes(bars) ? bars : 0;
    this.lastCountIn = this.countIn || 1;
    this.waitForInput = false;
    this.pending = null;
    this.count = null;
    this.metronome = false;
    this.playHeld = globalThis.localStorage?.getItem('openstudio.playHeld') !== '0';
    this.loopEnabled = false;
    this.punch = false;
    this.punchEnd = null;
    this.punchPass = null;
    this.jumped = true;
    this.startStep = 0; // where Stop returns to
    this.resumeStep = 0; // where Play resumes from
    this.nextStep = 0;
    this.from = null; // fractional song position when resuming part-way into nextStep
    this.nextTime = 0;
    this.timer = null;
    this.queue = []; // {time, step} history for UI position
    const timing = globalThis.localStorage?.getItem('openstudio.recordTiming');
    this.recordTiming = RECORD_TIMING.some(([id]) => id === timing) ? timing : 'both';
    this.noteRecorder = new NoteRecorder(this);
    this.openRecordNotes = this.noteRecorder.held;
    this.tempo = new TempoMap(store);
    this.songTempo = new TempoMap(store, 'song');
    store.on('playlist', () => refreshPlaylist(this));
    const checkPunch = () => {
      if (this.punch && !this.hasRange) {
        if (this.recording && (this.pending || this.playing)) this.stop();
        this.punch = false;
        this.emit('change');
      }
    };
    store.on('loop', checkPunch);
    store.on('sampleReady', () => refreshPlaylist(this));
    // a new or loaded project stops playback; undo / redo keeps it going (the scheduler reads the project afresh on every step)
    let session = store.session;
    store.on('project', (e) => {
      // Snapshots contain new note objects. Never edit a detached note on key-up.
      this.noteRecorder.reset();
      if (store.session !== session) {
        session = store.session;
        this.startStep = this.resumeStep = 0;
        this.recording = this.loopEnabled = this.waitForInput = this.punch = false;
        this.stop();
      } else if (this.playing && !e?.history) this.stop();
      else refreshPlaylist(this, { restored: true });
      checkPunch();
    });
  }

  get ctx() { return this.engine.ctx; }
  get bpm() { return this.store.project.bpm; }
  /** Length of a step at the project tempo (seconds). With tempo automation use `tempo.stepDur(step)`. */
  get stepDur() { return 60 / this.bpm / STEPS_PER_BEAT; }

  /** The tempo at the play position: follows tempo automation while the song plays. */
  currentBpm() { return this.tempo.bpm(this.position()); }
  get mode() { return this.store.project.mode; }

  /** Preview the edited pattern only when there is no arrangement yet. */
  get effectiveMode() {
    return this.mode === 'song' && !this.store.project.playlist.clips.length ? 'pattern' : this.mode;
  }

  setMode(mode) {
    if (this.store.project.mode === mode) return;
    if (mode !== 'song' && this.punch) {
      if (this.recording && (this.playing || this.pending)) this.stop();
      this.punch = false;
    }
    const position = this.playing ? this.position() : 0;
    this.store.project.mode = mode;
    if (this.playing) this.seek(position, { setStart: false });
    this.emit('mode');
    this.emit('change');
  }

  toggleMode() { this.setMode(this.mode === 'pattern' ? 'song' : 'pattern'); }

  setBpm(bpm) {
    if (!Number.isFinite(bpm)) throw new RangeError('Tempo must be a finite number');
    this.store.project.bpm = Math.min(522, Math.max(10, Math.round(bpm * 1000) / 1000));
    this.store.dirty = true;
    refreshPlaylist(this);
    this.emit('bpm');
  }

  setMetronome(on) { this.metronome = on; this.emit('change'); }
  setPlayHeld(on) {
    this.playHeld = !!on;
    globalThis.localStorage?.setItem('openstudio.playHeld', on ? '1' : '0');
    this.emit('change');
  }
  setLoop(on) { this.loopEnabled = on; this.emit('change'); }

  get hasRange() {
    const range = this.store.project.loop;
    return !!range && range.end - range.start > 0.001;
  }

  /** The range is latched per performance. Moving its handles prepares
   * the next take without changing audio already in the worklet. */
  setPunch(on) {
    if (on && !this.hasRange || this.playing && this.recording) return false;
    if (on) {
      this.setMode('song');
      this.loopEnabled = false;
    }
    this.punch = on;
    this.emit('change');
    return true;
  }

  get punchRange() {
    return this.punch && this.recording && this.mode === 'song' ? this.punchPass ?? this.store.project.loop : null;
  }

  get punching() {
    const r = this.punchRange;
    if (!r || !this.playing || this.countdown) return false;
    const pos = this.position();
    return pos >= r.start && pos < r.end;
  }

  setCountIn(bars) {
    if (![0, 1, 2, 4].includes(bars)) throw new RangeError('Choose 0, 1, 2 or 4 bars for the count-in');
    this.countIn = bars;
    if (bars) {
      this.lastCountIn = bars;
      this.waitForInput = false;
      if (this.pending === 'waiting') this.pending = null;
    }
    globalThis.localStorage?.setItem('openstudio.countIn', String(bars));
    this.emit('change');
  }
  toggleCountIn() { this.setCountIn(this.countIn && !this.waitForInput ? 0 : this.lastCountIn); }
  setWaitForInput(on) {
    this.waitForInput = on;
    if (!on && this.pending === 'waiting') this.pending = null;
    this.emit('change');
  }
  setRecording(on) {
    // Arming without any selected inputs must never request microphone access.
    if (on && !this.recordNotes && !this.recordAudio) this.setRecordNotes(true);
    if (!on && this.recording && (this.pending || this.countdown)) this._halt();
    if (!on) this.closeRecordNotes();
    else if (!this.recording && this.playing) this.noteRecorder.anchor = this.position();
    const restart = this.playing && on && !this.recording && this.punch;
    this.recording = on;
    if (!on) this.punchPass = this.punchEnd = null;
    if (restart) return this.seek(this.position(), { setStart: false });
    this.emit('change');
  }
  setRecordNotes(on) {
    if (!on) this.closeRecordNotes();
    else if (!this.recordNotes && this.playing) this.noteRecorder.anchor = this.position();
    this.recordNotes = on;
    globalThis.localStorage?.setItem('openstudio.recordNotes', on ? '1' : '0');
    if (!on && !this.recordAudio && this.recording) return this.setRecording(false);
    this.emit('change');
  }
  setRecordTiming(mode) {
    if (!RECORD_TIMING.some(([id]) => id === mode)) throw new RangeError('Invalid input timing');
    this.recordTiming = mode;
    globalThis.localStorage?.setItem('openstudio.recordTiming', mode);
    this.emit('change');
  }
  setRecordAudio(on) {
    this.recordAudio = on;
    if (!on && this.pending === 'opening') this.pending = null;
    globalThis.localStorage?.setItem('openstudio.recordAudio', on ? '1' : '0');
    if (!on && !this.recordNotes && this.recording) return this.setRecording(false);
    this.emit('change');
  }

  // -------------------------------------------------------------- control
  play() {
    if (this.playing || this.pending) return;
    this.engine.ensure();
    if (this.recording && this.recordAudio && this.audioReady?.() === false) this.pending = 'opening';
    else if (this.waitForInput) this.pending = 'waiting';
    else return this._start(false);
    this.emit('change');
  }

  // The device can finish opening long after a stop, project change or
  // disarm. Only honor the Play request if it is still outstanding.
  audioPrepared() {
    if (this.pending !== 'opening' || !this.audioReady?.()) return;
    this.pending = null;
    this.play();
  }

  _start(triggered) {
    this.pending = null;
    this.playing = true;
    this._arm(this.resumeStep);
    this.nextTime = this.ctx.currentTime + (triggered ? 0 : 0.05);
    if (!triggered && this.recording && this.countIn) {
      const beats = this.store.barSteps / this.store.beatSteps;
      const duration = this.tempo.stepDur(this.nextStep) * this.store.beatSteps;
      const total = beats * this.countIn;
      const end = this.nextTime + duration * total;
      this.count = { start: this.nextTime, duration, beats, total, end, next: 0 };
      this.nextTime = end;
    }
    const firstTime = this.nextTime;
    this._tick();
    if (!this.playing) return;
    this.timer = setInterval(() => this._tick(), TICK_MS);
    this.emit('change');
    return firstTime;
  }

  get countdown() {
    const c = this.count;
    return c ? Math.max(0, Math.min(c.total, Math.ceil((c.end - this.ctx.currentTime) / c.duration))) : 0;
  }

  /**
   * Point the scheduler at `step` (fractional allowed): the step that is already part-way through starts
   * immediately with its notes behind the resume point skipped, so playback continues from exactly `step`
   * instead of re-playing it from the start (which made the playhead jump back on every Play / Seek).
   */
  _arm(step) {
    this.noteRecorder.reset();
    this.punchEnd = null;
    const punch = this.punchRange;
    if (punch) {
      this.punchPass = { ...punch };
      if (step >= punch.end - 1e-6) this.resumeStep = step = punch.start;
    }
    this.noteRecorder.anchor = Math.max(step, punch?.start ?? 0);
    this.playlist = this.mode === 'song' ? playlistSources(this.store) : null;
    if (this.playlist?.audio.size) {
      const loop = this._activeLoop();
      const end = loop?.end ?? this._wrapEnd();
      preparePlaylist(this, end && step >= end - 1e-6 ? loop?.start ?? 0 : step, LOOKAHEAD);
    }
    this._point(step);
    this.elapsed = 0;
    this.queue = [];
  }

  /** Continue scheduling at `step` (fractional allowed) — a jump, but the playhead history is kept. */
  _point(step) {
    this.nextStep = Math.floor(step + 1e-6);
    this.from = step - this.nextStep > 1e-6 ? step : null;
    this.jumped = true;
  }

  pause() {
    if (!this.playing && !this.pending) return;
    this.closeRecordNotes();
    this.resumeStep = this.position();
    this._halt();
    this.emit('change');
  }

  togglePlay() { this.playing || this.pending ? this.pause() : this.play(); }

  /** Preflight states distinguish opening the audio device and waiting for a first note. */
  get state() {
    if (this.pending) return this.pending;
    if (this.playing) return 'playing';
    return Math.abs(this.resumeStep - this.startStep) > 1e-6 ? 'paused' : 'stopped';
  }

  /** Jump back to the very beginning and clear the start marker. Keeps playing if it was playing. */
  restart() { this.seek(0); }

  /**
   * How far the song runs, in steps: the last bar that has clips in song mode (the loop end while a loop is
   * on), the whole pattern in pattern mode — and in song mode with an empty playlist, where the edited
   * pattern is what plays. 0 when there is nothing to play.
   */
  get lengthSteps() {
    if (this.effectiveMode === 'pattern') return this.store.patternSteps(this.store.currentPattern);
    return this._songEnd;
  }

  /** Song length in steps: the loop end while the loop is on, else the last bar that has clips. 0 when empty. */
  get _songEnd() {
    return this._activeLoop()?.end ?? this._playlistEnd();
  }

  // A normal take is open-ended. Only explicit loop recording should
  // send a performer back to the beginning of an existing arrangement.
  _wrapEnd() {
    return this.recording && (this.recordNotes || this.recordAudio) && !this.loopEnabled ? 0 : this._playlistEnd();
  }

  /** The last bar that has clips, in steps (0 when the playlist is empty). */
  _playlistEnd() {
    const bar = this.store.barSteps;
    return Math.ceil(this.store.playlistEndStep() / bar) * bar;
  }

  /** The loop region playback wraps in, or null: song mode, loop on, and a region that has a length. */
  _activeLoop() {
    const loop = this.punchRange ?? this.store.project.loop;
    return this.mode === 'song' && this.loopEnabled && loop && loop.end - loop.start > 1e-3 ? loop : null;
  }

  stop() {
    this.closeRecordNotes();
    this._halt();
    this.resumeStep = this.startStep;
    this.emit('change');
  }

  _halt() {
    this.pending = this.count = this.punchPass = this.punchEnd = null;
    clearInterval(this.timer);
    this.timer = null;
    this.playing = false;
    this.playlist = null;
    this.engine.killAll();
    this.emit('halt');
  }

  seek(step, { setStart = true } = {}) {
    step = checkStep(Math.max(0, step));
    this.closeRecordNotes();
    this.resumeStep = step;
    if (setStart) this.startStep = step;
    if (this.playing) {
      this.engine.killAll();
      this.count = null;
      this._arm(step);
      this.nextTime = this.ctx.currentTime + 0.03;
      // Discard pending loop jumps. The scheduler reports the actual destination once.
      this.emit('seek', { time: this.ctx.currentTime });
    }
    this.emit('change');
  }

  // -------------------------------------------------------------- position
  /** Current play position in steps (fractional), based on the audio clock. */
  // The elapsed clock counts steps continuously across loop boundaries, so holding
  // a key across one or more passes records its actual duration.
  position(elapsed = false, now) {
    if (!this.playing) return elapsed ? 0 : this.resumeStep;
    now ??= this.ctx.currentTime;
    if (this.punchEnd != null) now = Math.min(now, this.punchEnd);
    const q = this.queue;
    // steps are scheduled a little ahead of the audio clock: until the first one starts sounding,
    // hold at the resume point (this is what made the playhead jump back on every Play / Seek)
    if (q.length === 0 || q[0].time > now) return elapsed ? 0 : this.resumeStep;
    let i = q.length - 1;
    while (i > 0 && q[i].time > now) i--;
    const e = q[i];
    return Math.max(0, (elapsed ? e.elapsed : e.step) + (now - e.time) / e.dur);
  }

  /** Position within the current pattern (pattern mode wraps). */
  patternPosition() {
    const pos = this.position();
    if (this.effectiveMode !== 'pattern') return pos;
    const len = this.store.patternSteps(this.store.currentPattern);
    return len > 0 ? pos % len : pos;
  }

  /**
   * Translate the song clock into the selected pattern. Recording, pasting
   * and both pattern editors must agree about which overlapping clip wins.
   * When none is playing, anchor a dim guide to the first audible instance.
   */
  patternPlayhead(len = this.store.patternSteps(this.store.currentPattern)) {
    const { pat, pos, ghost } = patternLocation(this, len);
    return { pat, len, pos, ghost };
  }

  /** Seek from an editor in pattern-local steps, preserving the chosen song instance during a scrub. */
  seekPattern(step, anchor = this.position()) {
    const pat = this.store.currentPattern;
    const position = this.effectiveMode === 'pattern' ? step
      : patternSongStep(this.store.project, pat.id, this.store.patternSteps(pat), step, anchor);
    if (position == null) return false;
    this.seek(position);
    return true;
  }

  // ------------------------------------------------------------ scheduling
  _tick() {
    if (this.punchEnd != null) {
      if (this.ctx.currentTime >= this.punchEnd) this.stop();
      return;
    }
    const horizon = this.ctx.currentTime + LOOKAHEAD;
    const c = this.count;
    if (c) {
      while (c.next < c.total && c.start + c.duration * c.next < horizon) {
        const when = c.start + c.duration * c.next;
        if (when >= this.ctx.currentTime - TICK_MS / 1000) this.engine.click(when, c.next % c.beats === 0);
        c.next++;
      }
      if (this.ctx.currentTime >= c.end) this.count = null;
      if (this.nextTime >= horizon) return;
    }
    this._lengths = new Map(); // valid for this tick only: the user may edit patterns between ticks
    this._repeat = null;
    let songEnd = null; // the playlist end, looked up once per tick
    while (this.nextTime < horizon) {
      // where playback leaves this step early: a loop end that is not on a step
      let to = null, wrapped = false;
      // the song position wraps like a song even when nothing is placed (the fallback keeps playing the
      // edited pattern through the loop region / pattern length, so loop recording still splits passes)
      const loop = this._activeLoop();
      const out = loop ? null : this.punchRange?.end;
      if (this.mode === 'song') {
        const pos = this.from ?? this.nextStep;
        // Loop can be disabled while the final fractional step is
        // already queued. Its end is still the correct punch-out.
        if (out != null && pos >= out - 1e-6) {
          this.punchEnd = this.nextTime;
          if (this.ctx.currentTime >= this.punchEnd) this.stop();
          break;
        }
        let wrap = null;
        if (loop) {
          if (pos >= loop.end - 1e-6) wrap = loop.start;
        } else {
          // like FL Studio, the song wraps to the start once it runs past the last bar that has clips.
          // Never the fallback's pattern length: a seek at or past a short pattern would snap the song
          // back to 0 the moment Play starts.
          songEnd ??= this._wrapEnd();
          if (songEnd > 0 && pos >= songEnd - 1e-6) wrap = 0;
        }
        if (wrap != null) {
          // audio clips were started for their whole length: the pass that is ending must not keep playing
          // under the next one (each loop pass stacked another copy of a clip that spans the loop end)
          wrapped = !this.jumped;
          this.engine.cutAudio?.(this.nextTime);
          this.engine.cutHeld?.(this.nextTime);
          this._point(wrap);
        }
        // where the song continues somewhere else (loop recording splits takes there); a resume part-way
        // into a step reports, and keeps, its exact position
        if (this.jumped) this.emit('jump', { time: this.nextTime, step: this.from ?? this.nextStep });
        if (loop && loop.end < this.nextStep + 1) to = loop.end;
        if (out != null && out <= this.nextStep + 1) to = out;
      }
      const dur = this.tempo.stepDur(this.nextStep);
      this._scheduleStep(this.nextStep, this.nextTime, dur, to);
      // resuming part-way into a step: the queue reports the exact position and only the rest of the step remains
      const start = this.from ?? this.nextStep;
      const scheduled = { time: this.nextTime, step: start, to: to ?? this.nextStep + 1, jump: this.jumped,
        wrapped, loopStart: loop?.start, elapsed: this.elapsed, dur };
      this.queue.push(scheduled);
      if (this.recording && this.recordAudio) this.emit('recordSpan', scheduled);
      const span = (to ?? this.nextStep + 1) - start;
      this.elapsed += span;
      this.nextTime += span * dur;
      this.jumped = false;
      this.from = null;
      this.nextStep++;
      if (out != null && to === out) {
        this.punchEnd = this.nextTime;
        if (this.ctx.currentTime >= this.punchEnd) this.stop();
        break;
      }
    }
    const cutoff = this.ctx.currentTime - 1;
    while (this.queue.length > 2 && this.queue[1].time < cutoff) this.queue.shift();
  }

  /** Replace just the changed pattern clips in a span that the clock
   * already scheduled. Keep the original beat, offset and swing timing. */
  refillNotes(q, ids, channels, now, lengths) {
    scheduleStep(this.store, this.engine, Math.floor(q.step + 1e-6), q.time, q.dur, {
      refill: ids, channels, now, from: q.step, to: q.to, lengths, tempo: this.tempo, monitor: this.noteRecorder.monitor, elapsed: q.elapsed,
    });
  }

  _scheduleStep(step, time, dur, to = null) {
    // A short loop can wrap several times in one lookahead. Inspect the
    // notes once for each distinct entry point in this scheduling tick.
    let carry;
    const pos = this.from ?? step;
    if (this.jumped && pos > 0) {
      if (this._repeat?.pos !== pos) {
        const fallback = !this.store.project.playlist.clips.length;
        const events = notesAtSeek(this.store, pos, dur, this.tempo, { fallback, playHeld: this.playHeld });
        this._repeat = { pos, events };
      }
      carry = this._repeat.events;
    }
    scheduleStep(this.store, this.engine, step, time, dur, {
      carry, metronome: this.metronome, monitor: this.noteRecorder.monitor, elapsed: this.elapsed,
      first: this.jumped, playHeld: this.playHeld, tempo: this.tempo, lengths: this._lengths, joins: this.playlist?.joins, from: this.from, to,
    });
  }

  // -------------------------------------------------------------- recording
  recordNoteOn(ch, pitch, vel, key = `${ch.id}:${pitch}`) {
    let time;
    if (this.pending === 'waiting') {
      if (this.recording && this.recordAudio && this.audioReady?.() === false) return;
      // Preparing voices and drawing the armed state may take several
      // audio blocks. Timestamp the triggering key on the downbeat itself.
      time = this._start(true);
    }
    if (!this.recording || !this.recordNotes || !this.playing || this.countdown) return;
    this.noteRecorder.press(ch, pitch, vel, key, time);
  }

  recordNoteOff(ch, pitch, key = `${ch.id}:${pitch}`) {
    this.noteRecorder.release(key);
  }

  closeRecordNotes() { this.noteRecorder.end(); }

  // ---------------------------------------------------------------- format
  /** Seconds from the song start to `step` (follows tempo automation). */
  secondsAt(step) { return this.effectiveMode === 'song' ? this.tempo.timeAt(step) : step * this.stepDur; }

  formatTime(step) {
    const sec = this.secondsAt(step);
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const cs = Math.floor((sec * 100) % 100);
    return { m, s, cs };
  }

  formatBst(step) {
    const barLen = this.store.barSteps;
    const beatLen = this.store.beatSteps;
    const bar = Math.floor(step / barLen) + 1;
    const beat = Math.floor((step % barLen) / beatLen) + 1;
    const tick = Math.floor(((step % beatLen) / beatLen) * 96);
    return { bar, beat, tick };
  }
}
