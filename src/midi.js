import { handleCC } from './controllers.js';

/**
 * MIDI input: every connected device plays the selected channel (and records when armed). The devices are opened by the
 * native side (src-tauri/src/midi.rs), as the system webviews have no Web MIDI everywhere.
 */
export async function initMidi(app, api = window.studioAPI) {
  const state = { access: false, enabled: new Map(), error: null, list: [] };
  app.midi = state;
  state.devices = () => state.list.map((d) => ({ id: d.id, name: d.name || 'MIDI device', on: state.enabled.get(d.id) }));
  // keys held on a device that is switched off or unplugged would sound forever: their note-off never gets here
  const releaseDevice = (id) => { for (let ch = 0; ch < 16; ch++) app.input.allOff(`midi:${id}:${ch}`); };
  state.toggle = (id) => {
    state.enabled.set(id, !state.enabled.get(id));
    if (!state.enabled.get(id)) releaseDevice(id);
    app.emit('midi');
  };
  if (!api?.openMidi) { state.error = 'MIDI is not available'; return; }

  const setDevices = (list) => {
    for (const d of state.list) if (!list.some((x) => x.id === d.id)) releaseDevice(d.id);
    state.list = list;
    for (const d of list) if (!state.enabled.has(d.id)) state.enabled.set(d.id, true);
    app.emit('midi');
  };

  const onMessage = (id, [status, a, b]) => {
    if (!state.enabled.get(id) || a == null || b == null) return;
    const cmd = status & 0xf0;
    // a CC that is linked to a control (or being learned) drives that control
    if (cmd === 0xb0 && handleCC(app, status & 0x0f, a, b)) return;
    const source = `midi:${id}:${status & 0x0f}`;
    const key = `${source}:${a}`;
    if (cmd === 0x90 && b > 0) app.input.noteOn(key, a, b / 127, source);
    else if (cmd === 0x80 || (cmd === 0x90 && b === 0)) app.input.noteOff(key);
    else if (cmd === 0xb0 && a === 64) app.input.setSustain(b >= 64, source);
    else if (cmd === 0xb0 && (a === 120 || a === 123)) app.input.allOff(source);
  };

  try {
    const list = await api.openMidi((e) => { if (e.type === 'devices') setDevices(e.devices); else onMessage(e.id, e.data); });
    state.access = true;
    setDevices(list);
  } catch (err) {
    state.error = err.message;
  }
}
