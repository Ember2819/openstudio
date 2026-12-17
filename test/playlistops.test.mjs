// Clip groups: an optional `group` field on playlist clips, with FL Studio-style group/ungroup of a selection and
// group identity for copies (paste / duplicate). Pure store-level ops — the UI wires them to clicks and menus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { groupOf, groupClips, ungroupClips, newGroupId, pruneGroups, remapGroups } from '../src/playlistops.js';

/** A few pattern clips on the playlist: [track, start] triples. */
function makeClips(s, specs = [[0, 0], [0, 16], [1, 0], [1, 16]]) {
  return specs.map(([track, start]) => s.addClip({ type: 'pattern', pat: s.currentPattern.id, track, start, len: 16 }));
}

test('grouping a selection gives every clip the same fresh group id', () => {
  const s = new Store();
  const [a, b, other] = makeClips(s);
  const id = groupClips(s, [a, b]);
  assert.equal(typeof id, 'string');
  assert.notEqual(id, newGroupId(s)); // fresh each time
  assert.equal(a.group, id);
  assert.equal(b.group, id);
  assert.equal(other.group, undefined);
  assert.deepEqual(groupOf(s, a), [a, b]);
  assert.deepEqual(groupOf(s, b), [a, b]);
  assert.deepEqual(groupOf(s, other), [other]); // ungrouped clips stand alone
});

test('grouping fewer than two project clips changes nothing', () => {
  const s = new Store();
  const [a] = makeClips(s);
  const before = s.snapshot();
  assert.equal(groupClips(s, [a]), null);
  assert.equal(groupClips(s, [a, { id: 999, group: null }]), null); // clips that are not on the playlist are ignored
  assert.equal(a.group, undefined);
  assert.equal(s.snapshot(), before);
});

test('a clip whose group mates are all deleted stands alone again', () => {
  const s = new Store();
  const [a, b] = makeClips(s);
  groupClips(s, [a, b]);
  s.project.playlist.clips = s.project.playlist.clips.filter((c) => c !== b);
  assert.deepEqual(groupOf(s, a), [a]);
  pruneGroups(s);
  assert.equal(a.group, undefined);
});

test('groups with two or more clips survive pruning', () => {
  const s = new Store();
  const [a, b, c, d] = makeClips(s);
  const g1 = groupClips(s, [a, b]);
  const g2 = groupClips(s, [c, d]);
  pruneGroups(s);
  assert.equal(a.group, g1);
  assert.equal(c.group, g2);
});

test('ungrouping clears only the named clips', () => {
  const s = new Store();
  const [a, b, c, d] = makeClips(s);
  const g1 = groupClips(s, [a, b]);
  groupClips(s, [c, d]);
  assert.equal(ungroupClips(s, [a]), 1);
  assert.equal(a.group, undefined);
  assert.equal(b.group, g1); // its group keeps its other member
  assert.equal(ungroupClips(s, [b, c, d]), 3);
  assert.equal(c.group, undefined);
  assert.equal(d.group, undefined);
});

test('copied clips get their own groups, one per source group', () => {
  const s = new Store();
  const [a, b, c, d] = makeClips(s);
  const g1 = groupClips(s, [a, b]);
  const g2 = groupClips(s, [c, d]);
  const copies = [a, b, c, d].map((k) => ({ ...k, id: s.uid() }));
  remapGroups(copies, s);
  assert.equal(copies[0].group, copies[1].group); // the copied pair stays grouped together…
  assert.notEqual(copies[0].group, g1); // …but not with the originals
  assert.equal(copies[2].group, copies[3].group);
  assert.notEqual(copies[2].group, g2);
  assert.notEqual(copies[0].group, copies[2].group); // distinct source groups stay distinct
  for (const k of [a, b, c, d]) assert.ok(k.group); // the originals keep their groups
});

test('remapGroups leaves ungrouped copies ungrouped and is a no-op without groups', () => {
  const s = new Store();
  const [a, b] = makeClips(s);
  const copies = [{ ...a, id: s.uid() }, { ...b, id: s.uid() }];
  remapGroups(copies, s);
  assert.equal(copies[0].group, undefined);
  assert.equal(copies[1].group, undefined);
  remapGroups([], s);
});

test('groups survive a save / load round trip', () => {
  const s = new Store();
  const [a, b] = makeClips(s, [[0, 0], [0, 16], [1, 0]]);
  const id = groupClips(s, [a, b]);
  const s2 = new Store();
  s2.load(s.serialize());
  const [a2, b2, other2] = s2.project.playlist.clips;
  assert.equal(a2.group, id);
  assert.equal(b2.group, id);
  assert.equal(other2.group, undefined);
  assert.deepEqual(groupOf(s2, a2), [a2, b2]);
});

test('grouping is a single undo step', () => {
  const s = new Store();
  const [a, b] = makeClips(s);
  s.checkpoint();
  const id = groupClips(s, [a, b]);
  s.undo(); // undo swaps the whole project, so re-read the clips
  const [u1, u2] = s.project.playlist.clips;
  assert.equal(u1.group, undefined);
  assert.equal(u2.group, undefined);
  s.redo();
  const [r1, r2] = s.project.playlist.clips;
  assert.equal(r1.group, id);
  assert.equal(r2.group, id);
});

test('ungrouping is a single undo step', () => {
  const s = new Store();
  const [a, b] = makeClips(s);
  const id = groupClips(s, [a, b]);
  s.checkpoint();
  ungroupClips(s, [a, b]);
  s.undo();
  const [u1, u2] = s.project.playlist.clips;
  assert.equal(u1.group, id);
  assert.equal(u2.group, id);
});

test('group ids never collide with numeric clip or pattern ids', () => {
  const s = new Store();
  const [a, b] = makeClips(s);
  const id = groupClips(s, [a, b]);
  for (const c of s.project.playlist.clips) assert.notEqual(c.group, c.id);
  for (const p of s.project.patterns) assert.notEqual(id, p.id);
});

test('loading without nextId reserves group ids and ignores duplicate members', () => {
  const s = new Store();
  const [a, b] = makeClips(s);
  assert.equal(groupClips(s, [a, a]), null);
  const id = groupClips(s, [a, b]);
  delete s.project.nextId;
  s.load(s.serialize());
  assert.notEqual(newGroupId(s), id);
});
