import { FlpLinks } from '../flprelink.js';
import { fileName } from '../samplelibrary.js';
import { isAudioFile } from '../samples.js';
import { h } from '../util.js';
import { pickerDialog } from './dialog.js';
import { icon } from './icons.js';

const source = (file) => ({ filename: file.path || file.name, audio: () => file });

/** Resolve missing audio before touching the live project. Browser search
 * only examines names. Read matched files when the user accepts the list. */
export async function locateFlpSamples(app, flp, samples, ambiguous) {
  const links = new FlpLinks(flp, samples, ambiguous);
  if (!links.refs.length) return true;
  const library = app.browser?.library;
  const abort = new AbortController();
  const list = h('div', { class: 'fl-links', role: 'group', 'aria-label': 'Missing samples' });
  const info = h('span', { role: 'status', class: 'fl-count' });
  const message = h('div', { class: 'fl-message', role: 'status' });
  const find = h('button', { class: 'btn fl-find' }, icon('search'), 'Search sample folders');
  const choose = h('button', { class: 'btn fl-choose' }, icon('open'), 'Choose files…');
  const cancel = h('button', { class: 'btn', onClick: () => close(null) }, 'Cancel');
  const apply = h('button', { class: 'btn primary fl-apply' });
  const filter = h('input', { type: 'search', class: 'fl-filter', placeholder: 'Filter paths', 'aria-label': 'Filter missing sample paths' });
  const controls = h('div', { class: 'fl-controls' }, filter, find, choose);
  const { done, close } = pickerDialog('Locate missing samples', [
    h('div', { class: 'fl-help' }, 'Drop files here to match names, or choose a replacement for a single row. Unresolved sounds will use substitutes.'),
    controls, list, message,
    h('div', { class: 'modal-buttons' }, info, cancel, apply),
  ], 'fl-relink');
  let busy = false, limit = 100;
  let restore;
  const note = (text, error = false) => {
    message.textContent = text;
    message.classList.toggle('error', error);
  };
  function refresh() {
    const n = links.chosen.size;
    info.textContent = n + ' of ' + links.refs.length + ' linked';
    apply.textContent = n === links.refs.length ? 'Import' : n ? 'Import with substitutes' : 'Use substitutes';
    for (const el of [apply, find, choose, filter]) el.disabled = busy;
    find.disabled = busy || !library;
    list.inert = busy;
    list.setAttribute('aria-busy', String(busy));
  }

  async function run(fn) {
    if (busy) return;
    busy = true;
    restore = document.activeElement;
    cancel.focus({ preventScroll: true });
    refresh();
    try { await fn(); }
    catch (err) {
      if (!abort.signal.aborted) note(err.message || 'Could not read the samples.', true);
    } finally {
      busy = false;
      refresh();
      if (restore?.isConnected && document.activeElement === cancel) restore.focus({ preventScroll: true });
    }
  }

  function match(files, ref) {
    if (!files.length) { note('No audio files to match.'); return; }
    if (ref && files.length === 1) {
      links.choose(ref, files[0]);
      note('Linked ' + fileName(files[0].filename));
    } else {
      const count = links.match(files);
      note(count ? 'Matched ' + count + (count === 1 ? ' sample.' : ' samples.') : 'No unique matches. Choose a file for an individual row.');
    }
    draw(ref);
  }

  function pick(ref) {
    return run(async () => {
      const files = await window.studioAPI.openSamples();
      if (!files?.length || abort.signal.aborted) return;
      if (ref && files.length !== 1) { note('Choose just one file for a single row.', true); return; }
      match(files.map(source), ref);
    });
  }

  function draw(focus, scroll = false) {
    const query = filter.value.toLowerCase().trim();
    const visible = links.refs.filter((ref) => !query || ref.toLowerCase().includes(query));
    const top = list.scrollTop;
    list.replaceChildren();
    let target;
    for (const ref of visible.slice(0, limit)) {
      const file = links.chosen.get(ref);
      const status = file?.filename || (links.ambiguous.has(ref) ? 'Several matches' : 'Missing');
      const label = fileName(ref);
      const button = h('button', { class: 'btn fl-locate', 'aria-label': 'Choose a file for ' + label, onClick: () => pick(ref) }, file ? 'Change…' : 'Locate…');
      const row = h('div', { class: 'fl-link' + (file ? ' linked' : ''), dataset: { ref } },
        icon('wave'),
        h('span', { class: 'fl-original' }, h('b', { title: label }, label), h('span', { title: ref }, ref)),
        h('span', { class: 'fl-destination', title: status }, file ? fileName(status) : status), button,
        file && h('button', { class: 'win-btn', 'aria-label': 'Unlink ' + label, onClick: () => { links.choose(ref, null); note(''); draw(ref); } }, icon('close')));
      list.append(row);
      if (ref === focus) target = button;
    }
    if (!visible.length) list.append(h('div', { class: 'fl-more' }, 'No matching paths.'));
    if (visible.length > limit) list.append(h('button', { class: 'btn fl-more', onClick: () => {
      const next = visible[limit];
      limit += 100;
      draw(next, true);
    } }, 'Show more · ' + (visible.length - limit) + ' remaining'));
    list.scrollTop = top;
    refresh();
    if (busy && target) restore = target;
    else target?.focus({ preventScroll: !scroll });
  }

  filter.addEventListener('input', () => { limit = 100; list.scrollTop = 0; draw(); });
  choose.addEventListener('click', () => pick());
  find.addEventListener('click', () => run(async () => {
    note('Searching sample folders…');
    const { files, errors } = await library.scan({ signal: abort.signal });
    if (abort.signal.aborted) return;
    if (!library.folders.length) { note('Add folders in the Browser, or choose files here.'); return; }
    match(files.map(({ path }) => ({ filename: path, audio: () => library.audioFile(path) })));
    if (errors.length) note(message.textContent + ' Some folders could not be read.', true);
  }));
  const body = list.closest('.modal');
  body.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = busy ? 'none' : 'copy';
    body.querySelector('.drop')?.classList.remove('drop');
    if (!busy) e.target.closest('.fl-link')?.classList.add('drop');
  });
  body.addEventListener('dragleave', (e) => e.target.closest('.drop')?.classList.remove('drop'));
  body.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation();
    body.querySelector('.drop')?.classList.remove('drop');
    if (!busy) match([...e.dataTransfer.files].filter(isAudioFile).map(source), e.target.closest('.fl-link')?.dataset.ref);
  });
  apply.addEventListener('click', () => run(async () => {
    const ready = await links.ready(app.engine, abort.signal, (i, n, ref) => note(`Reading ${i + 1} of ${n} · ${fileName(ref)}`));
    close(ready);
  }));
  draw();
  filter.focus();
  const ready = await done;
  abort.abort();
  if (!ready) return false;
  for (const [ref, decoded] of ready) samples.set(ref, decoded);
  return true;
}
