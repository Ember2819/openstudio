// Listen is a temporary monitor. Never latch it if a pointer slips
// outside the window or a keyboard gesture loses focus.
export function holdToListen(button, listen, release, stop) {
  let pointer;
  button.addEventListener('pointerdown', (e) => {
    if (e.button || pointer != null || !listen()) return;
    pointer = e.pointerId;
    button.setPointerCapture(pointer);
  });
  function end(e) {
    if (e?.pointerId != null && e.pointerId !== pointer) return;
    pointer = null;
    release();
  }
  for (const event of ['pointerup', 'lostpointercapture', 'pointercancel', 'blur']) button.addEventListener(event, end);
  function key(e) {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'keyup') end();
    else if (!e.repeat && pointer == null) listen();
  }
  button.addEventListener('keydown', key);
  button.addEventListener('keyup', key);
  function cancel() {
    pointer = null;
    stop();
  }
  function hide() { if (document.hidden) cancel(); }
  window.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', hide);
  return () => {
    window.removeEventListener('blur', cancel);
    document.removeEventListener('visibilitychange', hide);
  };
}
