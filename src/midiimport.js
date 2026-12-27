// Standard MIDI File (type 0/1) reader and importer.
import { STEPS_PER_BEAT, validTimeSig } from './state.js';
import { checkStep } from './timeline.js';
import { MAX_EDIT_NOTES } from './notetools.js';
import { addMarker } from './playlistops.js';
import { GM_FAMILIES } from './audio/sf2.js';
import { valueToNorm } from './automation.js';

const GM_NAMES_FALLBACK = (program) => `${GM_FAMILIES[program >> 3] ?? 'Instrument'} ${program + 1}`;

// A RIFF container has little-endian sizes and word-aligned chunks. A raw
// Standard MIDI File switches back to big-endian lengths inside the data chunk.
function unwrap(bytes) {
  if (tag(bytes, 0) !== 'RIFF') return bytes;
  if (tag(bytes, 8) !== 'RMID') throw new Error('Not a RIFF MIDI file');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = Math.min(bytes.length, 8 + view.getUint32(4, true));
  for (let i = 12; i + 8 <= end;) {
    const length = view.getUint32(i + 4, true);
    if (tag(bytes, i) === 'data') return bytes.subarray(i + 8, Math.min(i + 8 + length, end));
    i += 8 + length + (length & 1);
  }
  throw new Error('RIFF MIDI file has no data chunk');
}

const tag = (b, i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);

/** Parse a type 0 or type 1 Standard MIDI File, keeping original ticks until placement. */
export function parseMidi(input) {
  const b = unwrap(input instanceof Uint8Array ? input : new Uint8Array(input));
  if (tag(b, 0) !== 'MThd') throw new Error('Not a MIDI file');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 14) throw new Error('Truncated MIDI header');
  const header = view.getUint32(4);
  if (header < 6 || 8 + header > b.length) throw new Error('Invalid MIDI header length');
  const format = view.getUint16(8);
  if (format > 1) throw new Error('Unsupported MIDI format ' + format + '. Choose a type 0 or type 1 file.');
  const ntracks = view.getUint16(10);
  const division = view.getUint16(12) || 96;
  if (division & 0x8000) throw new Error('SMPTE-timed MIDI files are not supported');

  const tempos = [];
  const markers = [];
  let timeSig = null;
  const tracks = [];
  const decoder = new TextDecoder();
  let pos = 8 + header;
  while (tracks.length < ntracks && pos + 8 <= b.length) {
    const id = tag(b, pos);
    const len = view.getUint32(pos + 4);
    pos += 8;
    const end = Math.min(b.length, pos + len);
    if (id !== 'MTrk') { pos = end; continue; }
    // A partial last event is recoverable. Never finish it with bytes belonging
    // to the next track, even for a length field or running-status event.
    const vlq = () => {
      let value = 0;
      for (let i = 0; i < 4 && pos < end; i++) {
        const c = b[pos++];
        value = (value << 7) | (c & 0x7f);
        if (!(c & 0x80)) return value;
      }
      return null;
    };
    const track = { name: '', notes: [], programs: new Map() };
    const channels = new Map();
    let tick = 0;
    let running = 0;
    const release = (n) => { n.dur = Math.max(1, tick - n.tick); };
    function pedalUp(state) {
      for (const n of state.sustained) release(n);
      state.sustained.length = 0;
    }
    function lift(state, n) {
      if (state.pedal) state.sustained.push(n);
      else release(n);
    }
    while (pos < end) {
      const delta = vlq();
      if (delta == null) break;
      tick += delta;
      if (pos >= end) break;
      let status = b[pos];
      if (status & 0x80) pos++;
      else if (running) status = running;
      else break;
      running = status < 0xf0 ? status : 0;
      if (status === 0xff) {
        if (pos >= end) break;
        const type = b[pos++];
        const size = vlq();
        if (size == null || pos + size > end) break;
        if ((type === 0x03 && !track.name) || type === 0x06) {
          const name = decoder.decode(b.subarray(pos, pos + size)).replace(/\0/g, '').trim();
          if (type === 0x03) track.name = name;
          else if (name) markers.push({ name, tick });
        } else if (type === 0x51 && size >= 3) {
          const us = (b[pos] << 16) | (b[pos + 1] << 8) | b[pos + 2];
          if (us) tempos.push({ tick, us });
        } else if (type === 0x58 && !timeSig && size >= 2) timeSig = [b[pos], 2 ** b[pos + 1]];
        pos += size;
        if (type === 0x2f) break;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        const size = vlq();
        if (size == null || pos + size > end) break;
        pos += size;
        continue;
      }
      if (status >= 0xf0) break;
      const cmd = status & 0xf0;
      const ch = status & 0x0f;
      const single = cmd === 0xc0 || cmd === 0xd0;
      if (pos + (single ? 1 : 2) > end) break;
      const d1 = b[pos++];
      const d2 = single ? 0 : b[pos++];
      if ((d1 | d2) & 0x80) break;
      if (!channels.has(ch)) channels.set(ch, { open: new Map(), sustained: [], pedal: false });
      const state = channels.get(ch);
      if (cmd === 0x90 && d2 > 0) {
        const n = { tick, dur: 0, key: d1, vel: d2, ch, program: state.program };
        if (state.program == null) state.started = true;
        track.notes.push(n);
        // FIFO for repeated keys. Releasing a long series must stay linear.
        if (!state.open.has(d1)) state.open.set(d1, { notes: [], first: 0 });
        state.open.get(d1).notes.push(n);
      } else if (cmd === 0x80 || cmd === 0x90) {
        const held = state.open.get(d1);
        if (!held) continue;
        lift(state, held.notes[held.first++]);
        if (held.first === held.notes.length) state.open.delete(d1);
      } else if (cmd === 0xc0) {
        state.program = d1;
        if (!track.programs.has(ch)) track.programs.set(ch, state.started ? 0 : d1);
      } else if (cmd === 0xb0) {
        if (d1 === 64 || d1 === 121) {
          state.pedal = d1 === 64 && d2 >= 64;
          if (!state.pedal) pedalUp(state);
        } else if (d1 === 120 || d1 >= 123) {
          if (d1 === 120) pedalUp(state);
          for (const { notes, first } of state.open.values()) {
            for (let i = first; i < notes.length; i++) {
              if (d1 === 120) release(notes[i]); else lift(state, notes[i]);
            }
          }
          state.open.clear();
        }
      }
    }
    for (const n of track.notes) if (!n.dur) release(n);
    track.end = tick;
    tracks.push(track);
    pos = end;
  }
  tempos.sort((a, b) => a.tick - b.tick);
  markers.sort((a, b) => a.tick - b.tick);
  // MIDI starts at 120 BPM if the first tempo event occurs later. Last event at tick zero wins.
  const tempo = tempos.findLast((t) => t.tick === 0)?.us ?? (tempos.length ? 500000 : null);
  return { format, division, tempo, tempos, timeSig, tracks, markers };
}

