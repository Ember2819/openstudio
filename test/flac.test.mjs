import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { encodeWav } from '../src/audio/wav.js';
import { encodeFlac } from '../src/audio/flac.js';

class FakeBuffer {
  constructor(ch, n, sr) { this.numberOfChannels = ch; this.length = n; this.sampleRate = sr; this.d = Array.from({ length: ch }, () => new Float32Array(n)); }
  getChannelData(c) { return this.d[c]; }
}

function signal(channels, n, sr) {
  const b = new FakeBuffer(channels, n, sr);
  let seed = 7;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    b.d[0][i] = 0.6 * Math.sin(i / 13) * Math.cos(i / 5000) + (seed / 2 ** 32 - 0.5) * 0.05;
    if (channels > 1) b.d[1][i] = i % 30000 < 9000 ? 0 : 1.2 * Math.sin(i / 3); // silence and clipping
  }
  return b;
}

test('FLAC stream has a valid header and compresses', async () => {
  const b = signal(2, 44100 * 2 + 77, 44100);
  const out = new Uint8Array(await encodeFlac(b));
  assert.equal(String.fromCharCode(...out.subarray(0, 4)), 'fLaC');
  assert.equal(out[4] & 0x7f, 0, 'STREAMINFO');
  assert.ok(out.length < b.length * 4 * 0.8, `${out.length} bytes`);
});

const hasFlac = spawnSync('flac', ['--version']).status === 0;
test('the reference decoder reads it back bit for bit', { skip: !hasFlac && 'flac is not installed' }, async () => {
  for (const [ch, sr] of [[2, 44100], [1, 48000]]) {
    for (const bits of [16, 24]) {
      const b = signal(ch, sr * 3 + 1235, sr);
      const raw = await decode(b, { bits });
      assert.equal(raw.length, b.length * ch * bits / 8);
      const scale = 2 ** (bits - 1);
      for (let i = 0; i < b.length; i += 97) {
        for (let c = 0; c < ch; c++) {
          const s = Math.max(-1, Math.min(1, b.d[c][i]));
          assert.equal(raw.readIntLE((i * ch + c) * bits / 8, bits / 8), Math.min(scale - 1, Math.round(s * scale)));
        }
      }
    }
  }
});

async function decode(buffer, options) {
  const input = Buffer.from(await encodeFlac(buffer, options));
  const res = spawnSync('flac', ['-d', '--force-raw-format', '--endian=little', '--sign=signed', '-c', '-'], { input, maxBuffer: 2 ** 24 });
  assert.equal(res.status, 0, res.stderr.toString());
  return res.stdout;
}

test('24-bit FLAC keeps even the lowest bit of a dithered WAV across blocks', { skip: !hasFlac && 'flac is not installed' }, async () => {
  const b = signal(2, 4096 * 3 + 1, 96000);
  for (const c of b.d) for (let i = 0; i < 4096; i++) c[i] = Math.sin(i * i + 0.3); // hard to compress
  const opts = { bits: 24, dither: true };
  const raw = await decode(b, opts);
  assert.deepEqual(raw, Buffer.from(encodeWav(b, opts)).subarray(44));
});
