import { h } from '../util.js';

let modalCount = 0;
function modal(title, body, buttons, cls = '', onOpen) {
  return new Promise((resolve) => {
    const shade = h('div', { class: 'modal-shade' });
    const previousFocus = document.activeElement;
    const topmost = () => {
      const dialogs = document.querySelectorAll('#overlay-root > .modal-shade');
      return dialogs[dialogs.length - 1] === shade;
    };
    const close = (val) => {
      if (!shade.isConnected) return;
      const restore = topmost();
      shade.remove();
      window.removeEventListener('keydown', onKey, true);
      if (restore && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
      resolve(val);
    };
    const onKey = (e) => {
      if (!topmost()) return;
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); close(null);
      } else if (e.key === 'Tab') {
        const controls = [...box.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
          .filter((el) => !el.disabled && !el.closest('[inert]') && el.tabIndex >= 0 && el.getClientRects().length);
        const index = controls.indexOf(document.activeElement);
        e.preventDefault(); e.stopPropagation();
        if (controls.length) controls[index < 0 ? 0 : (index + (e.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
      }
    };
    const btnEls = buttons.map((b) =>
      h('button', { class: `btn${b.primary ? ' primary' : ''}`, onClick: () => close(b.value()) }, b.label));
    const titleId = `modal-title-${++modalCount}`;
    const box = h('div', { class: `modal${cls ? ` ${cls}` : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('div', { class: 'modal-title', id: titleId }, title),
      h('div', { class: 'modal-body' }, body),
      h('div', { class: 'modal-buttons' }, btnEls));
    // Let the focused control handle Enter and Space, keeping app shortcuts behind the dialog.
    shade.addEventListener('keydown', (e) => e.stopPropagation());
    shade.append(box);
    shade.addEventListener('pointerdown', (e) => { if (e.target === shade) close(null); });
    document.getElementById('overlay-root').append(shade);
    window.addEventListener('keydown', onKey, true);
    box.querySelector('input')?.focus();
    box.querySelector('input')?.select();
    // keyboard users land on the dialog: its field, else its main button
    if (!box.contains(document.activeElement)) (box.querySelector('select') || box.querySelector('.btn.primary') || box.querySelector('.btn'))?.focus();
    onOpen?.(close);
  });
}

export function promptDialog(title, value = '', label = '') {
  const input = h('input', { type: 'text', value });
  const p = modal(title, [label ? h('div', {}, label) : null, input], [
    { label: 'Cancel', value: () => null },
    { label: 'OK', primary: true, value: () => input.value },
  ]);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.closest('.modal').querySelector('.btn.primary').click();
    e.stopPropagation();
  });
  return p;
}

/**
 * A small form. fields: [{ key, label, value, options?: [[value, label], …], min?, max?, step? }] — a select when
 * `options` is given, else a number input. Resolves to { key: value } (numbers stay numbers), or null on cancel.
 */
export function formDialog(title, fields, okLabel = 'Apply', note = '', preview = null) {
  const inputs = new Map();
  const rows = fields.map((f) => {
    const el = f.options
      ? h('select', {}, f.options.map(([v, label]) => h('option', { value: String(v), selected: v === f.value }, label)))
      : h('input', { type: 'number', value: String(f.value), min: f.min, max: f.max, step: f.step ?? 'any' });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !f.options) { e.preventDefault(); el.closest('.modal').querySelector('.btn.primary').click(); }
      e.stopPropagation();
    });
    el.name = f.key;
    inputs.set(f.key, el);
    return h('label', { class: 'form-row' }, h('span', {}, f.label), f.options ? h('span', { class: 'select-field' }, el) : el);
  });
  const read = () => Object.fromEntries(fields.map((f) => {
    const raw = inputs.get(f.key).value;
    if (f.options) return [f.key, typeof f.value === 'number' ? Number(raw) : raw];
    let v = Number(raw);
    if (!raw.trim() || !Number.isFinite(v)) v = f.value;
    if (f.min != null) v = Math.max(f.min, v);
    if (f.max != null) v = Math.min(f.max, v);
    return [f.key, v];
  }));
  const grid = h('div', { class: 'form-grid' }, rows);
  const done = modal(title, [note ? h('div', { class: 'form-note' }, note) : null, grid, preview?.element], [
    { label: 'Cancel', value: () => null },
    { label: okLabel, primary: true, value: read },
  ]);
  if (preview) {
    const apply = grid.closest('.modal').querySelector('.btn.primary');
    const update = () => { apply.disabled = !preview.update(read()); };
    grid.addEventListener('input', update);
    grid.addEventListener('change', update);
    update();
  }
  return done;
}

export function confirmDialog(title, message, okLabel = 'OK') {
  return modal(title, [h('div', { style: { maxWidth: '440px', lineHeight: '1.5', whiteSpace: 'pre-wrap' } }, message)], [
    { label: 'Cancel', value: () => false },
    { label: okLabel, primary: true, value: () => true },
  ]).then((v) => v === true);
}

export function messageDialog(title, message) {
  return modal(title, [h('div', { style: { maxWidth: '420px', lineHeight: '1.5', whiteSpace: 'pre-wrap' } }, message)], [
    { label: 'OK', primary: true, value: () => true },
  ]);
}

/** Dialog with arbitrary content and buttons ([{ label, value, primary }]); resolves to the chosen button's value (null on Escape). */
export function customDialog(title, body, buttons, cls = '') {
  return modal(title, body, buttons.map((b) => ({ ...b, value: () => b.value })), cls);
}

/** A picker supplies its own result controls and inherits modal focus handling. */
export function pickerDialog(title, body, cls) {
  let close;
  const done = modal(title, body, [], cls, (dismiss) => { close = dismiss; });
  return { done, close };
}

/**
 * Modal progress bar. `done` resolves (to null) when the user cancels or presses Escape;
 * `set(fraction, text)` updates the bar (fraction null = indeterminate) and `close()` dismisses it.
 */
export function progressDialog(title, message, cancelLabel = 'Cancel') {
  const text = h('div', { style: { minWidth: '320px' } }, message);
  const fill = h('div', { class: 'progress-fill indeterminate' });
  let close;
  const done = modal(title, [text, h('div', { class: 'progress' }, fill)], [{ label: cancelLabel, value: () => null }], '', (dismiss) => { close = dismiss; });
  return {
    done,
    close: () => close(null),
    set(fraction, msg) {
      fill.classList.toggle('indeterminate', fraction == null);
      fill.style.width = fraction == null ? '' : `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
      if (msg != null) text.textContent = msg;
    },
  };
}

/** One key combo ("Ctrl+Shift+S", "+", "Z S X") as key caps. */
function keyCaps(combo) {
  const parts = combo === '+' ? ['+'] : combo.includes(' ') && !combo.includes('+') ? combo.split(' ') : combo.split('+');
  const joiner = combo.includes('+') && combo !== '+' ? '+' : '';
  return h('span', { class: 'kbd-combo' }, parts.map((k, i) => [i && joiner ? h('span', { class: 'kbd-plus' }, joiner) : null, h('kbd', { class: /click|Drag|Wheel/.test(k) ? 'mouse' : null }, k)]));
}

/** groups: [[title, [[keys, description], …]], …]; keys may list alternatives separated by " / ". */
export function shortcutsDialog(title, groups) {
  const sections = groups.map(([name, rows]) => h('section', { class: 'sc-group' },
    h('div', { class: 'sc-title' }, name),
    rows.map(([keys, desc]) => h('div', { class: 'sc-row' },
      h('span', { class: 'sc-desc' }, desc),
      h('span', { class: 'sc-keys' }, keys.split(' / ').map((k, i) => [i ? h('span', { class: 'sc-or' }, '/') : null, keyCaps(k)]))))));
  return modal(title, [h('div', { class: 'sc-grid' }, sections)], [{ label: 'Close', primary: true, value: () => true }], 'modal-wide');
}
