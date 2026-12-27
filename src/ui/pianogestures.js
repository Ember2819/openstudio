import { pitchDrag } from '../notescale.js';
import { clamp } from '../util.js';
import { noteBounds, MAX_EDIT_NOTES } from '../notetools.js';
import { MAX_STEP } from '../timeline.js';
import { cutNotes, MIN_NOTE_LENGTH, paintPath, paintedNotes, resizeNote, sweptNotes } from '../pianoedit.js';
import { snapFloor, snapRound } from './snap.js';
import { showToast } from './toast.js';

/** A single pointer owns the gesture. Take the history frame immediately
 * before its first mutation, including for a sweep that starts on a rest. */
export function installNoteGestures({ store, win, root, grid, S, stamp, scale, world, pitchAt, snap, notes, noteAt, updateSpacer, emitNotes, invalidate, playPreview }) {
  const pattern = () => store.currentPattern;
  const channel = () => store.selectedChannel;
  const point = (w) => ({ step: w.x / S.px, row: w.y / S.rowH, pitch: pitchAt(w.y) });
  let drag = null, lastGhost = null;
  const checkpoint = () => {
    if (!drag.cp) store.checkpoint();
    drag.cp = true;
  };
  function changed(normalize = false) {
    if (normalize) {
      // Dragging beyond the end and back must not leave an extra empty bar.
      pattern().bars = drag.bars;
      store.normalizePattern(pattern());
      updateSpacer();
    }
    emitNotes();
    invalidate();
  }
  function room(count) {
    if (notes().length + count <= MAX_EDIT_NOTES) return true;
    showToast('This gesture would create over a million notes. Choose a smaller range.');
    return false;
  }
  function sweep(hits) {
    const touched = hits.filter((n) => !drag.done.has(n));
    if (!touched.length) return;
    checkpoint();
    for (const n of touched) {
      drag.done.add(n);
      if (drag.type === 'mute') {
        if (n.m) delete n.m;
        else n.m = true;
      } else S.selection.delete(n);
    }
    if (drag.type === 'erase') pattern().notes[channel().id] = notes().filter((n) => !drag.done.has(n));
    changed();
  }

  function paint(to) {
    let cells;
    try { cells = paintPath(drag.point, to, drag.size, drag.mono); }
    catch (err) { showToast(err.message); drag = null; return; }
    drag.point = to;
    const { additions, removed } = paintedNotes(notes(), cells, drag.pitches, drag.size, S.slide, drag.mono);
    if (!additions.length && !removed.size) return;
    if (!room(additions.length - removed.size)) { drag = null; return; }
    checkpoint();
    const list = notes().filter((n) => !removed.has(n));
    for (const n of removed) S.selection.delete(n);
    for (const n of additions) { list.push(n); S.selection.add(n); }
    pattern().notes[channel().id] = list;
    changed(true);
  }

  function edgeOf(hit, x) {
    if (hit.l * S.px <= 10) return null;
    if ((hit.s + hit.l) * S.px - x <= 5) return 'right';
    if (S.resizeLeft && x - hit.s * S.px <= 5) return 'left';
    return null;
  }

  function ghostAt(w) {
    for (const ch of store.project.channels) {
      if (ch === channel()) continue;
      const n = noteAt(w.x, w.y, pattern().notes[ch.id] || []);
      if (n) return { ch, n };
    }
    return null;
  }

  grid.addEventListener('contextmenu', (e) => e.preventDefault());
  grid.addEventListener('pointerdown', (e) => {
    if (drag || !channel() || ![0, 1, 2, 3].includes(e.button)) return;
    const w = world(e);
    if (w.vx >= grid.clientWidth || w.vy >= grid.clientHeight) return;
    e.preventDefault();
    root.focus({ preventScroll: true });
    const at = point(w);
    let hit = noteAt(w.x, w.y);
    if (!hit && S.ghosts && (S.editGhosts || e.button === 3 || e.button === 2)) {
      const ghost = ghostAt(w);
      if (ghost) {
        const jump = e.button === 3 || (e.button === 2 && lastGhost?.n === ghost.n && e.timeStamp - lastGhost.time < 450);
        if (e.button === 2) lastGhost = { n: ghost.n, time: e.timeStamp };
        if (jump || S.editGhosts && e.button === 0) {
          store.selectChannel(ghost.ch.id);
          hit = ghost.n;
          if (jump) { S.selection = new Set([hit]); invalidate(); return; }
        }
      }
    }
    if (e.button === 3) return;
    grid.setPointerCapture(e.pointerId);
    const begin = (type, args = {}) => {
      drag = { type, id: e.pointerId, cp: false, point: at, bars: pattern().bars, ...args };
    };
    if (e.button === 1) {
      begin('pan', { x: e.clientX, y: e.clientY, left: grid.scrollLeft, top: grid.scrollTop });
      return;
    }
    const tool = e.button === 2 ? 'delete' : e.ctrlKey || e.metaKey ? 'select' : S.tool;
    const sz = e.altKey ? 0 : snap();
    if (tool === 'delete' || tool === 'mute' || (tool === 'drum' && hit)) {
      begin(tool === 'delete' ? 'erase' : 'mute', { done: new Set() });
      if (hit) sweep([hit]);
      return;
    }
    if (tool === 'slice') {
      const from = { pitch: at.pitch, step: snapRound(at.step, sz) };
      S.cut = { from, to: from };
      begin('slice');
      invalidate();
      return;
    }
    if (tool === 'paint' || tool === 'drum') {
      S.selection.clear();
      const size = (tool === 'paint' && S.lastLen || snap() || 1) * (e.altKey ? 0.5 : 1);
      const mono = tool === 'paint' && e.shiftKey;
      const pitches = stamp(mono, tool === 'drum');
      begin('paint', { size, pitches, mono });
      paint(at);
      if (drag?.cp) playPreview(channel(), pitches(at.pitch)[0], 0.78);
      invalidate();
      return;
    }
    if (hit) {
      const selected = S.selection.has(hit);
      if (tool === 'select' && e.shiftKey) {
        if (selected) S.selection.delete(hit); else S.selection.add(hit);
        invalidate();
        return;
      }
      if (!selected && !e.shiftKey) S.selection = new Set([hit]);
      const list = selected ? [...S.selection] : [hit];
      const edge = !e.shiftKey && edgeOf(hit, w.x);
      const orig = list.map((n) => ({ n, p: n.p, s: n.s, l: n.l }));
      if (edge) begin('resize', { orig, primary: hit, left: edge === 'left' });
      else {
        const bounds = noteBounds(list);
        const mapping = pitchDrag(scale(), list, at.pitch, bounds);
        begin('move', { orig, primary: hit, bounds, mapping, lastPitch: at.pitch, clone: e.shiftKey });
        playPreview(channel(), hit.p, hit.v);
      }
      invalidate();
      return;
    }
    if (tool === 'select') {
      if (!e.shiftKey) S.selection.clear();
      begin('band', { base: new Set(S.selection) });
      S.band = { x0: w.x, y0: w.y, x1: w.x, y1: w.y };
      invalidate();
      return;
    }

    const len = S.lastLen ?? (snap() || 1);
    const start = Math.max(0, snapFloor(at.step, sz));
    const pitches = stamp()(at.pitch);
    if (start + len > MAX_STEP || !room(pitches.length)) return;
    begin('resize');
    checkpoint();
    const made = pitches.map((p) => store.addNote(pattern(), channel().id, { p, s: start, l: len, v: 0.78, sl: S.slide }));
    S.selection = new Set(made);
    drag.orig = made.map((n) => ({ n, s: n.s, l: n.l }));
    drag.primary = made[0];
    for (const p of pitches) playPreview(channel(), p, 0.78, true);
    updateSpacer();
    changed();
  });

  function move(at, sz) {
    const { start, end } = drag.bounds;
    const ds = clamp(snapRound(at.step - drag.point.step, sz), -start, MAX_STEP - end);
    const dp = drag.mapping.delta(at.pitch);
    if (ds === (drag.ds ?? 0) && dp === (drag.dp ?? 0)) return;
    if (drag.clone && !room(drag.orig.length)) { drag = null; return; }
    checkpoint();
    if (drag.clone) {
      S.selection.clear();
      for (const o of drag.orig) {
        const copy = { ...o.n };
        if (o.n === drag.primary) drag.primary = copy;
        notes().push(copy);
        o.n = copy;
        S.selection.add(copy);
      }
      drag.clone = false;
    }
    drag.ds = ds;
    drag.dp = dp;
    for (const o of drag.orig) { o.n.s = o.s + ds; o.n.p = drag.mapping.pitch(o.p, dp); }
    if (drag.primary.p !== drag.lastPitch) {
      drag.lastPitch = drag.primary.p;
      playPreview(channel(), drag.primary.p, drag.primary.v);
    }
    changed(true);
  }
  function resize(at, sz) {
    const delta = snapRound(at.step - drag.point.step, sz);
    let modified = false;
    for (const o of drag.orig) {
      const { s, l } = resizeNote(o, delta, drag.left, sz || MIN_NOTE_LENGTH);
      if (s === o.n.s && l === o.n.l) continue;
      checkpoint();
      o.n.s = s;
      o.n.l = l;
      modified = true;
    }
    if (modified) { S.lastLen = drag.primary.l; changed(true); }
  }

  grid.addEventListener('pointerleave', () => { S.pointer = null; });
  grid.addEventListener('pointermove', (e) => {
    const w = world(e);
    S.pointer = { x: w.vx, y: w.vy };
    if (!drag) {
      const hit = noteAt(w.x, w.y);
      const edit = S.tool === 'draw' || S.tool === 'select';
      grid.style.cursor = hit && edit ? (edgeOf(hit, w.x) ? 'ew-resize' : 'grab') : 'crosshair';
      return;
    }
    if (drag.id !== e.pointerId) return;
    const at = point(w);
    const sz = e.altKey ? 0 : snap();
    if (drag.type === 'move') move(at, sz);
    else if (drag.type === 'resize') resize(at, sz);
    else if (drag.type === 'pan') {
      grid.scrollLeft = drag.left + drag.x - e.clientX;
      grid.scrollTop = drag.top + drag.y - e.clientY;
    } else if (drag.type === 'paint') paint(at);
    else if (drag.type === 'slice') S.cut.to = { pitch: at.pitch, step: snapRound(at.step, sz) };
    else if (drag.type === 'band') {
      S.band.x1 = w.x; S.band.y1 = w.y;
      const x0 = Math.min(S.band.x0, w.x) / S.px, x1 = Math.max(S.band.x0, w.x) / S.px;
      const p1 = pitchAt(Math.min(S.band.y0, w.y)), p0 = pitchAt(Math.max(S.band.y0, w.y));
      S.selection = new Set(drag.base);
      for (const n of notes()) if (n.s < x1 && n.s + n.l > x0 && n.p >= p0 && n.p <= p1) S.selection.add(n);
    } else if (drag.type === 'erase' || drag.type === 'mute') {
      sweep(sweptNotes(notes(), drag.point, at));
      drag.point = at;
    }
    invalidate();
  });

  function cancel() {
    if (!drag) return;
    drag = null;
    S.band = S.cut = null;
    invalidate();
  }
  grid.addEventListener('pointerup', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    if (drag.type === 'slice') {
      let tails;
      try { tails = cutNotes(notes(), S.cut.from, S.cut.to, checkpoint); }
      catch (err) { showToast(err.message); cancel(); return; }
      if (tails.length) {
        for (const n of tails) notes().push(n);
        S.selection = new Set(tails);
        changed();
      }
    }
    if (drag.clone) {
      if (S.selection.has(drag.primary)) S.selection.delete(drag.primary);
      else S.selection.add(drag.primary);
    }
    cancel();
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    grid.addEventListener(type, (e) => { if (e.pointerId === drag?.id) cancel(); });
  }
  for (const type of ['project', 'selection', 'patterns']) store.on(type, cancel);
  window.addEventListener('blur', cancel);
  win.on('hide', cancel);
}
