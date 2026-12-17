// The initial rack and arrangement use the full width of the desktop. As soon as the
// user drags or resizes either one, both return to ordinary floating window placement.
export function workspaceRects(width, height, channels, rackOpen, playlistOpen, collapsed = false, graph = false) {
  const gap = 5;
  const w = width - gap * 2;
  const h = height - gap * 2;
  const rackHeight = collapsed ? 30 : Math.min(
    98 + Math.max(4, channels) * 35 + (graph ? 88 : 0),
    Math.round(h * (graph ? 0.58 : 0.48)), h - gap - 260,
  );
  const top = rackOpen ? rackHeight + gap : 0;
  return {
    rack: { x: gap, y: gap, w, h: playlistOpen ? rackHeight : h },
    playlist: { x: gap, y: top + gap, w, h: h - top },
  };
}

export function installWorkspace({ store, wm }) {
  const rack = wm.get('rack'), playlist = wm.get('playlist');
  let graph = false;
  const layout = () => {
    const automatic = rack.autoPlace && playlist.autoPlace;
    for (const win of [rack, playlist]) win.el.classList.toggle('auto-place', automatic);
    if (wm.tiling || !automatic) return;
    const { clientWidth: w, clientHeight: h } = wm.desktop;
    if (!w || !h) return;
    const rects = workspaceRects(w, h, store.project.channels.length, rack.visible, playlist.visible, rack.collapsed, graph);
    for (const win of [rack, playlist]) {
      const r = rects[win.id];
      win.setRect(r.x, r.y, r.w, r.h);
    }
  };
  wm.on('desktop-resize', layout);
  wm.on('layout-reset', layout);
  wm.on('visibility', (win) => { if (win === rack || win === playlist) layout(); });
  rack.on('collapse', layout);
  rack.on('graph', (show) => { graph = show; layout(); });
  store.on('channels', layout);
  store.on('project', layout);
  layout();
}
