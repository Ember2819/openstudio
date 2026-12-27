import { arrangementList, readFlpSource } from '../flpsource.js';
import { h } from '../util.js';
import { customDialog, formDialog, progressDialog } from './dialog.js';

const count = (n, label) => `${n} ${label}${n === 1 ? '' : 's'}`;

async function chooseEntry(names) {
  const result = await formDialog('Choose a project', [{
    key: 'entry', label: 'Project', value: names[0], options: names.map((name) => [name, name]),
  }], 'Continue', 'This package contains several FL Studio projects. Choose one to import with its samples.');
  return result?.entry ?? null;
}

export async function loadFlpSource(data, path) {
  if (!/\.zip$/i.test(path)) return readFlpSource(data, path);
  const dialog = progressDialog('Opening FL Studio package', 'Reading project list…');
  const stop = new AbortController();
  dialog.done.then(() => stop.abort());
  try {
    const source = await readFlpSource(data, path, {
      signal: stop.signal, chooseEntry,
      progress: (fraction, name) => dialog.set(fraction, 'Reading ' + name.split(/[\\/]/).pop().slice(0, 70)),
    });
    return stop.signal.aborted ? null : source;
  } catch (err) {
    if (!stop.signal.aborted) throw err;
    return null;
  } finally { dialog.close(); }
}

export async function chooseArrangement(flp) {
  const list = arrangementList(flp);
  if (list.length < 2) return list[0]?.index;
  const first = list.find((a) => a.clips) ?? list[0];
  const options = list.map((a) => [a.index, `${a.index + 1}. ${a.name} · ${count(a.clips, 'clip')} · ${count(a.tracks, 'track')}`]);
  const result = await formDialog('Choose an arrangement', [
    { key: 'arrangement', label: 'Playlist', value: first.index, options },
  ], 'Import', 'OpenStudio imports one arrangement at a time. Channels and patterns are shared across arrangements.');
  return result?.arrangement ?? null;
}

export function flpReport(source, report, dropped) {
  const { flp, entry } = source;
  const details = (label, list) => {
    const unique = [...new Set(list)];
    if (!unique.length) return null;
    return h('details', {},
      h('summary', { tabIndex: 0 }, label + ' (' + unique.length + ')'),
      h('ul', {}, unique.map((s) => h('li', {}, s))));
  };
  const unresolved = new Set(report.missingSamples ?? source.missing);
  const ambiguous = (source.ambiguous ?? []).filter((path) => unresolved.delete(path));
  const missing = [...unresolved];
  const stats = [count(report.channels, 'channel'), count(report.patterns, 'pattern'), count(report.clips, 'clip'),
    count(report.markers ?? 0, 'marker'), flp.bpm + ' BPM'];
  const from = entry ? 'Reopen the ZIP to choose replacements for the unresolved files.' : dropped
    ? 'Use File → Open to look beside the project, or drop a zipped project with its samples.'
    : 'Put missing samples beside the project or open a zipped project with its samples.';
  return customDialog('Imported FL Studio project', [
    h('div', { class: 'fl-title' }, flp.title || source.name),
    h('div', { class: 'fl-source' }, [flp.version && 'FL Studio ' + flp.version, entry, report.arrangementName].filter(Boolean).join(' · ')),
    h('div', { class: 'fl-stats' }, stats.join(' · ')),
    missing.length || ambiguous.length ? h('div', {}, from) : null,
    details('Missing sample paths', missing),
    details('Multiple samples share this name', ambiguous),
    details('Instrument substitutions', report.substituted),
    details('Skipped effects', report.skipped),
    report.meterChanges ? h('div', {}, 'Later time signatures appear as ruler markers. The first meter applies to the whole song.') : null,
    h('div', { class: 'fl-note' }, 'Plugin settings and automation clips stay in the original project. Built-in effects use their default settings. Save to create an OpenStudio file.'),
  ], [{ label: 'Done', primary: true, value: true }], 'flp-report');
}
