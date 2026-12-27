// Rolling history of played notes only. Live input supplies the final snapped
// pitch and pedal-up time. Never keep device IDs, key codes or project objects.
import { recordTiming } from './audio/record-notes.js';

const WINDOW = 30 * 60000;
const LIMIT = 50000;
const PREF = 'openstudio.scoreLog';

export class ScoreLog {
  constructor(store, clock = () => performance.now()) {
    this.clock = clock;
    this.enabled = globalThis.localStorage?.getItem(PREF) !== '0';
    this.clear();
    let session = store.session;
    const prune = () => {
      if (session !== store.session) {
        session = store.session;
        this.clear();
      } else if (this.events.length) {
        // Undo may free a channel ID for an entirely different instrument.
        const valid = new Set(store.project.channels.map((ch) => ch.id));
        this.events = this.events.slice(this.head).filter((e) => valid.has(e.channel));
        this.head = 0;
      }
    };
    store.on('project', prune);
    store.on('channels', prune);
  }

  clear() {
    this.events = [];
    this.head = 0;
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) this.clear();
    globalThis.localStorage?.setItem(PREF, enabled ? '1' : '0');
  }

  trim(time) {
    const list = this.events;
    while (this.head < list.length && (list.length - this.head > LIMIT || list[this.head].start < time - WINDOW)) {
      list[this.head++] = null;
    }
    if (this.head > 2048) {
      this.events = list.slice(this.head);
      this.head = 0;
    }
  }

  press(channel, p, v) {
    if (!this.enabled) return;
    const entry = { channel, p, v, start: this.clock() };
    this.events.push(entry);
    this.trim(entry.start);
    return entry;
  }

  release(entry) {
    if (entry) entry.end = this.clock();
  }

  // A dialog reviews a fixed take. Incoming MIDI, a later note-off or
  // crossing the age limit must not change the score under the cursor.
  snapshot() {
    const now = this.clock();
    this.trim(now);
    const notes = this.events.slice(this.head).map((e) => ({ ...e, end: e.end ?? now }));
    const phrases = [];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i], last = phrases.at(-1);
      if (!last || n.start - last.end >= 4000) phrases.push({ from: i, to: i + 1, end: n.end });
      else { last.to = i + 1; last.end = Math.max(last.end, n.end); }
    }
    return { now, notes, phrases };
  }
}

export function recentNotes({ now, notes, phrases }, range) {
  if (range.startsWith('phrase-')) {
    const phrase = phrases[Number(range.slice(7))];
    return phrase ? notes.slice(phrase.from, phrase.to) : [];
  }
  return notes.filter((n) => n.start >= now - Number(range) * 60000);
}

/** The first onset is step zero. Keep wall-clock gaps between instruments
 * and use the chosen recording grid only when the player asks for it. */
export function scoreNotes(events, bpm, mode = 'free', grid = 0) {
  const stepsPerMs = bpm / 15000;
  return events.map(({ channel, p, v, start, end }) => {
    const timing = recordTiming((start - events[0].start) * stepsPerMs, (end - start) * stepsPerMs, mode, grid);
    return { channel, p, v, s: timing.start, l: timing.length };
  });
}

export function recoverNotes(store, notes, destination) {
  if (!notes.length) throw new RangeError('Choose a passage with notes.');
  const channels = new Set(store.project.channels.map((ch) => ch.id));
  if (!notes.every((n) => channels.has(n.channel))) throw new RangeError('One of the instruments has been removed.');
  if (!['new', 'merge', 'append'].includes(destination)) throw new RangeError('Choose a destination pattern.');
  const selected = store.selectedChannel?.id;
  const channel = notes.some((n) => n.channel === selected) ? selected : notes[0].channel;
  const selection = [];
  const pattern = store.transaction(() => {
    const pat = destination === 'new' ? store._addPattern('Recovered ' + (store.project.patterns.length + 1)) : store.currentPattern;
    const offset = destination === 'append' ? store.patternSteps(pat) : 0;
    for (const n of notes) {
      const added = store.addNote(pat, n.channel, { ...n, s: n.s + offset });
      if (n.channel === channel) selection.push(added);
    }
    store.project.selected.pattern = pat.id;
    store.project.selected.channel = channel;
    return pat;
  });
  store.emit('patterns');
  store.emit('selection');
  store.emit('notes');
  return { pattern, selection };
}
