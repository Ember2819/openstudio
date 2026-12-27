import { clamp } from '../util.js';
import { atZone, dragZone } from '../zoneedit.js';

export function zoneGestures(canvas, map, { read, reveal, select, preview, change, point, play, zoom }) {
  let drag, audition;
  const hover = (p) => {
    map.point(p);
    point(p);
    canvas.style.cursor = p.keyboard ? 'pointer' : !p.handle ? (p.hit < 0 ? 'crosshair' : 'pointer')
      : p.handle === 'move' ? 'move' : p.handle + '-resize';
  };
  const move = (e) => {
    const p = map.position(e);
    hover(p);
    if (audition?.id === e.pointerId && p.key !== audition.key) {
      audition.key = p.key;
      play(p);
    }
    if (drag?.id !== e.pointerId) return;
    const dx = p.px - drag.px, dy = p.py - drag.py;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    let keys = Math.round(dx / drag.step), velocity = Math.round(-dy * 128 / drag.base);
    if (e.shiftKey) {
      if (Math.abs(dx) > Math.abs(dy)) velocity = 0;
      else keys = 0;
    }
    drag.next = dragZone(drag.z, drag.handle, keys, velocity);
    preview(drag.next);
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || audition) return;
    const p = map.position(e);
    hover(p);
    canvas.focus({ preventScroll: true });
    if (p.keyboard || p.hit < 0) {
      audition = { id: e.pointerId, key: p.key };
      play(p);
    } else {
      const { zones, index } = read();
      select(p.hit);
      drag = { ...p, handle: p.handle || 'move', id: e.pointerId, z: zones[p.hit], cycle: index === p.hit };
    }
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', (e) => {
    if (audition?.id === e.pointerId) audition = null;
    if (drag?.id !== e.pointerId) return;
    move(e);
    const d = drag;
    drag = null;
    if (d.next) change(d.next);
    else if (d.cycle) select(atZone(read().zones, d.key, d.velocity, d.hit, true));
  });
  function cancel(e) {
    if (audition?.id === e.pointerId) audition = null;
    if (drag?.id !== e.pointerId) return;
    drag = null;
    preview(null);
  }
  canvas.addEventListener('pointercancel', cancel);
  canvas.addEventListener('lostpointercapture', cancel);
  canvas.addEventListener('pointerleave', () => { if (!drag) map.point(null); });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (drag) return;
    const p = map.position(e);
    if (p.keyboard) change({ ...read().selected, root: p.key });
    else if (p.hit >= 0) select(p.hit);
  });
  canvas.addEventListener('wheel', (e) => {
    if (drag || audition) return;
    if (e.ctrlKey || e.metaKey) zoom(e.deltaY < 0 ? 1 : -1, map.position(e).key);
    else if (map.count < 128) map.pan(5 * Math.sign(e.deltaX || e.deltaY));
    else return;
    e.preventDefault();
  }, { passive: false });

  canvas.addEventListener('keydown', (e) => {
    if (drag || audition || e.ctrlKey || e.metaKey || e.altKey) return;
    const { cursor, selected } = read();
    let { key, velocity } = cursor;
    switch (e.key) {
      case 'ArrowRight': key += e.shiftKey ? 12 : 1; break;
      case 'ArrowLeft': key -= e.shiftKey ? 12 : 1; break;
      case 'ArrowUp': velocity += e.shiftKey ? 10 : 1; break;
      case 'ArrowDown': velocity -= e.shiftKey ? 10 : 1; break;
      case 'Home': key = 0; break;
      case 'End': key = 127; break;
      case 'r': case 'R': change({ ...selected, root: key }); break;
      case 'Enter': case ' ': play(cursor); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    key = clamp(key, 0, 127);
    velocity = clamp(velocity, 1, 127);
    reveal(key);
    point({ key, velocity });
    map.point({ key, velocity });
  });
}
