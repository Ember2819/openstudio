// Standard MIDI File (type 1) writer.
import { validTimeSig } from './state.js';
import { markers } from './playlistops.js';
import { bpmAt, tempoClips, tempoCuts } from './tempo.js';

const PPQ = 96;
const TICKS_PER_STEP = PPQ / 4;

const MAX_DELTA = 0x0fffffff;
const vlq = (n) => {
  if (!Number.isInteger(n) || n < 0 || n > MAX_DELTA) throw new RangeError('Invalid MIDI event length');
  const bytes = [n & 0x7f];
  while ((n >>>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
};
// Delta times fit in four bytes. Bridge even a multi-day silent gap with
// empty text events instead of overflowing a signed bit shift.
function delta(body, ticks) {
  if (!Number.isSafeInteger(ticks) || ticks < 0 || ticks > 2 ** 40) throw new RangeError('MIDI event time is out of range');
  while (ticks > MAX_DELTA) {
    body.push(...vlq(MAX_DELTA), 0xff, 1, 0);
    ticks -= MAX_DELTA;
  }
  body.push(...vlq(ticks));
}

const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n) => [(n >> 8) & 255, n & 255];
const text = (s) => [...new TextEncoder().encode(s)];
/** Meta text event body: length is the UTF-8 byte count, not the JS string length. */
function metaText(body, type, s) {
  const bytes = new TextEncoder().encode(s);
  body.push(0xff, type, ...vlq(bytes.length));
  for (const b of bytes) body.push(b);
}

function chunk(id, data) {
  const bytes = new Uint8Array(8 + data.length);
  bytes.set(text(id));
  bytes.set(u32(data.length), 4);
  bytes.set(data, 8);
  return bytes;
}

function conductorTrack(store, song) {
  const p = store.project;
  const [num, den] = validTimeSig(p.timeSig) ? p.timeSig : [4, 4];
  const clips = song ? tempoClips(store) : [];
  const cuts = tempoCuts(clips);
  const cues = song ? markers(store) : [];
  const end = song ? store.playlistEndStep() : store.patternSteps(store.currentPattern);
  const body = [0];
  metaText(body, 3, p.name);
  body.push(0, 0xff, 0x58, 4, num, Math.log2(den), 24, 8);
  let lastTick = 0;
  let lastTempo;
  let cue = 0;
  function writeMarkers(through) {
    while (cue < cues.length) {
      const tick = Math.round(cues[cue].step * TICKS_PER_STEP);
      if (tick > through) break;
      delta(body, tick - lastTick);
      metaText(body, 6, cues[cue++].name);
      lastTick = tick;
    }
  }
  const tempo = (step) => Math.round(60000000 / bpmAt(store, step, clips, 'song'));
  for (let i = 0; i < cuts.length; i++) {
    let step = cuts[i];
    const next = cuts[i + 1] ?? step + 1;
    if (!Number.isSafeInteger(step) || !Number.isSafeInteger(next)) throw new RangeError('MIDI tempo time is out of range');
    const final = tempo(next - 1);
    while (step < next) {
      const us = tempo(step);
      if (us !== lastTempo) {
        const tick = step * TICKS_PER_STEP;
        writeMarkers(tick);
        delta(body, tick - lastTick);
        body.push(0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255);
        lastTick = tick;
        lastTempo = us;
      }
      if (us === final) break;
      // Find the next distinct microseconds-per-quarter value on a slow ramp.
      step++;
      if (tempo(step) === us) {
        let hi = next - 1;
        while (step < hi) {
          const mid = step + Math.floor((hi - step) / 2);
          if (tempo(mid) === us) step = mid + 1; else hi = mid;
        }
      }
    }
  }
  writeMarkers(Infinity);
  delta(body, Math.max(0, Math.round(end * TICKS_PER_STEP) - lastTick));
  body.push(0xff, 0x2f, 0);
  return chunk('MTrk', body);
}

/** Notes of one channel across the song (or the current pattern), in steps. Muted and slide notes are left out. */
function* collectNotes(store, ch, song, lengths) {
  const p = store.project;
  const delay = (n) => Math.floor(n.s + 1e-6) % 2 === 1 ? (p.swing || 0) * 0.5 : 0;
  if (!song) {
    for (const n of store.currentPattern.notes[ch.id] || []) if (!n.m && !n.sl) yield { n, s: n.s + delay(n) };
    return;
  }
  for (const clip of p.playlist.clips) {
    if ((clip.type || 'pattern') !== 'pattern' || clip.mute || p.playlist.tracks[clip.track]?.mute) continue;
    const pat = store.pattern(clip.pat);
    const list = pat?.notes[ch.id];
    if (!list?.length) continue;
    if (!lengths.has(pat)) lengths.set(pat, store.patternSteps(pat));
    const len = lengths.get(pat);
    for (const n of list) {
      if (n.m || n.sl) continue;
      // Start at the first audible repetition, even after trimming many loops.
      const first = ((n.s - (clip.offset || 0)) % len + len) % len;
      for (let t = first; t < clip.len - 1e-6; t += len) yield { n, s: clip.start + t + delay(n) };
    }
  }
}

export function buildMidi(store, { song }) {
  const proj = store.project;
  const tracks = [conductorTrack(store, song)];
  const lengths = new Map();
  const anySolo = proj.channels.some((ch) => ch.solo);
  let nextChannel = 0;
  for (const ch of proj.channels) {
    if (ch.mute || (anySolo && !ch.solo)) continue;
    const isDrum = ch.type === 'sf' && ch.bank === 128;
    const byKey = new Map();
    let count = 0;
    for (const { n, s } of collectNotes(store, ch, song, lengths)) {
      // Guard against malformed clips that would expand to billions of repeats.
      if (++count > 1000000) throw new RangeError('A MIDI track exceeds one million notes. Split the arrangement before exporting.');
      const key = Math.max(0, Math.min(127, isDrum && ch.fixedKey != null ? ch.fixedKey + (n.p - 60) : n.p));
      const vel = Math.max(1, Math.min(127, Math.round(n.v * 127)));
      const on = Math.round(s * TICKS_PER_STEP);
      const off = Math.max(Math.round((s + n.l) * TICKS_PER_STEP), on + 1);
      let list = byKey.get(key);
      if (!list) byKey.set(key, (list = []));
      list.push({ on, off, key, vel });
    }
    if (!count) continue;
    // Reserve MIDI channel 10 for GM drums even when there are more than 15 melodic parts.
    let midiCh = isDrum ? 9 : nextChannel++ % 15;
    if (!isDrum && midiCh >= 9) midiCh++;
    const stream = [];
    // Most players match a note-off with the oldest still-held note of its key, so overlapping same-key notes would
    // pair the wrong offs with the wrong ons and shift the durations between them (also on reimport). Truncate each
    // note where the next same-key note starts so the stream stays unambiguous.
    for (const list of byKey.values()) {
      list.sort((a, b) => a.on - b.on || a.off - b.off);
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const next = list[i + 1];
        if (next && e.on === next.on) {
          next.vel = Math.max(e.vel, next.vel);
          continue; // identical key and tick, keep the longest and loudest
        }
        const off = next ? Math.min(e.off, next.on) : e.off;
        stream.push({ t: e.on, order: 1, key: e.key, vel: e.vel });
        stream.push({ t: off, order: 0, key: e.key, vel: 0 });
      }
    }
    stream.sort((a, b) => a.t - b.t || a.order - b.order);

    const body = [0];
    metaText(body, 3, ch.name);
    if (ch.type === 'sf' && (!isDrum || ch.program)) body.push(0, 0xc0 | midiCh, ch.program & 127);
    let last = 0;
    for (const e of stream) {
      delta(body, e.t - last);
      body.push((e.order ? 0x90 : 0x80) | midiCh, e.key, e.vel);
      last = e.t;
    }
    body.push(0, 0xff, 0x2f, 0x00);
    tracks.push(chunk('MTrk', body));
  }

  if (tracks.length > 65535) throw new RangeError('Too many tracks for a Standard MIDI File');
  const header = chunk('MThd', [...u16(1), ...u16(tracks.length), ...u16(PPQ)]);
  const file = new Uint8Array(header.length + tracks.reduce((bytes, track) => bytes + track.length, 0));
  file.set(header);
  let offset = header.length;
  for (const track of tracks) { file.set(track, offset); offset += track.length; }
  return file;
}
