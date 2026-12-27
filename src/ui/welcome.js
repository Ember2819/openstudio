import { h } from '../util.js';
import { icon } from './icons.js';

const KEY = 'openstudio.welcomed';

// Keep the first project playable. Put the hint next to the pads it describes.
export function createWelcome(app) {
  function maybeShow() {
    try { if (localStorage.getItem(KEY) === '1' || window.studioAPI?.testRun) return; } catch { return; }
    const rack = app.wm.get('rack');
    const footer = rack.body.querySelector('.cr-footer');
    const dismiss = () => {
      tip.remove();
      off();
      rack.emit('welcome', false);
      try { localStorage.setItem(KEY, '1'); } catch { /* storage unavailable */ }
    };
    const off = app.store.on('project', dismiss);
    const tip = h('div', { class: 'welcome-tip' },
      h('span', {}, 'Click a step to add a hit. Right-click to erase.'),
      h('button', { class: 'welcome-demo', onClick: () => { dismiss(); app.actions.openDemo(); } }, 'Open demo project', icon('arrowRight')),
      h('button', { class: 'win-btn', 'data-hint': 'Dismiss tip', onClick: dismiss }, icon('close')));
    footer.append(tip);
    rack.emit('welcome', true);
  }
  return { maybeShow };
}