function midiTiming(midi) {
  const division = midi.division > 0 ? midi.division : 96;
  return (tick) => (tick / division) * STEPS_PER_BEAT;
}

function midiNote(n, toStep, start = 0) {
  return { p: n.key, s: start + toStep(n.tick), l: toStep(Math.max(1, n.dur)), v: n.vel / 127 };
}

/** Merge the relevant parts of a dropped MIDI file into one instrument.
 * Prefer channel 10 on a kit and the pitched parts elsewhere. Single-kind
 * files always work, including percussion loops dropped onto samplers. */
export function pianoMidiNotes(midi, { start = 0, barSteps = 16, existing = 0, kit = false } = {}) {
  const toStep = midiTiming(midi);
  const matches = (n) => (n.ch === 9) === kit;
  const mixed = midi.tracks.some((t) => t.notes.some(matches));
  const notes = [];
  let end = 0;
  for (const track of midi.tracks) {
    let used = false;
    for (const n of track.notes) {
      if (mixed && !matches(n)) continue;
      if (existing + notes.length >= MAX_EDIT_NOTES) throw new RangeError('This drop would create over a million notes. Split the MIDI file first.');
      const note = midiNote(n, toStep, start);
      end = Math.max(end, note.s + note.l);
      notes.push(note);
      used = true;
    }
    if (used && track.end) end = Math.max(end, start + toStep(track.end));
  }
  if (!notes.length) throw new Error('The MIDI file contains no notes.');
  const bars = Math.max(1, Math.ceil(end / barSteps - 1e-6));
  checkStep(Math.max(end, bars * barSteps));
  return { notes, bars };
}

/**
 * Import a parsed MIDI file into the project: one channel per (track, MIDI channel, program) and a pattern holding all
 * of them (like FL Studio's MIDI import). Drums (MIDI channel 10) become a full drum-kit channel.
 * Returns the new pattern. Call store.checkpoint() first if it should be undoable.
 */
