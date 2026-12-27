// ------------------------------------------------------------------ a tiny .flp writer (test fixture only)
const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const i32 = (v) => u32(v >>> 0);
const utf16 = (s) => [...Buffer.from(`${s}\0`, 'utf16le')];
const ascii = (s) => [...Buffer.from(`${s}\0`, 'latin1')];
const varint = (n) => { const out = []; do { let c = n & 0x7f; n >>>= 7; if (n) c |= 0x80; out.push(c); } while (n); return out; };

function ev(id, value) {
  if (id < 64) return [id, value & 0xff];
  if (id < 128) return [id, ...u16(value)];
  if (id < 192) return [id, ...u32(value)];
  return [id, ...varint(value.length), ...value];
}

function note({ pos, len, key, ch, vel = 100, pan = 64, fine = 120, flags = 0x4000, modX = 128, modY = 128 }) {
  return [...u32(pos), ...u16(flags), ...u16(ch), ...u32(len), ...u16(key), ...u16(0), fine, 0, 64, 0, pan, vel, modX, modY];
}

/** A 60-byte (FL 21) playlist item. */
function item({ pos, len, track, pattern = null, channel = null, start = -1, end = -1, muted = false, group = 0 }) {
  const index = pattern != null ? 20480 + pattern : channel;
  const head = [...u32(pos), ...u16(20480), ...u16(index), ...u32(len), ...u16(499 - track), ...u16(group), ...u16(0x78), ...u16(muted ? 0x2000 : 0x40), ...u32(0), ...i32(start), ...i32(end)];
  return [...head, ...new Array(28).fill(0)];
}

function mixerRecord(insert, pid, value, slot = 0) {
  return [...u32(0), pid, 0, ...u16((insert << 6) | slot), ...i32(value)];
}

function buildFlp(lastLane = 0) {
  const e = [];
  e.push(...ev(199, ascii('21.0.3.3517')));
  e.push(...ev(156, 128500)); // 128.5 BPM
  e.push(...ev(17, 4), ...ev(18, 4));
  e.push(...ev(194, utf16('Night Drive')));
  // pattern 1 notes (channels: 0 = lead, 1 = kick, 2 = layer of 0 and 3)
  e.push(...ev(65, 1));
  e.push(...ev(224, [
    ...note({ pos: 0, len: 0, key: 60, ch: 1 }),
    ...note({ pos: 96, len: 0, key: 60, ch: 1, vel: 128 }),
    ...note({ pos: 0, len: 192, key: 72, ch: 0, pan: 0, fine: 170 }),
    ...note({ pos: 192, len: 96, key: 67, ch: 2, flags: 0x4008, modX: 64, modY: 192 }),
  ]));
  e.push(...ev(193, utf16('Verse')), ...ev(150, 0x0000ff));
  e.push(...ev(65, 2), ...ev(193, utf16('Empty but named')));
  // channels
  e.push(...ev(64, 0), ...ev(21, 2), ...ev(201, utf16('3x Osc')), ...ev(203, utf16('Lead')), ...ev(128, 0x3020a0), ...ev(22, 2));
  e.push(...ev(219, [...u32(3200), ...u32(6400), ...i32(0), ...new Array(12).fill(0)]));
  e.push(...ev(64, 1), ...ev(21, 0), ...ev(201, utf16('')), ...ev(203, utf16('Kick')), ...ev(22, 1));
  e.push(...ev(196, utf16('C:\\Samples\\Kicks\\Big Kick.wav')));
  e.push(...ev(64, 2), ...ev(21, 3), ...ev(203, utf16('Layer')), ...ev(94, 0), ...ev(94, 3));
  e.push(...ev(64, 3), ...ev(21, 2), ...ev(201, utf16('Fruity Wrapper')), ...ev(203, utf16('Serum Pad')));
  e.push(...ev(64, 4), ...ev(21, 4), ...ev(203, utf16('Clap')), ...ev(196, utf16('D:\\Loops\\Clap.wav')));
  // arrangement
  e.push(...ev(99, 0), ...ev(241, utf16('Arrangement')));
  e.push(...ev(233, [
    ...item({ pos: 0, len: 384, track: 0, pattern: 1 }),
    ...item({ pos: 384, len: 384, track: lastLane, pattern: 1, start: 96, muted: true }),
    ...item({ pos: 0, len: 384, track: 3, pattern: 9 }), // a pattern that does not exist
    ...item({ pos: 96, len: 24, track: 4, channel: 4 }), // an audio clip whose file is missing
  ]));
  e.push(...ev(238, [...u32(1), ...u32(0x00ff00), ...u32(0), 1, ...new Array(53).fill(0)]), ...ev(239, utf16('Drums')));
  e.push(...ev(238, [...u32(2), ...u32(0x565148), ...u32(0), 0, ...new Array(53).fill(0)]));
  // mixer params: master 100%, insert 1 at 50%, insert 2 panned right, insert 3 sends to 2 at 80%
  e.push(...ev(225, [...mixerRecord(0, 192, 12800), ...mixerRecord(1, 192, 8000), ...mixerRecord(2, 193, 3200), ...mixerRecord(3, 64 + 2, 12800)]));
  // inserts: master, 1 (reverb plugin), 2, 3 (routes to 2 only)
  const insert = (name, routes, fx = [], flags = 0x4c) => {
    const out = [];
    out.push(...ev(204, utf16(name)), ...ev(236, [...u32(0), ...u32(flags), ...u32(0)]));
    fx.forEach((p, slot) => out.push(...ev(201, utf16(p)), ...ev(98, slot)));
    const r = new Array(127).fill(0);
    routes.forEach((x) => { r[x] = 1; });
    out.push(...ev(235, r), ...ev(154, 0xffffffff), ...ev(147, 0xffffffff));
    return out;
  };
  e.push(...insert('Master', [], [], 0x0c));
  e.push(...insert('Drum bus', [0], ['Fruity Reeverb 2', 'Fruity NoteBook 2', 'Gross Beat']));
  e.push(...insert('Lead', [0]));
  e.push(...insert('To bus', [2], [], 0x44));
  const header = [...Buffer.from('FLhd'), ...u32(6), ...u16(0), ...u16(4), ...u16(96)];
  return new Uint8Array([...header, ...Buffer.from('FLdt'), ...u32(e.length), ...e]);
}

// Append events without passing a large record as a function argument list.
function withEvents(flp, ...events) {
  const b = Buffer.concat([flp, ...events.map((e) => Buffer.from(e))]);
  b.writeUInt32LE(b.length - 22, 18);
  return b;
}

export { buildFlp, ev, item, utf16, mixerRecord, withEvents, varint };
