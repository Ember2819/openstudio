import { h, clamp } from '../util.js';
import { AUTO_COUNT, AUTO_MIB } from '../backupstore.js';
import { pickerDialog, promptDialog, confirmDialog, messageDialog } from './dialog.js';
import { icon } from './icons.js';

const types = { manual: 'Kept', auto: 'Automatic', recovery: 'Recovery' };
const time = (stamp) => new Date(stamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const size = (bytes) => bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB';
let serial = 0;

export function backupDialog(app, api, rows, startup) {
  const id = 'backup-row-' + (++serial) + '-';
  let index = 0, pending = false;
  const title = startup ? 'Recover unsaved work' : 'Project backups';
  const intro = h('div', { class: 'bk-intro' }, startup
    ? 'Open a copy to recover your changes. You can also find them later in File → Project backups.'
    : 'Open a copy to review it. Saving the copy asks for a new file.');
  const status = h('div', { class: 'bk-status', role: 'status' });
  const list = h('div', { class: 'bk-list', role: 'listbox', tabIndex: 0, 'aria-label': title });
  const empty = h('div', { class: 'bk-empty' }, 'No backups yet. Keep a copy of this project or enable automatic history.');
  const path = h('span', { class: 'bk-path' });
  const del = h('button', { class: 'btn bk-delete' }, 'Delete…');
  const later = h('button', { class: 'btn bk-close', onClick: () => close() }, startup ? 'Later' : 'Close');
  const open = h('button', { class: 'btn primary bk-open', onClick: () => close(rows[index]) }, 'Open copy');
  const keep = h('button', { class: 'btn bk-keep' }, icon('plus'), 'Keep backup…');
  const interval = h('select', { 'aria-label': 'Automatic history' },
    api.intervals.map((n) => h('option', { value: String(n), selected: n === api.minutes }, n ? `Every ${n} minutes` : 'Off')));
  const settings = h('div', { class: 'bk-settings' },
    h('label', {}, 'Automatic history', h('span', { class: 'select-field' }, interval)), keep);
  const note = h('div', { class: 'bk-note' },
    `Up to ${AUTO_COUNT} automatic copies or ${AUTO_MIB} MiB on this device. Kept and recovery copies stay until you delete them.`);

  function refreshStatus() {
    status.classList.toggle('error', !!api.error);
    status.textContent = api.error || (api.lastSaved ? 'Recovery updated ' + time(api.lastSaved)
      : 'Crash recovery checks for unsaved work every 30 seconds.');
  }
  function select(next) {
    index = clamp(next, 0, Math.max(0, rows.length - 1));
    const item = rows[index];
    const prev = list.querySelector('[aria-selected=true]');
    prev?.setAttribute('aria-selected', 'false');
    if (item) {
      const el = list.children[index];
      el.setAttribute('aria-selected', 'true');
      list.setAttribute('aria-activedescendant', el.id);
      if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop;
      else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight;
    } else list.removeAttribute('aria-activedescendant');
    path.textContent = path.title = item ? item.filePath || 'Project without a saved file' : '';
    open.disabled = del.disabled = pending || !item;
    keep.disabled = pending;
  }

  function render() {
    list.hidden = !rows.length;
    empty.hidden = !!rows.length;
    list.replaceChildren(...rows.map((r, i) => {
      const name = r.label || r.name;
      const meta = (r.label ? r.name + ' · ' : '') + time(r.time);
      return h('div', {
        id: id + i, class: 'bk-row', role: 'option', 'aria-selected': 'false', dataset: { kind: r.kind },
        onPointerdown: (e) => { e.preventDefault(); list.focus({ preventScroll: true }); select(i); },
        onClick: () => select(i), onDblclick: () => { if (!pending) close(r); },
      }, icon(r.kind === 'recovery' ? 'refresh' : 'file'),
      h('span', { class: 'bk-name' }, h('b', { title: name }, name), h('span', { title: meta }, meta)),
      h('span', { class: 'bk-kind' }, types[r.kind]), h('span', { class: 'bk-size' }, size(r.bytes)));
    }));
    select(index);
    refreshStatus();
  }

  async function update(operation) {
    if (pending) return;
    pending = true;
    select(index);
    try {
      const item = await operation();
      rows = await api.list();
      if (item) index = rows.findIndex((r) => r.key === item.key);
    } catch (err) {
      await messageDialog('Project backups', err.message);
    } finally {
      pending = false;
      render();
      if (list.isConnected) (rows.length ? list : keep).focus({ preventScroll: true });
    }
  }

  keep.addEventListener('click', async () => {
    const session = app.store.session;
    const label = await promptDialog('Keep a backup', '', 'Optional label for “' + app.store.project.name + '”');
    if (label === null) return;
    if (session !== app.store.session) return messageDialog('Project changed', 'Open Project backups again to keep the current project.');
    await update(() => api.keep(label.trim()));
  });
  del.addEventListener('click', async () => {
    const item = rows[index];
    if (item && await confirmDialog('Delete backup?', `Delete the copy of “${item.name}” from ${time(item.time)} on this device? This cannot be undone.`, 'Delete'))
      await update(() => api.remove(item));
  });
  interval.addEventListener('change', () => {
    try { api.setMinutes(Number(interval.value)); }
    catch (err) { interval.value = String(api.minutes); messageDialog('Automatic history', err.message); }
  });
  list.addEventListener('keydown', (e) => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return;
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 };
    if (Object.hasOwn(next, e.key)) select(next[e.key]);
    else if (e.key === 'Enter' && !pending && !e.repeat) close(rows[index]);
    else return;
    e.preventDefault();
  });

  const { done, close } = pickerDialog(title, [
    intro, startup ? null : settings, list, empty, path,
    startup ? null : [status, note],
    h('div', { class: 'modal-buttons' }, startup ? null : del, later, open),
  ], 'backup-dialog' + (startup ? ' recovery' : ''));
  render();
  (rows.length ? list : keep).focus({ preventScroll: true });
  if (!startup) {
    const off = app.on('autosave', refreshStatus);
    done.then(off);
  }
  return done;
}
