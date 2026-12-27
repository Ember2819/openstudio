import test from 'node:test';
import assert from 'node:assert/strict';
import { envelopeHit, envelopeView } from '../src/ui/clipenvelope.js';
import { clipEnvelope } from '../src/audio/clipgain.js';
import { startAudioClip } from '../src/audio/cliptime.js';

const change = {
  timeAt: (n) => n <= 4 ? n / 8 : n / 4 - 0.5,
  stepAt: (t) => t <= 0.5 ? t * 8 : (t + 0.5) * 4,
  stepDur: (n) => n < 4 ? 1 / 8 : 1 / 4,
};

test('the fade ends at the last source frame across a tempo change, including after a seek', () => {
  const buffer = { duration: 1.25 };
  for (const reverse of [true, false]) for (const mode of [null, 'stretch', 'resample']) {
    const clip = { id: 8, start: 1, len: 14, offset: 1, reverse, fadeIn: 4.5, fadeInCurve: 'smooth', fadeOut: 3, fadeOutTension: 0.5 };
    if (mode) clip.stretch = { mode, bpm: 120 };
    const view = envelopeView(clip, buffer, 1 / 8, change, 0, 700, 40, 700);
    assert.equal(view.w, mode ? 450 : 300);
    assert.equal(view.level(view.w), 0);
    for (let step = 1; step < 12; step += 0.125) {
      const voice = startAudioClip({
        playAudio: (b, m, t, o, len, g, options) => ({ len, options }),
      }, clip, { buffer }, 0, 0, step, change.stepDur(step), change);
      if (step >= (mode ? 10 : 7)) { assert.equal(voice, undefined); continue; }
      const { options, len } = voice;
      assert.equal(voice.clipId, clip.id);
      assert.equal(view.level((step - 1) * 50), clipEnvelope(options.into, options.into + len, options));
    }
  }
});

test('the gain control stays in view while the ends of a take scroll out of frame', () => {
  const view = envelopeView({ start: 0, len: 64, fadeIn: 2 }, null, 0.125, null, -100, 1600, 40, 300);
  assert.equal(envelopeHit(view, 250, 36).kind, 'gain');
  assert.equal(envelopeHit(view, 800, 36), null);
  assert.equal(envelopeHit(view, 50, 4), null);
  assert.equal(envelopeHit(view, 250, -1), null);
});

test('touching fade tips can both be dragged and compact lanes leave a usable body', () => {
  for (const w of [28, 40, 320]) for (const n of [0, 4, 8]) {
    const view = envelopeView({ start: 0, len: 8, fadeIn: n, fadeOut: 8 - n }, null, 0.125, null, 0, w, 16, w);
    const tips = view.handles.filter((h) => h.kind === 'length');
    assert.equal(tips.length, 2);
    for (const tip of tips) assert.equal(envelopeHit(view, tip.x, tip.y), tip);
    assert.ok(tips[1].x - tips[0].x >= 12);
  }
});

test('a trimmed-off recording has no gain or fade handles', () => {
  const view = envelopeView({ start: 2, offset: 20, len: 16 }, { duration: 1 }, 0.125, null, 0, 800, 40, 800);
  assert.equal(view.w, 0);
  assert.equal(view.handles.length, 0);
});
