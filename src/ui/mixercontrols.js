import { h, clamp } from '../util.js';
import { GROUPS, GROUP_COLORS, mixerTargets } from '../mixergroups.js';
import { moveInserts, stripId, stripIndex } from '../mixerorder.js';
import { feeds, routeInserts } from '../mixerroutes.js';
import { feedbackSources } from '../audio/routing.js';
import { icon } from './icons.js';
import { showMenu, showMenuBelow } from './menu.js';
import { renameInsert } from './mixerfields.js';
import { mixerRouteItems } from './routemenu.js';
import { showToast } from './toast.js';

const setting = (key, value) => {
  try {
    if (value == null) return localStorage.getItem('openstudio.mixer.' + key) === 'on';
    localStorage.setItem('openstudio.mixer.' + key, value ? 'on' : 'off');
  } catch { /* session settings still work */ }
};

export function mixerControls(app, win, strips, meters, refresh, reveal) {
  const { store, engine } = app;
  const mixer = () => store.project.mixer;
  const active = () => store.project.selected.mixer;
  let selection = new Set([active()]);
  let anchor = active();
  let ids = [], session = store.session;
  let onlyUsed = setting('used'), compact = setting('compact'), hidden = setting('hide-effects');
  const members = (i, alone = false) => mixerTargets(mixer(), i, { selection, alone, groups: false });
  const sources = () => [...selection].filter((i) => i > 0).sort((a, b) => a - b);
  const rename = (i) => renameInsert(store, i, members(i));
  const focus = (i = active()) => strips[i]?.name.focus({ preventScroll: true });

  function syncSelection() {
    if (!selection.has(active())) { selection = new Set([active()]); anchor = active(); }
    ids = [...selection].map((i) => stripId(store.project, i));
    session = store.session;
  }

  function restore(history) {
    if (history && session === store.session && ids.length) selection = new Set(ids.map((id) => stripIndex(store.project, id)));
    else selection = new Set([active()]);
    anchor = active();
    syncSelection();
  }

  function setSelection(i, chosen) {
    selection = chosen;
    store.project.selected.mixer = i;
    syncSelection();
    store.emit('mixerSelection');
  }

  function select(i, e = {}) {
    const toggle = e.ctrlKey || e.metaKey;
    if (i && toggle && active()) {
      const next = new Set(selection);
      if (next.has(i) && next.size > 1) next.delete(i);
      else next.add(i);
      anchor = next.has(i) ? i : [...next].at(-1);
      setSelection(anchor, next);
    } else if (e.shiftKey && i && anchor) {
      const next = new Set(), used = onlyUsed ? store.usedMixerTracks() : null;
      for (let k = Math.min(i, anchor); k <= Math.max(i, anchor); k++)
        if (!used || used.has(k) || k === i || k === anchor) next.add(k);
      setSelection(i, next);
    } else {
      anchor = i;
      if (active() !== i || selection.size !== 1) setSelection(i, new Set([i]));
    }
  }

  // Selecting a fader within a temporary group keeps the rest linked.
  function engage(i) {
    if (!selection.has(i)) select(i);
    else if (i !== active()) setSelection(i, selection);
  }

  function move(i, shift) {
    if (!i || !shift) return;
    if (app.recorder?.capturing || (app.transport?.playing && app.transport.recording)) return showToast('Finish recording before moving an insert.');
    const tracks = members(i);
    if (tracks.some((j) => j + shift < 1 || j + shift >= mixer().length)) return;
    engage(i);
    moveInserts(store, tracks, shift);
    reveal();
    focus();
  }

  function route(to, action, from = sources()) {
    try {
      const result = routeInserts(app, from, to, action);
      if (action === 'sidechain') {
        select(to);
        reveal();
        app.actions.openEffect(to, result.slots[0]);
      }
    } catch (err) { showToast(err.message); }
  }

  function routingItems(to) {
    const from = sources();
    if (!from.length || from.includes(to)) return [];
    const who = from.length === 1 ? '“' + mixer()[from[0]].name + '”' : from.length + ' selected inserts';
    const all = from.every((i) => feeds(mixer()[i], to)), any = from.some((i) => feeds(mixer()[i], to));
    const blocked = feedbackSources(mixer(), to);
    const loop = from.some((i) => blocked.has(i));
    const key = !loop && !mixer()[to].bypass;
    return [
      { label: 'Route ' + who + ' here only', disabled: loop, action: () => route(to, 'only', from) },
      { label: 'Send ' + who + ' here too', disabled: loop || all, action: () => route(to, 'add', from) },
      { label: 'Sidechain ' + who + ' here', disabled: !key, action: () => route(to, 'sidechain', from) },
      ...(any ? [{ label: 'Disconnect ' + who + ' from this track', action: () => route(to, 'remove', from) }] : []),
    ];
  }

  function assign(i, split = false) {
    if (!store.selectedChannel) return;
    if (app.rackSelection.route(split ? 'consecutive' : 'together', i)) select(i);
  }

  function bypass(i, alone = false) {
    const off = !mixer()[i].bypass;
    store.transaction(() => {
      for (const j of members(i, alone)) {
        const m = mixer()[j];
        if (!m.fx.some(Boolean) && !m.bypass) continue;
        if (off) m.bypass = true; else delete m.bypass;
      }
    });
    store.emit('mixer');
  }

  function options(i) {
    const routes = routingItems(i);
    const targets = members(i);
    const group = (n) => {
      store.transaction(() => {
        for (const j of targets) {
          if (n) mixer()[j].group = n;
          else delete mixer()[j].group;
        }
      });
      store.emit('mixer');
    };
    return [
      ...(routes.length ? [...routes, { separator: true }] : []),
      { label: 'Rename and color…', shortcut: 'F2', action: () => rename(i) },
      { label: 'Route selected channels here', disabled: !store.selectedChannel, shortcut: 'Ctrl+L', action: () => assign(i) },
      { label: 'Route one per insert starting here', disabled: !i || !store.selectedChannel, shortcut: 'Ctrl+Shift+L', action: () => assign(i, true) },
      { label: 'Select channels routed here', shortcut: 'Alt+L', action: () => app.rackSelection.routedTo(i) },
      ...(i ? [
        { label: 'Link faders', submenu: [
          { label: 'None', checked: targets.every((j) => !mixer()[j].group), action: () => group(0) },
          ...Array.from({ length: GROUPS }, (_, g) => ({
            label: 'Group ' + (g + 1), swatch: GROUP_COLORS[g],
            checked: targets.every((j) => mixer()[j].group === g + 1), action: () => group(g + 1),
          })),
        ] },
        { label: 'Move left', shortcut: 'Alt+←', disabled: targets.includes(1), action: () => move(i, -1) },
        { label: 'Move right', shortcut: 'Alt+→', disabled: targets.includes(mixer().length - 1), action: () => move(i, 1) },
      ] : []),
      { separator: true },
      { label: 'Reset ' + mixer()[i].name, action: () => { store.resetMixer(i); engine.syncFx(i); store.emit('mixer'); } },
    ];
  }

  function nextTrack(i, dir) {
    const used = onlyUsed && store.usedMixerTracks();
    for (let j = i + dir; j >= 0 && j < mixer().length; j += dir)
      if (!used || used.has(j)) return j;
    return i;
  }

  function navigate(e) {
    // The native wrapper already prevents browser navigation for Alt+←/→.
    // A widget owns an event by stopping propagation, as faders do below.
    if (e.target.tagName === 'INPUT' || e.isComposing) return;
    const i = active(), ctrl = e.ctrlKey || e.metaKey;
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (ctrl && !e.altKey && e.key.toLowerCase() === 'a') {
      const inserts = mixer().map((_, k) => k).slice(1);
      const used = onlyUsed && store.usedMixerTracks();
      const next = new Set(inserts.filter((k) => !used || used.has(k)));
      if (next.size) setSelection(next.has(i) ? i : [...next][0], next);
      focus();
    } else if (ctrl && !e.altKey && e.key.toLowerCase() === 'l') { if (!e.repeat) assign(i, e.shiftKey); }
    else if (e.altKey && !ctrl && e.key.toLowerCase() === 'l') app.rackSelection.routedTo(i);
    else if (e.key === 'F2') rename(i);
    else if (e.key === 'Escape' && selection.size > 1) { select(i); focus(); }
    else if (step && e.altKey && !ctrl) move(i, step);
    else if (e.target.classList.contains('mx-name') && !ctrl && !e.altKey) {
      let to;
      if (step) to = nextTrack(i, step);
      else if (e.key === 'Home') to = 0;
      else if (e.key === 'End') to = nextTrack(mixer().length, -1);
      else if (e.key === 'ArrowDown') { engage(i); strips[i].fader.focus(); }
      else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) showMenuBelow(e.target, options(i));
      else return;
      if (to != null) { select(clamp(to, 0, mixer().length - 1), e); focus(); }
    } else return;
    e.stopPropagation();
    e.preventDefault();
  }
  win.body.addEventListener('keydown', navigate);

  function bind(i, name) {
    name.addEventListener('click', (e) => select(i, e));
    name.addEventListener('dblclick', () => rename(i));
    name.addEventListener('auxclick', (e) => { if (e.button === 1) rename(i); });
    name.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(options(i), e.clientX, e.clientY); });
    name.addEventListener('wheel', (e) => {
      if (!e.shiftKey || !i) return;
      e.preventDefault();
      move(i, Math.sign(e.deltaY || e.deltaX));
    }, { passive: false });
  }

  const pickName = h('span', { class: 'mx-pick-name' });
  const pick = h('button', { class: 'btn mx-pick', 'data-hint': 'Jump to a mixer track' }, pickName, icon('chevronDown'));
  pick.addEventListener('click', () => {
    const names = mixer().map((m) => m.name);
    const jump = (i) => { select(i); reveal(); focus(); };
    const items = [...store.usedMixerTracks()].filter((i) => i > 0 && mixer()[i]).sort((a, b) => a - b)
      .map((i) => ({ label: `${i} · ${names[i]}`, swatch: mixer()[i].color, checked: i === active(), action: () => jump(i) }));
    showMenuBelow(pick, [
      ...(items.length ? [{ label: 'In use', submenu: items }, { separator: true }] : []),
      ...mixerRouteItems(names, active(), jump),
    ]);
  });
  const more = h('button', { class: 'tbtn mx-more', 'aria-label': 'Track options', 'data-hint': 'Track options' }, icon('more'));
  more.addEventListener('click', () => showMenuBelow(more, options(active())));
  function toggle(label, hint, key, initial, set) {
    const b = h('button', { class: 'btn mx-toggle', 'aria-pressed': String(!!initial), 'data-hint': hint }, label);
    b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      setting(key, key === 'hide-effects' ? !on : on);
      set(on);
      refresh();
      meters.scheduleSize();
      reveal();
    });
    return b;
  }
  const used = toggle('Used', 'Show only tracks in use and the selection', 'used', onlyUsed, (v) => { onlyUsed = v; });
  const narrow = toggle('Compact', 'Narrow the strips to see more inserts', 'compact', compact, (v) => { compact = v; });
  const fx = toggle('Rack', 'Show effects and routing for the current track', 'hide-effects', !hidden, (v) => { hidden = !v; });
  const peaks = h('button', { class: 'btn mx-reset-peaks', 'data-hint': 'Reset all peak readings and clip lights', onClick: meters.resetAll }, 'Reset peaks');
  const mix = h('button', { class: 'btn mx-auto-mix', 'data-hint': 'Measure levels and preview a mix', onClick: app.actions.autoMix }, 'Auto Mix…');
  const bar = h('div', { class: 'mx-tools' }, pick, more, used, narrow, h('div', { class: 'tb-flex' }), mix, peaks, fx);

  let text, wasCompact, wasHidden;
  function sync() {
    syncSelection();
    const i = active(), label = selection.size > 1 ? selection.size + ' selected' : (i ? i + ' · ' : '') + mixer()[i].name;
    if (label !== text) { text = label; pickName.textContent = label; }
    if (wasCompact !== compact) { wasCompact = compact; win.body.classList.toggle('compact', !!compact); }
    if (wasHidden !== hidden) { wasHidden = hidden; win.body.classList.toggle('rack-hidden', hidden); }
    const from = sources();
    return { active: i, selection, used: onlyUsed ? store.usedMixerTracks() : null, from };
  }
  return { bar, sync, select, engage, bind, restore, route, routingItems, options, bypass, members, get selection() { return selection; } };
}
