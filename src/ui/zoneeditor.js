import { clamp, h, noteName } from '../util.js';
import { fillZoneRanges, validZones } from '../audio/zones.js';
import { keyInput, highVelocity, lowVelocity, sameKeys, splitVelocity } from '../zoneedit.js';
import { pickerDialog } from './dialog.js';
import { icon } from './icons.js';
import { zoneMap, zonePreview } from './zonemap.js';
import { zoneGestures } from './zonegestures.js';

const keyFields = [['root', 'Root'], ['lo', 'Low key'], ['hi', 'High key']];
const velocities = [['vlo', 'Min vel.'], ['vhi', 'Max vel.']];
const columnNames = ['Sample', 'Root', 'Key range', 'Velocity'];
const field = (title, input) => h('label', { class: 'ex-field' }, title, input);
const button = (name, glyph, label, hint, onClick) => h('button', {
  class: label ? 'btn' : 'tbtn', 'data-action': name, 'data-hint': hint, 'aria-label': label || hint, onClick,
}, glyph && icon(glyph), label);
const ranges = (z) => [noteName(z.root), `${noteName(z.lo)} – ${noteName(z.hi)}`, `${lowVelocity(z)} – ${highVelocity(z)}`];

export async function zoneEditor(app, ch, start = 0) {
  const { store } = app;
  const original = JSON.stringify(ch.zones);
  let zones = ch.zones.slice();
  let index = clamp(start, 0, zones.length - 1);
  let live, cursor;
  const undo = [], redo = [];
  const selected = () => live ?? zones[index];
  const name = (z) => store.samples.get(z.sampleId)?.name ?? 'Missing sample';
  const projected = () => live ? zones.map((z, i) => i === index ? live : z) : zones;
  const canvas = h('canvas', { class: 'zm-map', tabIndex: 0, role: 'group',
    'aria-label': 'Test keyboard. Use arrows for pitch and velocity, Space to play, R to set the root.' });
  const read = () => ({ zones: projected(), selected: selected(), index, color: ch.color, cursor });
  const map = zoneMap(canvas, read);
  const sound = zonePreview(app, ch);
  const play = (p) => sound.play(projected(), p.key, p.velocity);
  const solo = () => sound.play([selected()], selected().root, 102);
  const status = h('span', { class: 'zm-status', role: 'status' });
  const readout = h('span', { class: 'zm-position' });
  const list = h('div', { class: 'zm-list', role: 'listbox', 'aria-label': 'Samples in this map' });
  const rows = [];
  const option = (id, label) => h('option', { value: String(id) }, label);
  const source = h('select', { name: 'sample', 'aria-label': 'Assigned sample' },
    [...store.samples].map(([id, s]) => option(id, s.name)));
  const inputs = {};
  const fields = [...keyFields, ...velocities].map(([k, label]) => {
    const input = k.startsWith('v') ? h('input', { name: k, type: 'number', min: 0, max: 127, step: 1 })
      : h('input', { name: k, type: 'text', 'data-hint': 'Type a note name or MIDI number · C5 is 60' });
    inputs[k] = input;
    input.addEventListener('change', commitFields);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commitFields(); input.select(); }
    });
    return field(label, input);
  });
  source.addEventListener('change', () => change({ ...selected(), sampleId: Number(source.value) }));

  const previous = button('undo', 'undo', '', 'Undo map edit · Ctrl+Z', () => history(undo, redo));
  const next = button('redo', 'redo', '', 'Redo map edit · Ctrl+Shift+Z', () => history(redo, undo));
  const duplicate = button('duplicate', 'plus', 'Duplicate', 'Copy this layer, then choose its sample', () => {
    const draft = zones.slice();
    draft.splice(index + 1, 0, { ...zones[index] });
    record(draft, index + 1);
  });
  const remove = button('remove', 'minus', 'Remove', 'Remove this zone from the map', () => {
    if (zones.length > 1) record(zones.filter((_, i) => i !== index), Math.min(index, zones.length - 2));
  });
  const split = button('split', 'height', 'Split velocities', 'Divide velocity evenly for zones with this root and key range, in list order',
    () => record(splitVelocity(zones, index)));
  const spread = button('spread', 'keys', 'Spread keys', 'Set key boundaries halfway between root notes',
    () => record(fillZoneRanges(zones.map(({ lo, hi, ...z }) => z))));
  const less = button('out', 'minus', '', 'Show more keys', () => zoom(-1));
  const more = button('in', 'plus', '', 'Zoom around the selected root', () => zoom(1));
  const fit = button('fit', 'fit', '', 'Show the whole keyboard', () => zoom(0));
  const count = h('span');
  const apply = h('button', { class: 'btn primary', onClick: () => {
    if (!commitFields()) return;
    if (ch !== store.channel(ch.id) || JSON.stringify(ch.zones) !== original || zones.some((z) => !store.samples.has(z.sampleId))) {
      message('The sampler changed. Reopen the map to see the latest version.', true);
      return;
    }
    dialog.close(JSON.stringify(zones) !== original ? zones : null);
  } }, 'Apply map');
  const cancel = h('button', { class: 'btn', onClick: () => dialog.close(null) }, 'Cancel');
  const contents = h('div', { class: 'zm-body' },
    h('div', { class: 'zm-actions' },
      button('solo', 'speaker', 'Play layer', 'Hear only this sample at its root', solo),
      button('play', 'play', 'Play map', 'Test the map at the last key and velocity', () => play(cursor)),
      readout, h('span', { class: 'se-flex' }), previous, next, h('span', { class: 'se-rule' }), less, more, fit),
    canvas,
    h('div', { class: 'zm-lower' },
      h('div', { class: 'zm-table' },
        h('div', { class: 'zm-row zm-head', 'aria-hidden': 'true' }, columnNames.map((label) => h('span', {}, label))), list),
      h('div', { class: 'zm-controls' },
        h('div', { class: 'zm-actions' }, h('span', { class: 'select-field' }, source), duplicate, remove),
        h('div', { class: 'zm-fields' }, fields),
        h('div', { class: 'zm-actions' }, spread, split))),
    h('div', { class: 'zm-foot' }, status, h('div', { class: 'modal-buttons' }, cancel, apply)));
  const title = h('div', { class: 'se-heading' }, icon('keys'), 'Zone map',
    h('span', { class: 'se-name' }, ch.name), count);
  const dialog = pickerDialog(title, contents, 'zone-dialog');
  function message(text, warning = false) {
    status.textContent = text;
    status.classList.toggle('warning', warning);
  }
  function point(p) {
    cursor = { key: p.key, velocity: Math.max(1, p.velocity) };
    readout.textContent = `${noteName(cursor.key)} · Vel ${cursor.velocity}`;
  }
  function reveal(key) {
    if (key < map.first || key >= map.first + map.count) map.zoom(map.count, key);
  }
  function zoom(dir, key = selected().root) {
    const n = dir > 0 ? Math.ceil(map.count / 2) : dir < 0 ? map.count * 2 : 128;
    map.zoom(n, key);
    more.disabled = map.count <= 12;
    less.disabled = fit.disabled = map.count >= 128;
  }
  function updateRow(z, i) {
    const row = rows[i];
    const values = [name(z), ...ranges(z)];
    values.forEach((v, j) => { if (row.children[j].textContent !== v) row.children[j].textContent = v; });
    row.title = values[0];
    row.tabIndex = i === index ? 0 : -1;
    row.setAttribute('aria-selected', String(i === index));
    row.setAttribute('aria-label', columnNames.map((label, j) => label + ' ' + values[j]).join(', '));
  }
  function populate() {
    while (rows.length > zones.length) rows.pop().remove();
    while (rows.length < zones.length) {
      const i = rows.length;
      const row = h('button', { class: 'zm-row', role: 'option', onClick: () => select(i), onDblclick: solo },
        columnNames.map(() => h('span')));
      rows.push(row);
      list.append(row);
    }
    zones.forEach(updateRow);
    count.textContent = zones.length + (zones.length === 1 ? ' zone' : ' zones');
    previous.disabled = !undo.length;
    next.disabled = !redo.length;
    remove.disabled = zones.length < 2;
  }
  function refresh() {
    const z = selected();
    updateRow(z, index);
    source.value = String(z.sampleId);
    for (const [k] of keyFields) inputs[k].value = noteName(z[k]);
    inputs.vlo.value = lowVelocity(z);
    inputs.vhi.value = highVelocity(z);
    const stack = zones.filter((other) => sameKeys(z, other));
    split.disabled = stack.length < 2 || stack.length > 128;
    apply.disabled = false;
    const overlaps = stack.filter((other) => lowVelocity(z) <= highVelocity(other) && highVelocity(z) >= lowVelocity(other));
    message(overlaps.length > 1 ? 'Overlapping samples play together. Split velocities to separate them.'
      : 'Drag a range or its edges. Right-click a key to set the root.');
    map.refresh();
  }
  function select(i, focus = false, center = false) {
    if (i < 0 || i >= zones.length) return;
    live = null;
    const old = index;
    index = i;
    if (index !== old && rows[old]) updateRow(zones[old], old);
    refresh();
    const row = rows[index];
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
    if (focus) row.focus({ preventScroll: true });
    if (center || focus) {
      const z = selected();
      const key = clamp(z.root, z.lo, z.hi);
      point({ key, velocity: Math.round((lowVelocity(z) + highVelocity(z)) / 2) });
      reveal(key);
      map.point(null);
    }
  }
  function preview(z) {
    live = z;
    refresh();
  }
  function record(nextZones, i = index) {
    live = null;
    if (nextZones.length === zones.length && zones.every((z, j) => ['sampleId', 'lo', 'hi', 'root', 'vlo', 'vhi']
      .every((k) => z[k] === nextZones[j][k]))) { refresh(); return; }
    undo.push({ zones, index });
    if (undo.length > 64) undo.shift();
    redo.length = 0;
    zones = nextZones;
    index = i;
    populate();
    select(i);
  }
  function change(z) {
    record(zones.map((previous, i) => i === index ? z : previous));
  }
  function history(from, to) {
    if (!from.length || live) return;
    to.push({ zones, index });
    ({ zones, index } = from.pop());
    populate();
    select(index, false, true);
  }
  function commitFields() {
    const z = { ...selected() };
    for (const [k] of keyFields) z[k] = keyInput(inputs[k].value);
    const min = inputs.vlo.valueAsNumber, max = inputs.vhi.valueAsNumber;
    if (min !== lowVelocity(z)) z.vlo = min / 127;
    if (max !== highVelocity(z)) z.vhi = max / 127;
    if (!validZones([z]) || !Number.isInteger(min) || !Number.isInteger(max)) {
      message('Use keys C0–G10 and velocities 0–127. Put the lower limit first.', true);
      apply.disabled = true;
      return false;
    }
    change(z);
    return true;
  }

  zoneGestures(canvas, map, { read, reveal, select, preview, change, point, play, zoom });
  list.addEventListener('click', () => select(index, true));
  list.addEventListener('keydown', (e) => {
    const target = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: zones.length - 1 }[e.key];
    if (target != null) { e.preventDefault(); select(clamp(target, 0, zones.length - 1), true); }
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); solo(); }
  });
  contents.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || live) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) history(redo, undo);
      else history(undo, redo);
    } else if (e.key === 'Delete') { e.preventDefault(); remove.click(); }
  });
  populate();
  zoom(0);
  select(index, true);
  try { return await dialog.done; }
  finally { map.dispose(); sound.stop(); }
}
