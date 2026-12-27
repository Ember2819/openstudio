import { h } from '../util.js';

let id = 0;

// WebKitGTK exposes aria-describedby to AT-SPI even on builds where
// aria-description is ignored. Mount this node beside the control.
export function instructions(control, text = '') {
  const help = h('span', { hidden: true, id: 'studio-instructions-' + ++id }, text);
  control.setAttribute('aria-describedby', help.id);
  return help;
}

/** Only the virtual option belongs in the list. Otherwise AT-SPI also
 * reports the scroller's sizing element as a nameless selectable child. */
export function canvasList(root, grid, option, text) {
  grid.tabIndex = 0;
  grid.setAttribute('role', 'listbox');
  grid.setAttribute('aria-multiselectable', 'true');
  grid.querySelector('.pr-spacer')?.setAttribute('aria-hidden', 'true');
  root.append(instructions(grid, text));
  grid.append(option);
}
