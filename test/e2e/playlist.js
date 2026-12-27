// Use the real WebView for ruler alignment, zoom anchoring and pointer edits.
(async () => {
  const a = window.openstudio, s = a.store;
  const log = [];
  const ok = (name, value) => log.push((value ? 'ok ' : 'FAIL ') + name);
  const near = (a, b) => Math.abs(a - b) <= 1.1;
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const body = a.wm.get('playlist').body;
  const q = (selector) => body.querySelector(selector);
  const root = q('.pr-root'), grid = q('.pr-scroller');
  const key = (key, code, options) => root.dispatchEvent(new KeyboardEvent('keydown', {
    key, code, ...options, bubbles: true, cancelable: true,
  }));
  const app = document.querySelector('#app');
  app.style.width = '960px';
  app.style.height = '600px';
  a.actions.loadDemo();
  await settle();
  const row = () => q('.pl-head').offsetHeight;
  const scale = () => q('.pr-spacer').getBoundingClientRect().width / (96 * 16);
  const width = grid.clientWidth;
  const startHeight = row(), startScale = scale();
  ok('all demo tracks and bars fit at minimum window size',
    startHeight * 4 <= grid.clientHeight && startScale * 128 < width && startScale * 128 > width - 20);
  ok('track labels and canvas share the same origin', near(q('.pl-head').getBoundingClientRect().top, grid.getBoundingClientRect().top));
  a.transport.seek(64);
  await settle();
  const playX = () => q('.pr-playhead').getBoundingClientRect().left + 1 - grid.getBoundingClientRect().left;
  ok('playhead follows the ruler at minimum width', near(playX(), 64 * startScale));
  key('PageUp', 'PageUp');
  ok('zoom keeps the center step in view', scale() > startScale && near(grid.scrollLeft, width * 0.15));
  app.style.width = '1366px';
  app.style.height = '768px';
  await settle();
  ok('manual zoom survives resizing', near(scale() * 128, 1.3 * startScale * 128));
  ok('playhead follows the ruler after resize', near(playX(), 64 * scale() - grid.scrollLeft));
  q('.pl-fit').click();
  ok('fit restores the overview at the new width', !grid.scrollLeft && near(grid.clientWidth - 14, scale() * 128));
  const height = row();
  grid.scrollTop = height * 10;
  const rect = grid.getBoundingClientRect();
  grid.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, altKey: true, clientY: rect.top + height, bubbles: true, cancelable: true }));
  await settle();
  ok('vertical zoom keeps the lane under the cursor', row() > height && near(row() * 11, grid.scrollTop + height));
  ok('headers follow vertical scroll', near(q('[data-track="11"]').getBoundingClientRect().top, rect.top + height));
  q('.pl-fit').click();
  key('a', 'KeyA', { ctrlKey: true });
  key('%', 'Digit5', { shiftKey: true });
  ok('zoom to selection frames all four clips', row() > height && near(scale() * 128, grid.clientWidth - 40));
  key('$', 'Digit4', { shiftKey: true });
  ok('previous zoom restores both dimensions', row() === height && near(scale() * 128, grid.clientWidth - 14));
  key('c', 'KeyC', { ctrlKey: true });
  s.resetToDefault();
  key('v', 'KeyV', { ctrlKey: true });
  ok('clipboard cannot paste unresolved pattern IDs from another project', !s.project.playlist.clips.length);
  return log.join('\n');
})()
