import { h } from '../util.js';
import { EFFECT_DEFS } from '../audio/effects.js';
import { mixerSources } from '../mixersources.js';
import { formatPosition } from '../musicaltime.js';

const db = (n) => n == null ? '−∞' : (n > 0 ? '+' : '') + n.toFixed(1).replace('-', '−');
const pan = (v) => v ? Math.round(Math.abs(v) * 100) + '% ' + (v > 0 ? 'R' : 'L') : 'center';

function details(row, project) {
  const changes = [];
  if (row.route) changes.push('Route to ' + row.route.to + ' · ' + project.mixer[row.route.to].name);
  if (row.pan) changes.push('Pan ' + pan(row.pan.to));
  for (const { action, type, slot } of row.effects ?? []) {
    const label = { add: 'Add', remove: 'Remove', update: 'Edit' }[action];
    changes.push(label + ' ' + (EFFECT_DEFS[type]?.name ?? type) + ' (' + (slot + 1) + ')');
  }
  for (const { to, afterDb, action } of row.sends ?? []) {
    const name = project.mixer[to].name;
    changes.push(action === 'remove' ? 'Remove send to ' + name : name + ' send ' + db(afterDb) + ' dB');
  }
  return changes.join(' · ');
}

function compare(row, project, inputs, levels) {
  const { channel, track, name, beforeDb, afterDb } = row;
  const item = channel == null ? project.mixer[track] : project.channels.find((ch) => ch.id === channel);
  const delta = beforeDb == null || afterDb == null ? null : +(afterDb - beforeDb).toFixed(1);
  const width = Math.min(50, Math.abs(delta) * 50 / 12);
  const ink = h('i', { style: { width: width + '%', left: (delta < 0 ? 50 - width : 50) + '%' } });
  const label = channel != null ? 'Ch' : track ? String(track).padStart(2, '0') : 'M';
  const src = inputs[track];
  const tint = item?.color || (track === 0 ? 'var(--accent)' : src?.channels[0]?.color || project.playlist.tracks[src?.lanes[0]]?.color);
  const source = levels?.get(channel == null ? track : 'ch' + channel);
  const extra = levels ? source?.note : details(row, project);
  return h('tr', { class: track === 0 ? 'am-master' : '' },
    h('th', { scope: 'row' }, h('div', { class: 'am-name', title: name },
      h('span', { style: { '--color': tint || 'var(--line-soft)' } }, label), h('b', {}, name))),
    h('td', {}, db(beforeDb)), h('td', {}, db(afterDb)),
    h('td', {}, h('div', { class: 'am-change' },
      h('div', { class: 'am-rule', 'aria-hidden': 'true' }, ink), delta == null || delta === 0 ? '—' : db(delta))),
    levels && h('td', { class: 'am-rms' }, source?.initialRmsDb == null ? '—' : db(source.initialRmsDb)),
    h('td', { class: 'am-details' }, extra || (levels ? '' : '—')));
}

function metric(label, from, to) {
  return h('div', { class: 'am-metric' }, h('span', {}, label), db(from), h('span', {}, '→'),
    h('strong', { class: label === 'Peak' && to > 0 ? 'hot' : '' }, db(to) + ' dB'));
}

export function mixReview(draft, barSteps) {
  const { proposed, report } = draft;
  const { master, changes, range, stems, skippedSources, scope } = report;
  const span = [range.start, range.end].map((x) => formatPosition(x, barSteps)).join(' – ');
  const title = h('div', { class: 'am-summary', 'data-hint': 'Master levels before the safety limiter' },
    h('b', {}, (scope === 'song' ? 'Song' : 'Pattern') + ' · ' + span),
    metric('Peak', master.before.peakDb, master.peakDb), metric('RMS', master.before.rmsDb, master.rmsDb));
  const levels = report.plan ? null : new Map([[0, { initialRmsDb: master.before.rmsDb }]]);
  const visible = new Set(changes.map((row) => row.channel == null ? row.track : 'ch' + row.channel));
  const notes = [];
  for (const entry of stems) {
    const key = entry.fader === 'channel' ? 'ch' + entry.channel : entry.fader;
    if (levels && visible.has(key)) levels.set(key, entry);
    else if (entry.note) notes.push(h('li', {}, entry.name + ' · ' + entry.note));
  }
  if (skippedSources) notes.push(h('li', {}, skippedSources + ' more sources were outside the measurement limit.'));
  if (master.linked) notes.push(h('li', {}, 'Kept the linked master fader.'));
  const list = h('div', { class: 'am-results', tabIndex: 0, role: 'region', 'aria-label': 'Proposed mixer changes' });
  if (changes.length) {
    const inputs = mixerSources(proposed);
    const captions = ['Channel or insert', 'Now', 'Mix', 'Change (dB)', ...(levels ? ['RMS (dB)', 'Notes'] : ['Other changes'])];
    list.append(h('table', {}, h('thead', {}, h('tr', {}, captions.map((caption) => h('th', { scope: 'col' }, caption)))),
      h('tbody', {}, changes.map((row) => compare(row, proposed, inputs, levels)))));
  } else list.append(h('p', { class: 'am-empty' }, 'No level or routing changes to apply.'));
  if (notes.length) list.append(h('details', {}, h('summary', {}, 'Measurement notes (' + notes.length + ')'), h('ul', {}, notes)));
  return [title, list];
}
