import { noteNumber } from '../util.js';

const key = (v) => Number.isInteger(v) && v >= 0 && v <= 127;
const range = (lo, hi) => key(lo) && key(hi) && lo <= hi;

// RIFF instrument and sampler chunks may be on either side of a large data
// chunk. Jump directly between headers without copying or decoding the audio.
function waveMapping(bytes) {
  const zone = {};
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 12) return zone;
  const view = new DataView(bytes);
  const word = (at) => view.getUint32(at, true);
  if (word(0) !== 0x46464952 || word(8) !== 0x45564157) return zone; // RIFF, WAVE
  const end = Math.min(bytes.byteLength, 8 + word(4));
  for (let offset = 12; offset + 8 <= end;) {
    const size = word(offset + 4), p = offset + 8;
    if (p + size > end) break;
    switch (word(offset)) {
      case 0x6c706d73: // smpl
        if (size >= 36 && key(word(p + 12))) zone.root = word(p + 12);
        break;
      case 0x74736e69: { // inst
        if (size < 7) break;
        const [root, , , lo, hi, vmin, vmax] = new Uint8Array(bytes, p, 7);
        if (key(root)) zone.root ??= root;
        // A default full-keyboard suggestion carries no split information.
        if (range(lo, hi) && (lo !== 0 || hi !== 127)) Object.assign(zone, { lo, hi });
        if (range(vmin, vmax) && (vmin !== 0 || vmax !== 127)) Object.assign(zone, { vlo: vmin / 127, vhi: vmax / 127 });
        break;
      }
    }
    offset = p + size + (size & 1);
  }
  return zone;
}

const note = '[a-g][#b♯♭]?\\d{1,2}';
const suffix = new RegExp('(?:^|[_-])((?:' + note + '|K' + note + '-' + note + '|V\\d{1,3}-\\d{1,3}|T[GYFO]\\d+)(?:\\+[^+]+)*)$', 'i');
const keys = new RegExp('^K(' + note + ')-(' + note + ')$', 'i');

/**
 * DirectWave-style file commands use studio octaves, e.g.
 * Strings_C5+KG4-E5+V64-127.wav. Ordinary untagged names keep the scientific
 * convention and pitch detection. Strip tags before guessing a missing root
 * so the high key of a split is never mistaken for the sample's own pitch.
 */
export function sampleMapping({ name, data }, metadata = true) {
  const zone = metadata ? waveMapping(data) : {};
  const base = String(name).replace(/\.[^.]+$/, '');
  const match = suffix.exec(base);
  if (!match) return { name, zone };
  const parts = match[1].split('+');
  if (!parts.some((s) => keys.test(s) || /^(V\d{1,3}-\d{1,3}|T[GYFO]\d+)$/i.test(s))) return { name, zone };
  if (metadata) {
    for (const part of parts) {
      const root = noteNumber(part);
      if (key(root)) zone.root = root;
      const k = keys.exec(part);
      if (k && range(noteNumber(k[1]), noteNumber(k[2]))) Object.assign(zone, { lo: noteNumber(k[1]), hi: noteNumber(k[2]) });
      const v = /^V(\d{1,3})-(\d{1,3})$/i.exec(part);
      if (v && range(+v[1], +v[2])) Object.assign(zone, { vlo: +v[1] / 127, vhi: +v[2] / 127 });
    }
  }
  return { name: base.slice(0, match.index), zone };
}
