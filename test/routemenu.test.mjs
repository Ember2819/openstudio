import test from 'node:test';
import assert from 'node:assert/strict';
import { mixerRouteItems, ROUTE_GROUP } from '../src/ui/routemenu.js';

// Exercise an incomplete final group with a legacy mixer size.
const INSERTS = 125;
const names = (overrides = {}) =>
  Array.from({ length: INSERTS + 1 }, (_, i) => overrides[i] ?? (i === 0 ? 'Master' : `Insert ${i}`));

test('master first, inserts tiled into submenus without gaps or overlaps', () => {
  const picked = [];
  const items = mixerRouteItems(names(), 0, (i) => picked.push(i));
  assert.equal(items[0].label, 'Master');
  assert.deepEqual(
    items.slice(1).map((g) => g.label),
    ['Inserts 1–16', 'Inserts 17–32', 'Inserts 33–48', 'Inserts 49–64', 'Inserts 65–80', 'Inserts 81–96', 'Inserts 97–112', 'Inserts 113–125'],
  );
  for (const group of items.slice(1)) {
    const sub = group.submenu();
    assert.ok(sub.length > 0 && sub.length <= ROUTE_GROUP, 'each submenu stays small');
    for (const it of sub) it.action();
  }
  assert.deepEqual(picked, Array.from({ length: INSERTS }, (_, k) => k + 1), 'every insert is directly pickable exactly once');
});

test('checkmarks mark the routed insert and the group holding it', () => {
  const items = mixerRouteItems(names(), 30, () => {});
  assert.equal(items[0].checked, false);
  const group = items.slice(1).find((g) => g.checked);
  assert.equal(group.label, 'Inserts 17–32');
  const marked = group.submenu().filter((it) => it.checked);
  assert.deepEqual(marked.map((it) => it.label), ['Insert 30']);
  // routed to master: no group or insert is marked
  const master = mixerRouteItems(names(), 0, () => {});
  assert.equal(master[0].checked, true);
  assert.ok(master.slice(1).every((g) => !g.checked));
  // last group only holds the inserts that exist
  const last = mixerRouteItems(names(), 125, () => {}).at(-1);
  assert.equal(last.checked, true);
  assert.equal(last.submenu().length, INSERTS - 112);
});

test('renamed tracks keep their insert number in the label', () => {
  const nm = names({ 5: 'Kick', 42: 'Snare bus' });
  const items = mixerRouteItems(nm, 0, () => {});
  const first = items[1].submenu();
  assert.equal(first[0].label, 'Insert 1');
  assert.equal(first[4].label, '5 · Kick');
  const third = items[3].submenu();
  assert.equal(third[9].label, '42 · Snare bus');
  // default names and the master stay as they are
  assert.equal(items[0].label, 'Master');
  assert.equal(items.at(-1).submenu().at(-1).label, 'Insert 125');
});

test('the final route group reaches insert 500 once and marks it correctly', () => {
  const names = Array.from({ length: 501 }, (_, i) => i ? 'Insert ' + i : 'Master');
  let target;
  const menu = mixerRouteItems(names, 500, (i) => { target = i; });
  assert.equal(menu.at(-1).label, 'Inserts 497–500');
  assert.equal(menu.at(-1).checked, true);
  const final = menu.slice(1).flatMap((item) => item.submenu());
  assert.equal(final.length, 500);
  assert.equal(final.filter((item) => item.checked).length, 1);
  final.at(-1).action();
  assert.equal(target, 500);
});
