import { inputPitch } from './notescale.js';

/** Live note input shared by the computer keyboard and MIDI devices: plays the selected channel and records. */
export function createInput(app) {
  const { store, engine, transport } = app;
  const held = new Map(); // source key -> { ch, pitch, voice, source }
  let midiCapture;
  const pedals = new Map(); // MIDI port/channel -> released voices waiting for pedal-up

  function noteOn(key, pitch, vel = 0.8, source = 'keyboard') {
    const ch = store.selectedChannel;
    if (!ch) return;
    if (held.has(key)) noteOff(key);
    if (typeof source === 'string' && source.startsWith('midi:') && midiCapture?.(pitch)) return;
    // Keep the original device key as identity even when two keys resolve
    // to one pitch, or the scale changes before the keys are released.
    pitch = inputPitch(app.ui?.noteScale, ch, source, pitch);
    engine.ensure();
    const voice = engine.playNote(ch, pitch, vel, engine.ctx.currentTime, Infinity);
    held.set(key, { ch, pitch, voice, source });
    transport.recordNoteOn(ch, pitch, vel, key);
    app.emit('keyboardNote', { pitch, on: true });
  }

  function noteOff(key) {
    const h = held.get(key);
    if (!h) return;
    held.delete(key);
    const pedal = pedals.get(h.source);
    if (pedal) pedal.push(h.voice);
    else h.voice?.release(engine.ctx.currentTime);
    transport.recordNoteOff(h.ch, h.pitch, key);
    if (![...held.values()].some((n) => n.pitch === h.pitch)) app.emit('keyboardNote', { pitch: h.pitch, on: false });
  }

  /** Sustain (CC 64) belongs to the device and MIDI channel sending the pedal. */
  function setSustain(on, source = 'keyboard') {
    if (on) {
      if (!pedals.has(source)) pedals.set(source, []);
      return;
    }
    const now = engine.ctx.currentTime;
    for (const v of pedals.get(source) ?? []) v?.release(now);
    pedals.delete(source);
  }

  function allOff(source) {
    for (const id of pedals.keys()) if (source == null || id === source) setSustain(false, id);
    for (const [key, h] of held) if (source == null || h.source === source) noteOff(key);
  }

  function captureMidi(fn) {
    midiCapture = fn;
    return () => { if (midiCapture === fn) midiCapture = null; };
  }

  store.on('project', () => { midiCapture = null; allOff(); });
  return { noteOn, noteOff, allOff, setSustain, captureMidi };
}
