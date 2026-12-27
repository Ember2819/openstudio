import test from 'node:test';
import assert from 'node:assert/strict';
import { measureSources } from '../src/agent/stems.js';
import { makeApp } from './agent-fixture.mjs';

const win = { from: 0, to: 64, withSpectrum: true };
const parts = [0, 1, 2, 3, 4, 5];
const tick = () => new Promise((done) => setImmediate(done));

test('independent stem passes finish out of order but report in project order', async () => {
  const app = makeApp();
  const started = [], completed = [];
  const work = parts.map(() => Promise.withResolvers());
  const pending = measureSources(app, win, parts, {
    cores: 32,
    onStart: (source, done) => started.push([source, done]),
    async render({ store }, { from, to, only, withSpectrum }) {
      assert.equal(store, app.store);
      assert.deepEqual({ from, to, withSpectrum }, win);
      await work[only].promise;
      completed.push(only);
      return only;
    },
  });
  assert.deepEqual(started, [[0, 0], [1, 0], [2, 0]]);
  for (const k of [2, 1, 4, 3, 5, 0]) {
    work[k].resolve();
    await tick();
  }
  assert.deepEqual(await pending, parts);
  assert.deepEqual(completed, [2, 1, 4, 3, 5, 0]);
  assert.deepEqual(started.slice(3), [[3, 1], [4, 2], [5, 3]]);
});

test('single cores, large output buffers and dense projects use one pass at a time', async () => {
  for (const kind of ['cores', 'size', 'events']) {
    const app = makeApp();
    if (kind === 'events') app.store.currentPattern.notes[1] = Array(51000).fill({ s: 0, l: 1 });
    let active = 0, peak = 0;
    await measureSources(app, kind === 'size' ? { from: 0, to: 2048 } : win, parts, {
      cores: kind === 'cores' ? 1 : 8,
      async render() {
        peak = Math.max(peak, ++active);
        await tick();
        active--;
      },
    });
    assert.equal(peak, 1, kind);
  }
});

test('aborting or failing a pass drains its neighbours before returning and skips queued sources', async () => {
  for (const cancel of [true, false]) {
    const app = makeApp();
    const ctl = new AbortController();
    app.signal = ctl.signal;
    const active = new Set(), started = [];
    const task = measureSources(app, win, parts, {
      cores: 4,
      async render({ signal }, { only }) {
        started.push(only);
        if (only === 1 && !cancel) throw new Error('render failed');
        active.add(only);
        await new Promise((done) => signal.addEventListener('abort', done, { once: true }));
        await tick();
        active.delete(only);
        signal.throwIfAborted();
      },
    });
    if (cancel) ctl.abort();
    await assert.rejects(task, cancel ? /abort/i : /render failed/);
    assert.equal(active.size, 0);
    assert.deepEqual(started, [0, 1, 2]);
    assert.equal(app.signal.aborted, cancel, 'failure aborts only this set of measurements');
  }
});
