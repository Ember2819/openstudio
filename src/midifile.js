// Standard MIDI File (type 1) writer.
import { validTimeSig } from './state.js';
import { bpmAt, tempoClips } from './tempo.js';

const PPQ = 96;
const TICKS_PER_STEP = PPQ / 4;

const vlq = (n) => {
  const bytes = [n & 0x7f];
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
};
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n) => [(n >> 8) & 255, n & 255];
const text = (s) => [...new TextEncoder().encode(s)];
/** Meta text event body: length is the UTF-8 byte count, not the JS string length. */
const metaText = (type, s) => { const b = text(s); return [0xff, type, ...vlq(b.length), ...b]; };

function chunk(id, data) {
  return [...text(id), ...u32(data.length), ...data];
}

/** Notes of one channel across the song (or the current pattern), in steps. Muted and slide notes are left out. */
function collectNotes(store, ch, song) {
  const out = [];
  const proj = store.project;
  if (!song) {
    for (const n of store.currentPattern.notes[ch.id] || []) if (!n.m && !n.sl) out.push({ s: n.s, l: n.l, p: n.p, v: n.v });
    return out;
  }
  for (const clip of proj.playlist.clips) {
    if ((clip.type || 'pattern') !== 'pattern' || clip.mute || proj.playlist.tracks[clip.track]?.mute) continue;
    const pat = store.pattern(clip.pat);
    const list = pat?.notes[ch.id];
    if (!list) continue;
    const len = store.patternSteps(pat);
    const loops = Math.ceil((clip.len + clip.offset) / len) + 1;
    for (let k = 0; k < loops; k++) {
      for (const n of list) {
        if (n.m || n.sl) continue; // muted notes don't sound; slide notes only bend others
        const t = n.s - clip.offset + k * len;
        if (t < 0 || t >= clip.len) continue;
        out.push({ s: clip.start + t, l: Math.min(n.l, clip.len - t), p: n.p, v: n.v });
      }
    }
  }
  return out;
}

export function buildMidi(store, { song }) {
  const proj = store.project;
  const tracks = [];

  const tempoEvent = (bpm) => { const us = Math.round(60000000 / bpm); return [0xff, 0x51, 0x03, (us >> 16) & 255, (us >> 8) & 255, us & 255]; };
  const [num, den] = validTimeSig(proj.timeSig) ? proj.timeSig : [4, 4];
  // Song scope is independent of the editor's current pattern/song switch.
  const clips = song ? tempoClips(store) : [];
  const initialBpm = bpmAt(store, 0, clips, 'song');
  const conductor = [
    0, ...metaText(0x03, proj.name),
    0, ...tempoEvent(initialBpm),
    0, 0xff, 0x58, 0x04, num, Math.log2(den), 24, 8,
  ];
  // tempo automation becomes tempo changes (one per step where the tempo moves)
  if (clips.length) {
    let last = initialBpm;
    let lastTick = 0;
    const end = store.playlistEndStep();
    for (let step = 1; step < end; step++) {
      const bpm = Math.round(bpmAt(store, step, clips, 'song') * 1000) / 1000;
      if (Math.abs(bpm - last) < 0.001) continue;
      const tick = step * TICKS_PER_STEP;
      conductor.push(...vlq(tick - lastTick), ...tempoEvent(bpm));
      last = bpm;
      lastTick = tick;
    }
  }
  conductor.push(0, 0xff, 0x2f, 0x00);
  tracks.push(chunk('MTrk', conductor));

  let nextChannel = 0;
  for (const ch of proj.channels) {
    const notes = collectNotes(store, ch, song);
    if (!notes.length) continue;
    const isDrum = ch.type === 'sf' && ch.bank === 128;
    let midiCh;
    if (isDrum) midiCh = 9;
    else {
      // 16 channels minus the GM drum channel; wrap around rather than ever landing on 9
      midiCh = nextChannel % 15;
      if (midiCh >= 9) midiCh++;
      nextChannel++;
    }

    const events = [];
    const byKey = new Map(); // exported key -> events of that key, for the same-key fix below
    for (const n of notes) {
      const key = Math.max(0, Math.min(127, isDrum && ch.fixedKey != null ? ch.fixedKey + (n.p - 60) : n.p));
      const vel = Math.max(1, Math.min(127, Math.round(n.v * 127)));
      const on = Math.round(n.s * TICKS_PER_STEP);
      const off = Math.max(Math.round((n.s + n.l) * TICKS_PER_STEP), on + 1);
      const e = { on, off, key, vel };
      events.push(e);
      let list = byKey.get(key);
      if (!list) byKey.set(key, (list = []));
      list.push(e);
    }
    // Most players match a note-off with the oldest still-held note of its key, so overlapping same-key notes would
    // pair the wrong offs with the wrong ons and shift the durations between them (also on reimport). Truncate each
    // note where the next same-key note starts so the stream stays unambiguous.
    for (const list of byKey.values()) {
      list.sort((a, b) => a.on - b.on || a.off - b.off);
      for (let i = 1; i < list.length; i++) {
        if (list[i - 1].off > list[i].on) list[i - 1].off = Math.max(list[i].on, list[i - 1].on + 1);
      }
    }
    const stream = [];
    for (const e of events) {
      stream.push({ t: e.on, order: 1, data: [0x90 | midiCh, e.key, e.vel] });
      stream.push({ t: e.off, order: 0, data: [0x80 | midiCh, e.key, 0] });
    }
    stream.sort((a, b) => a.t - b.t || a.order - b.order);

    const body = [0, ...metaText(0x03, ch.name)];
    if (ch.type === 'sf' && !isDrum) body.push(0, 0xc0 | midiCh, ch.program & 127);
    let last = 0;
    for (const e of stream) { body.push(...vlq(e.t - last), ...e.data); last = e.t; }
    body.push(0, 0xff, 0x2f, 0x00);
    tracks.push(chunk('MTrk', body));
  }

  const header = chunk('MThd', [...u16(1), ...u16(tracks.length), ...u16(PPQ)]);
  const file = new Uint8Array(header.length + tracks.reduce((bytes, track) => bytes + track.length, 0));
  file.set(header);
  let offset = header.length;
  for (const track of tracks) { file.set(track, offset); offset += track.length; }
  return file;
}
