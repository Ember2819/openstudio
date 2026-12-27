import { h, faderToGain, fmtDb } from '../util.js';
import { icon } from './icons.js';
import { createKnob } from './knob.js';
import { showMenu } from './menu.js';
import { mixerValue } from './mixerfields.js';
import { mixerSources } from '../mixersources.js';
import { pickTrack } from './trackpicker.js';
import { trackLabel } from '../tracksearch.js';
import { EFFECT_DEFS, effectMenu } from '../audio/effects.js';
import { findEffectPreset } from '../effectpresets.js';
import { saveEffectPreset } from './effectpresets.js';
import { newSlot } from '../mixerroutes.js';
import { feedbackDestinations, mixerRouting } from '../audio/routing.js';
import { showToast } from './toast.js';
import { undoGate } from './mixerlogic.js';

export function mixerRack(app, win, fxPanel, controls) {
  const { store, engine } = app;
  const mixer = () => store.project.mixer;
  // the effect being edited lives in its own window (src/ui/fxwindow.js)
  const openFx = () => app.effectWindow?.current();
  let fxShown = null;
  let expanded = false;
  let fxHooked = false;
  function inputRows(i, inputs) {
    const src = inputs[i];
    const rows = [];
    if (i === app.recorder?.monitorTrack) rows.push({ label: 'Monitored input', kind: 'Live' });
    for (const ch of src.channels) rows.push({ label: ch.name, kind: 'Channel', channel: ch.id });
    for (const { channel, index } of src.pads) {
      if (channel.pads[index].layers.length) rows.push({
        label: channel.name + ' · ' + (index < 16 ? 'A' : 'B') + (index % 16 + 1), kind: 'Pad', channel: channel.id,
      });
    }
    for (const j of src.lanes) rows.push({ label: store.project.playlist.tracks[j].name, kind: 'Track ' + (j + 1), lane: j });
    const receives = i ? src.receives : [...store.usedMixerTracks()].filter((j) => j && mixer()[j]?.master !== false).sort((a, b) => a - b);
    for (const j of receives) rows.push({ label: mixer()[j].name, kind: 'In ' + j, track: j });
    if (src.keys.length) {
      const keys = engine.routing?.keys ?? mixerRouting(mixer()).keys;
      for (const { source, type, slot } of src.keys) {
        const active = keys.get(i + ':' + slot) === source;
        rows.push({ label: mixer()[source].name, kind: (type === 'vocoder' ? 'Mod ' : 'Key ') + (slot + 1), track: source, inactive: !active });
      }
    }
    return rows;
  }

  function fxKey(i, track, rows) {
    const ed = openFx();
    const editing = ed && app.effectWindow.win.visible && ed.track === i ? ed.slot : -1;
    const fx = track.fx.map((f) => f && [f.type, f.on]);
    const sends = Object.keys(track.sends).map((d) => [d, mixer()[d]?.name]);
    return JSON.stringify([i, track.name, track.master, track.bypass, editing, fx, sends, rows]);
  }
  // A moving send or blend stays under the pointer. Only rebuild the rack
  // when the controls themselves or the connections described here change.
  function syncFx(inputs) {
    if (!win.visible) { fxShown = null; return; }
    if (!fxHooked && app.effectWindow?.win) {
      // the effect window opening or closing moves the highlight on the slot being edited
      fxHooked = true;
      app.effectWindow.win.on('show', () => syncFx());
      app.effectWindow.win.on('hide', () => syncFx());
    }
    const i = store.project.selected.mixer;
    const track = mixer()[i];
    const rows = inputRows(i, inputs ?? mixerSources(store.project));
    const key = fxKey(i, track, rows);
    if (fxShown && fxShown.track === track && fxShown.key === key) {
      for (const refresh of fxShown.levels) refresh();
      return;
    }
    const scroll = fxShown?.track === track ? fxPanel.scrollTop : 0;
    fxShown = { track, key, levels: [] };
    renderFx(i, track, rows, fxShown.levels);
    fxPanel.scrollTop = scroll;
  }

  function levelControl(levels, target, label, read, write) {
    const wet = target.kind === 'slotMix';
    const fmt = (v) => wet ? Math.round(v * 100) + '%' : fmtDb(faderToGain(v)) + ' dB';
    const undo = undoGate(store);
    const set = (v) => {
      if (v === read() || !knob.isConnected || read() == null) return;
      undo.commit();
      write(v);
      store.emit('mixer');
    };
    const knob = createKnob({
      value: read(), min: 0, max: 1, def: wet ? 1 : 0.8, size: 21, target, label, fmt,
      onStart: () => undo.arm(), onChange: set,
    });
    const value = h('button', { class: 'mx-level', 'data-hint': label + ' · type a value' });
    value.addEventListener('click', () => {
      const before = read();
      mixerValue(label, before, (v) => {
        if (before !== read() || !knob.isConnected) return showToast('This control changed. Reopen it to set the level.');
        undo.arm();
        set(v);
      }, wet);
    });
    let shown;
    const sync = () => {
      const v = read();
      if (v == null || v === shown) return;
      shown = v;
      knob.setValue(v);
      value.textContent = fmt(v);
      value.setAttribute('aria-label', label + ', ' + fmt(v));
    };
    levels.push(sync);
    sync();
    return [knob, value];
  }

  function renderFx(i, track, rows, levels) {
    const tr = () => mixer()[i];
    const setSlot = (k, type, preset) => {
      if (track !== tr()) return false;
      const current = tr().fx[k];
      if (preset && current && current.type !== type) return false;
      let slot;
      try { slot = preset && current ? current : newSlot(store, i, type); }
      catch (err) { showToast(err.message); return false; }
      store.transaction(() => {
        if (preset) Object.assign(slot.params, preset.params);
        if (slot !== current) store.replaceEffect(i, k, slot);
        engine.syncFx(i);
        store.emit('mixer');
      });
      return true;
    };
    const power = h('button', {
      class: 'mx-chain', 'aria-pressed': String(!!track.bypass), disabled: !track.bypass && !track.fx.some(Boolean),
      'data-hint': 'Bypass all effects without changing individual switches', onClick: () => controls.bypass(i, true),
    }, track.bypass ? 'Bypassed' : 'Bypass');
    const title = trackLabel(i, track.name);
    fxPanel.replaceChildren(h('div', { class: 'mx-fx-title' }, icon('fx'), h('span', { title }, title), power));
    const list = h('div', { class: 'mx-slots' + (track.bypass ? ' bypassed' : '') });
    const firstEmpty = track.fx.findIndex((f) => !f);
    const through = Math.max(2, track.fx.findLastIndex(Boolean) + 1);
    let dragged = null;
    track.fx.forEach((slot, k) => {
      const name = slot ? EFFECT_DEFS[slot.type]?.name ?? slot.type : 'Add effect';
      const led = h('button', { class: `led${slot?.on ? ' on' : ''}`, 'aria-pressed': String(!!slot?.on), 'aria-label': `Enable ${name}`, 'data-hint': 'Enable / bypass effect' });
      led.addEventListener('click', (e) => {
        e.stopPropagation();
        const cur = tr().fx[k];
        if (!cur) return;
        store.checkpoint();
        cur.on = !cur.on;
        engine.syncFx(i);
        store.emit('mixer'); // the effect window's power button follows
      });
      const editing = slot && openFx()?.track === i && openFx()?.slot === k && app.effectWindow.win.visible;
      const button = h('button', {
        class: 'mx-slot-edit', draggable: !!slot, 'aria-label': `Slot ${k + 1}, ${name}`,
        'data-hint': slot ? 'Open effect · drag or use Alt+↑/↓ to swap slots · right-click for options' : 'Add an effect here or drag one from the browser',
      }, h('span', { class: 'mx-slot-number' }, String(k + 1).padStart(2, '0')),
      h('span', { class: 'mx-slot-name' }, slot || k === firstEmpty ? name : ''), !slot && icon('plus'));
      const blend = slot && levelControl(levels, { kind: 'slotMix', track: i, slot: k },
        name + ' · slot mix', () => tr().fx[k]?.wet ?? 1, (v) => { tr().fx[k].wet = v; });
      const row = h('div', {
        class: `mx-slot${slot ? ' filled' : ''}${editing ? ' open' : ''}${k > through ? ' spare' : ''}`,
      }, button, blend, slot && led);
      const swap = (from, to) => {
        if (from === to || !tr().fx[from] || to < 0 || to >= tr().fx.length) return;
        moveSlot(i, from, to - from);
        fxPanel.querySelectorAll('.mx-slot-edit')[to]?.focus({ preventScroll: true });
      };
      if (slot) {
        button.addEventListener('keydown', (e) => {
          if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault(); e.stopPropagation();
          swap(k, k + (e.key === 'ArrowUp' ? -1 : 1));
        });
        button.addEventListener('dragstart', (e) => {
          dragged = k;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/openstudio-slot', String(k));
        });
        button.addEventListener('dragend', () => { dragged = null; });
      }
      row.addEventListener('dragover', (e) => {
        const accepts = slot ? 'text/openstudio-preset-' + slot.type : 'text/openstudio-effect';
        if (dragged === k || (dragged === null && !e.dataTransfer.types.includes(accepts))) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = dragged === null ? 'copy' : 'move';
        row.classList.add('drop');
      });
      row.addEventListener('dragleave', (e) => { if (!row.contains(e.relatedTarget)) row.classList.remove('drop'); });
      row.addEventListener('drop', (e) => {
        row.classList.remove('drop');
        const type = e.dataTransfer.getData('text/openstudio-effect');
        if (dragged !== null) {
          e.preventDefault(); e.stopPropagation();
          swap(dragged, k);
          return;
        }
        if (!Object.hasOwn(EFFECT_DEFS, type)) return;
        const format = 'text/openstudio-preset-' + type;
        const patch = e.dataTransfer.types.includes(format);
        const target = tr().fx[k];
        if (target && (!patch || target.type !== type)) return;
        e.preventDefault(); e.stopPropagation();
        const item = patch && findEffectPreset(app, type, e.dataTransfer.getData(format));
        if (patch && !item) { showToast('This preset has changed. Select it again.'); return; }
        setSlot(k, type, item);
      });
      button.addEventListener('click', () => {
        if (!slot) {
          const r = row.getBoundingClientRect();
          showMenu(effectMenu((type, def) => ({
            label: def.name,
            action: () => { if (setSlot(k, type)) app.actions.openEffect(i, k); syncFx(); },
          })), r.left, r.bottom);
        } else if (editing) app.effectWindow.win.hide();
        else { app.actions.openEffect(i, k); syncFx(); }
      });
      row.addEventListener('contextmenu', (e) => {
        if (e.defaultPrevented) return;
        e.preventDefault();
        showMenu([
          ...(slot ? [
            { label: 'Open editor', action: () => { app.actions.openEffect(i, k); syncFx(); } },
            { label: 'Save preset as…', action: () => {
              const current = tr().fx[k];
              if (current) saveEffectPreset(app, current);
            } },
            { label: 'Remove effect', action: () => { store.checkpoint(); store.replaceEffect(i, k, null); engine.syncFx(i); store.emit('mixer'); } },
            { label: 'Move up', disabled: k === 0, action: () => moveSlot(i, k, -1) },
            { label: 'Move down', disabled: k === track.fx.length - 1, action: () => moveSlot(i, k, 1) },
            { separator: true },
          ] : []),
          { label: slot ? 'Replace with' : 'Add', submenu: effectMenu((type, def) => ({ label: def.name, action: () => setSlot(k, type) })) },
        ], e.clientX, e.clientY);
      });
      list.append(row);
    });
    fxPanel.append(list);
    if (through < track.fx.length - 1) {
      const fold = h('button', { class: 'mx-fold' });
      const show = () => {
        list.classList.toggle('expanded', expanded);
        fold.textContent = expanded ? 'Hide empty slots' : 'Show all 10 slots';
        fold.setAttribute('aria-expanded', String(expanded));
      };
      fold.addEventListener('click', () => { expanded = !expanded; show(); });
      show();
      fxPanel.append(fold);
    }
    fxPanel.append(sendsBlock(i, track, levels), sourcesBlock(rows));
  }

  /** Swap an effect slot with its neighbour (automation targets follow the effect). */
  function moveSlot(i, k, dir) {
    const fx = mixer()[i].fx;
    const j = k + dir;
    if (j < 0 || j >= fx.length) return;
    store.checkpoint();
    store.swapEffectSlots(i, k, j);
    // the engine keys live effects by slot, so rebuild them in their new positions
    fxShown = null;
    engine.resetFx(i);
    const ed = openFx();
    if (ed?.track === i && (ed.slot === k || ed.slot === j)) app.actions.openEffect(i, ed.slot === k ? j : k);
    store.emit('mixer');
  }

  function sendsBlock(i, track, levels) {
    const title = h('div', { class: 'mx-sub' }, i ? 'Outputs' : 'Output');
    const box = h('div', { class: 'mx-sends' }, title);
    if (!i) {
      box.append(h('div', { class: 'mx-send-note' }, 'Stereo out · safety limiter'));
      return box;
    }
    const toMaster = track.master !== false;
    const masterBtn = h('button', {
      class: 'mx-route', 'aria-pressed': String(toMaster), 'aria-label': 'Send to master',
      onClick: () => controls.route(0, toMaster ? 'remove' : 'add', [i]),
    }, toMaster ? 'On' : 'Off');
    const jump = (to) => h('button', {
      class: 'mx-send-name', 'data-hint': 'Select ' + mixer()[to].name, onClick: () => controls.select(to),
    }, icon('arrowRight'), h('span', {}, mixer()[to].name));
    box.append(h('div', { class: 'mx-send' }, jump(0), masterBtn));
    for (const d of Object.keys(track.sends).map(Number)) {
      const name = mixer()[d]?.name;
      const control = levelControl(levels, { kind: 'send', track: i, to: d },
        'Send to ' + name, () => track.sends[d], (v) => { track.sends[d] = v; });
      const remove = h('button', {
        class: 'mx-send-x', 'data-hint': 'Remove this send and its links', 'aria-label': 'Remove send to ' + name,
        onClick: () => controls.route(d, 'remove', [i]),
      }, icon('close'));
      box.append(h('div', { class: 'mx-send' }, jump(d), control, remove));
    }
    if (!toMaster && !Object.keys(track.sends).length) box.append(h('div', { class: 'mx-warning' }, 'No audible output'));
    const add = h('button', { class: 'mx-send-add', 'aria-haspopup': 'dialog' }, icon('plus'), 'Add send');
    add.addEventListener('click', () => {
      const blocked = feedbackDestinations(mixer(), i);
      pickTrack(store, 'Send from ' + trackLabel(i, track.name), {
        monitor: app.recorder?.monitorTrack,
        include: (d) => d > 0 && track.sends[d] == null && !blocked.has(d),
      }, (d) => controls.route(d, 'add', [i]));
    });
    title.append(add);
    return box;
  }

  function sourcesBlock(rows) {
    const input = h('button', { class: 'mx-route mx-set-input', 'data-hint': 'Route recorded audio here and open input settings',
      onClick: () => {
        const rec = app.recorder;
        if (rec.capturing && rec.recordTrack !== store.project.selected.mixer) return showToast('Stop recording to change the input route.');
        rec.setRecordTrack(store.project.selected.mixer);
        app.actions.inputSetup();
      } }, icon('mic'), 'Audio in');
    const box = h('div', { class: 'mx-sources' }, h('div', { class: 'mx-sub' }, 'Inputs · ' + rows.length, input));
    if (!rows.length) box.append(h('div', { class: 'mx-send-note' }, 'No inputs assigned'));
    for (const { kind, label, track, channel, lane, inactive } of rows) {
      const click = track != null ? () => controls.select(track) : channel != null ? () => {
        store.selectChannel(channel);
        app.actions.openChannelSettings(channel);
      } : lane != null ? () => app.wm.get('playlist').show() : null;
      const b = h(click ? 'button' : 'div', {
        class: 'mx-source' + (inactive ? ' inactive' : ''), onClick: click,
        'data-hint': inactive ? 'Key inactive · check effect power or feedback routing' : label,
      }, h('span', {}, inactive ? kind + ' off' : kind), h('b', {}, label), click && icon('chevronRight'));
      box.append(b);
    }
    return box;
  }

  return { syncFx, invalidate() { fxShown = null; } };
}
