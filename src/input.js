import { ScoreLog } from './scorelog.js';
import { inputPitch } from './notescale.js';

/** Live note input shared by the computer keyboard and MIDI devices: plays the selected channel and records. */
export function createInput(app) {
  const { store, engine, transport } = app;
  const scoreLog = new ScoreLog(store);
  const held = new Map(); // source key -> { ch, pitch, voice, source }
  const lead = new WeakMap(); // mono voice -> the key currently sounding
  let midiCapture, sequence = 0;
  const pedals = new Map(); // MIDI port/channel -> released voices waiting for pedal-up

  function noteOn(key, pitch, vel = 0.8, source = 'keyboard') {
    const ch = store.selectedChannel;
    if (!ch) return;
    if (held.has(key)) noteOff(key);
    if (typeof source === 'string' && source.startsWith('midi:') && midiCapture?.(pitch)) return;
    // Keep the original device key as identity even when two keys resolve
    // to one pitch, or the scale changes before the keys are released.
    pitch = inputPitch(app.ui?.noteScale, ch, source, pitch);
    const log = scoreLog.press(ch.id, pitch, vel);
    engine.ensure();
    const voice = engine.playNote(ch, pitch, vel, engine.ctx.currentTime, Infinity);
    // A pedal-held note can overlap a fresh strike of the same key.
    // Its eventual release must not shorten the newer recording.
    const recordKey = pedals.has(source) ? Symbol() : key;
    const h = { ch, pitch, voice, source, order: ++sequence, recordKey, log };
    held.set(key, h);
    if (voice?.legato && ch.params.mono) lead.set(voice, h);
    transport.recordNoteOn(ch, pitch, vel, recordKey);
    app.emit('keyboardNote', { pitch, on: true });
  }

  // Mono legato shares one oscillator bank. Return to the newest key
  // still down, then to a pedal-held note. Neither is a fresh key press.
  function release(h) {
    const v = h.voice;
    if (!v || v.cutAt != null || v.released) return;
    if (lead.has(v)) {
      if (lead.get(v) !== h) return;
      let next;
      for (const n of held.values()) if (n.voice === v) next = n;
      if (!next && pedals.has(h.source)) return; // sustain the pitch that just sounded
      if (!next) {
        for (const queue of pedals.values()) {
          for (const n of queue) if (n.voice === v && (!next || n.order > next.order)) next = n;
        }
      }
      if (next) {
        lead.set(v, next);
        if (next.pitch !== h.pitch) engine.resumeMono(next.ch, v, next.pitch);
        return;
      }
      lead.delete(v);
    }
    v.release(engine.ctx.currentTime);
  }

  function pressed(pitch) {
    for (const n of held.values()) if (n.pitch === pitch) return true;
    return false;
  }

  function finishNote(h) {
    scoreLog.release(h.log);
    transport.recordNoteOff(h.ch, h.pitch, h.recordKey);
  }

  function noteOff(key) {
    const h = held.get(key);
    if (!h) return;
    held.delete(key);
    const pedal = pedals.get(h.source);
    if (pedal) pedal.push(h);
    else finishNote(h);
    if (!pedal || lead.has(h.voice)) release(h);
    if (!pressed(h.pitch)) app.emit('keyboardNote', { pitch: h.pitch, on: false });
  }

  /** Sustain (CC 64) belongs to the device and MIDI channel sending the pedal. */
  function setSustain(on, source = 'keyboard') {
    if (on) {
      if (!pedals.has(source)) pedals.set(source, []);
      return;
    }
    const queue = pedals.get(source);
    pedals.delete(source);
    for (const h of queue ?? []) { finishNote(h); release(h); }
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
  return { noteOn, noteOff, pressed, allOff, setSustain, captureMidi, scoreLog };
}
