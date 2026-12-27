import { h } from '../util.js';
import { keymap, comboLabel } from '../keymap.js';
import { icon } from './icons.js';
import { comboOf, relativeCombo } from './tiling.js';

/** Record only while the visible Add button owns focus. In particular, never
 * turn the next note played after leaving Settings into a global shortcut. */
export function shortcutRecorder(tiler) {
  let current;
  function cancel() {
    if (!current) return;
    const { button, plus, label } = current;
    current = null;
    keymap.capturing = tiler.capturing = false;
    button.className = 'prefs-chip add';
    button.setAttribute('aria-label', label);
    button.dataset.hint = 'Add a shortcut';
    button.replaceChildren(plus);
  }
  window.addEventListener('blur', cancel);
  window.addEventListener('pointerdown', (e) => {
    if (current && !current.button.contains(e.target)) cancel();
  }, true);

  function add(id, command, windows = false) {
    const label = `Add a key for ${command}`;
    const plus = icon('plus');
    const button = h('button', {
      class: 'prefs-chip add', 'aria-label': label, 'data-hint': 'Add a shortcut', dataset: { bind: id, command },
    }, plus);
    button.addEventListener('click', () => {
      if (current?.button === button) { cancel(); return; }
      cancel();
      button.focus({ preventScroll: true });
      if (document.activeElement !== button) return;
      current = { button, plus, label };
      keymap.capturing = tiler.capturing = true;
      button.className = 'prefs-chip listening';
      button.dataset.hint = 'Click or press Escape to cancel';
      button.setAttribute('aria-label', `Press keys for ${command}, Escape cancels`);
      button.textContent = 'Press keys…  Esc cancels';
    });
    button.addEventListener('blur', () => { if (current?.button === button) cancel(); });
    button.addEventListener('keydown', (e) => {
      if (current?.button !== button) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || e.isComposing) return;
      if (e.key === 'Escape') { cancel(); return; }
      const combo = comboOf(e);
      if (!combo) return;
      cancel();
      if (windows) {
        const bind = relativeCombo(combo, tiler.cfg.mod);
        const list = tiler.cfg.binds[id] || [];
        if (!list.includes(bind)) tiler.setBinds(id, [...list, bind]);
      } else {
        const list = keymap.binds(id);
        if (!list.includes(combo)) keymap.set(id, [...list, combo]);
      }
    });
    return button;
  }

  return { add, cancel };
}

/** Filter mounted rows so typing never removes the search input or its caret. */
export function shortcutFilter() {
  const field = h('input', { type: 'search', spellcheck: false, class: 'prefs-key-search',
    placeholder: 'Find a command or shortcut', 'aria-label': 'Filter shortcuts' });
  const count = h('span', { role: 'status' });
  const el = h('div', { class: 'prefs-key-filter' }, icon('search'), field, count);
  const empty = h('p', { class: 'prefs-note' }, 'No matching shortcuts. Try a command like “save” or a key like “F5”.');
  let sections;
  const normalize = (text) => text.toLowerCase().replace(/\bcmd\b/g, 'ctrl').replace(/\s*\+\s*/g, '+');
  function update() {
    const words = normalize(field.value).trim().split(/\s+/);
    let matches = 0;
    for (const group of sections) {
      let visible = 0;
      for (const { row, text } of group.entries) {
        row.hidden = !words.every((word) => text.includes(word));
        if (!row.hidden) visible++;
      }
      group.section.hidden = !visible;
      matches += visible;
    }
    el.parentElement.querySelector('.prefs-match').hidden = !!field.value.trim();
    count.textContent = matches === 1 ? '1 command' : `${matches} commands`;
    empty.hidden = matches !== 0;
  }
  function attach(body) {
    body.prepend(el);
    el.after(empty);
    sections = [...body.querySelectorAll('.prefs-sec')].map((section) => {
      const title = section.querySelector('.prefs-sec-title').textContent;
      const entries = [...section.querySelectorAll('.prefs-bind')].map((row) => {
        const { bind, command } = row.querySelector('[data-bind]').dataset;
        const combos = keymap.binds(bind);
        return { row, text: normalize([title, command, ...combos, ...combos.map(comboLabel)].join(' ')) };
      });
      return { section, entries };
    });
    update();
  }
  field.addEventListener('input', () => { update(); field.closest('.prefs-body').scrollTop = 0; });
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && field.value) {
      e.preventDefault();
      e.stopPropagation();
      field.value = '';
      update();
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      const first = sections.flatMap((s) => s.entries).find(({ row }) => !row.hidden);
      e.preventDefault();
      e.stopPropagation();
      first?.row.querySelector('[data-bind]').focus();
    }
  });
  return { field, attach };
}