export function importMidi(store, midi, { name = 'MIDI import', setTempo = true, maxChannels = 256, start = 0, track = 0 } = {}) {
  const proj = store.project;
  const toStep = midiTiming(midi);
  const groups = new Map();
  const firstPrograms = new Map();
  for (const tr of midi.tracks) {
    for (const [ch, program] of tr.programs) if (!firstPrograms.has(ch)) firstPrograms.set(ch, program);
  }
  let end = 0;
  midi.tracks.forEach((tr, ti) => {
    if (tr.end) end = Math.max(end, toStep(tr.end));
    for (const n of tr.notes) {
      const program = n.program ?? tr.programs.get(n.ch) ?? firstPrograms.get(n.ch) ?? 0;
      const k = [ti, n.ch, program].join(':');
      if (!groups.has(k)) groups.set(k, { tr, ch: n.ch, program, notes: [] });
      groups.get(k).notes.push(n);
    }
  });
  if (!groups.size) throw new Error('The MIDI file contains no notes');
  if (groups.size > maxChannels) throw new Error('The MIDI file needs ' + groups.size + ' channels. Split it into groups of up to ' + maxChannels + ' first.');

  const pat = store._addPattern(name);
  for (const { tr, ch, program, notes } of groups.values()) {
    const drums = ch === 9;
    const label = tr.name || (drums ? 'Drums' : GM_NAMES_FALLBACK(program));
    const spec = drums
      ? { name: label, type: 'sf', bank: 128, program, rootPitch: 36 }
      : { name: label, type: 'sf', bank: 0, program };
    const mixer = store.freeMixerTrack();
    if (mixer != null) {
      spec.mixer = mixer;
      if (/^Insert \d+$/.test(proj.mixer[mixer].name)) proj.mixer[mixer].name = label;
    }
    const chan = store._addChannel(spec);
    pat.notes[chan.id] = notes.map((n) => {
      const note = midiNote(n, toStep);
      end = Math.max(end, note.s + note.l);
      return note;
    });
  }
  if (setTempo && midi.tempo) proj.bpm = Math.min(522, Math.max(10, Math.round((60000000 / midi.tempo) * 1000) / 1000));
  if (setTempo && validTimeSig(midi.timeSig)) proj.timeSig = [...midi.timeSig];
  // Mid-file tempo changes become a tempo automation clip over the song. Only within the automatable tempo range
  // (40..240 BPM, src/automation.js): anything else stays at the single project tempo above, like before.
  if (setTempo && midi.tempos?.length) {
    const target = { kind: 'tempo' };
    const changes = [{ s: 0, bpm: proj.bpm }];
    for (const t of midi.tempos) {
      const bpm = Math.round((60000000 / t.us) * 1000) / 1000;
      if (!(bpm >= 40 && bpm <= 240)) { changes.length = 0; break; }
      const s = Math.round(toStep(t.tick) * 1000) / 1000;
      const last = changes[changes.length - 1];
      if (last && s === last.s) last.bpm = bpm; // several events at one tick: the last one wins
      else if (!last || bpm !== last.bpm) changes.push({ s, bpm });
    }
    if (changes.length) proj.bpm = changes[0].bpm;
    if (changes.length > 1) {
      const len = Math.max(1, Math.ceil(changes[changes.length - 1].s));
      const auto = store.addAutomation({ name: 'Tempo', target, value: valueToNorm(store, target, changes[0].bpm), len });
      auto.points = changes.map((c) => ({ x: c.s, y: valueToNorm(store, target, c.bpm), curve: 'hold' }));
      const lane = track + 1 < proj.playlist.tracks.length ? track + 1 : Math.max(0, track - 1);
      store.addClip({ type: 'auto', autoId: auto.id, track: lane, start, len });
    }
  }
  if (midi.markers?.length) {
    const seen = new Set(proj.markers.map((m) => m.step + ':' + m.name));
    for (const m of midi.markers) {
      const step = Math.round((start + toStep(m.tick)) * 1000) / 1000;
      const key = step + ':' + m.name;
      if (!seen.has(key)) addMarker(store, step, m.name);
      seen.add(key);
    }
  }
  pat.bars = Math.max(1, Math.ceil(end / store.barSteps - 1e-6));
  proj.selected.pattern = pat.id;
  proj.selected.channel = proj.channels[proj.channels.length - 1]?.id ?? proj.selected.channel;
  return pat;
}

/** Import and place one file as a single undo step, including tempo changes and mixer assignments. */
export function importMidiClip(store, midi, { name, start = 0, track, maxChannels } = {}) {
  const p = store.project;
  const setTempo = !p.playlist.clips.length && !p.patterns.some((pat) => Object.values(pat.notes).some((notes) => notes.length));
  return store.transaction(() => {
    const pat = importMidi(store, midi, { name, setTempo, start, track, maxChannels });
    const len = store.patternSteps(pat);
    const lane = track ?? store.freePlaylistTracks(start, len)[0];
    if (lane == null) throw new Error('No free playlist track. Choose another time or specify a track.');
    store.addClip({ type: 'pattern', pat: pat.id, track: lane, start, len });
    return pat;
  });
}
