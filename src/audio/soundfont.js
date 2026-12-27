import { loopPosition, regionEnvelope } from './voice-envelope.js';

// Plays SoundFont regions with native Web Audio nodes: buffer source -> lowpass -> amp envelope (-> pan).
const dbGain = (db) => Math.pow(10, db / 20);
// SoundFont banks are mastered quiet; bring them up to the level of the built-in synth voices
const SAMPLER_GAIN = 2.4;
const absHz = (cents) => 8.176 * Math.pow(2, cents / 1200);

/**
 * Start one note on a soundfont preset.
 * key: MIDI key to sound, vel: 0..1, dur: seconds (Infinity = held)
 * p: channel params { tune, attack, release, cutoff }
 * exclusive: Map used to choke exclusive classes (hi-hats) per channel
 */
export function playSoundfont(ctx, dest, sf, preset, key, vel, t, dur, p, exclusive, chId, elapsed = 0) {
  const vel127 = Math.max(1, Math.min(127, Math.round(vel * 127)));
  const regions = sf.match(preset, key, vel127);
  if (!regions.length) return null;

  const isDrum = preset.bank === 128;
  const top = ctx.createGain();
  top.connect(dest);
  const velGain = 0.12 + 0.88 * Math.pow(vel, 1.4);
  const parts = [];
  const nodes = [];
  const exclusiveKeys = new Set();
  const blockEnds = new Map();
  const pitchParams = [];
  const stop = (node, time) => {
    if ((blockEnds.get(node) ?? Infinity) <= time) return;
    node.stop(time);
    blockEnds.set(node, time);
  };

  for (const r of regions) {
    const buf = sf.audioBuffer(r);
    const cents = (key - r.rootKey) * r.scale + r.tuneCents + (p.tune || 0) * 100;
    const rate = Math.pow(2, cents / 1200);
    const first = r.bufferStart ?? r.start;
    const loopStart = (r.loopStart - first) / r.rate;
    const loopEnd = Math.min(buf.duration, (r.loopEnd - first) / r.rate);
    const offset = (r.start - first) / r.rate + elapsed * rate;
    const from = r.loop ? loopPosition(offset, loopStart, loopEnd) : offset;
    if (from >= buf.duration) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    if (r.loop) {
      src.loop = true;
      src.loopStart = loopStart;
      src.loopEnd = loopEnd;
    }
    pitchParams.push(src.detune);
    nodes.push(src);

    // --- filter
    const velCents = 2400 * Math.pow(1 - vel, 2);
    const baseCents = Math.min(r.fc, 13500) - velCents;
    let fcHz = Math.min(absHz(baseCents), p.cutoff ?? 20000);
    const needFilter = fcHz < 17500 || r.modEnv.toFc !== 0 || r.mod.toFc !== 0;
    let filter = null;
    let chain = src;
    if (needFilter) {
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = Math.min(r.q, 30);
      fcHz = Math.max(30, Math.min(fcHz, ctx.sampleRate * 0.45));
      filter.frequency.setValueAtTime(fcHz, t);
      chain.connect(filter);
      chain = filter;
    }

    // --- amplitude envelope
    const level = dbGain(-r.attenDb) * velGain * SAMPLER_GAIN;
    const amp = ctx.createGain();
    const attack = Math.max(r.attack + (p.attack || 0), 0.002);
    const sus = level * dbGain(-r.sustainDb);
    const vol = { delay: r.delay, attack, hold: r.hold };
    regionEnvelope(amp.gain, t, elapsed, 0, level, sus, vol, Math.max(r.decay, 0.002) / 11.5);
    chain.connect(amp);
    let tail = amp;
    if (Math.abs(r.pan) > 0.01) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = r.pan;
      amp.connect(pan);
      tail = pan;
    }
    tail.connect(top);

    // --- filter envelope
    if (filter && r.modEnv.toFc !== 0) {
      const me = r.modEnv;
      const f0 = fcHz;
      const peak = Math.max(30, Math.min(fcHz * Math.pow(2, me.toFc / 1200), ctx.sampleRate * 0.45));
      filter.frequency.cancelScheduledValues(t);
      const susF = Math.max(30, f0 * Math.pow(peak / f0, me.sustain));
      regionEnvelope(filter.frequency, t, elapsed, f0, peak, susF,
        { ...me, attack: Math.max(me.attack, 0.002) }, Math.max(me.decay, 0.002) / 4, true);
    }

    // --- LFOs (vibrato / modulation)
    const lfos = [], pitchLfos = [];
    const addLfo = (cfg, target, amount) => {
      if (!amount) return;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = cfg.freq || 8.176;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.setValueAtTime(amount, t + Math.max(0, cfg.delay - elapsed));
      if (target === src.detune) pitchLfos.push(g);
      lfo.connect(g).connect(target);
      lfo.start(t);
      lfos.push(lfo);
      nodes.push(lfo);
    };
    addLfo(r.vib, src.detune, r.vib.toPitch);
    addLfo(r.mod, src.detune, r.mod.toPitch);
    if (filter) addLfo(r.mod, filter.detune, r.mod.toFc);

    src.start(t, from);
    // Ordinary kit hits ignore key-up. A decaying loop still needs a finite
    // end, or every strike occupies a voice long after it falls silent.
    // A sustaining sound effect in a percussion bank *does* need key-up.
    const oneShot = isDrum && (!r.loop || r.sustainDb >= 90);
    const decayEnd = r.delay + attack + r.hold + Math.max(r.decay, 0.002);
    const end = !r.loop ? t + (buf.duration - from) / rate + 0.05 :
      oneShot ? t + Math.max(0, decayEnd - elapsed) + 0.01 : Infinity;
    if (Number.isFinite(end)) {
      if (r.loop) {
        amp.gain.setTargetAtTime(0, end - 0.01, 0.002);
        stop(src, end);
      }
      lfos.forEach((l) => stop(l, end));
    }

    const part = {
      src, amp, lfos, r, end, oneShot,
      release(rt, scale) {
        if (oneShot || rt >= part.end) return;
        amp.gain.cancelAndHoldAtTime(rt);
        const rel = Math.min(Math.max(r.release * scale, 0.012), 8);
        amp.gain.setTargetAtTime(0, rt, rel / 6);
        part.end = Math.min(part.end, rt + rel * 1.6 + 0.05);
        if (r.loopUntilRelease) {
          // AudioBufferSourceNode.loop isn't automatable. Clearing it here
          // would disable looping from the start of a scheduled note.
          // At the first loop exit after key-up, play the remaining PCM once.
          const cycle = (loopEnd - loopStart) / rate;
          const firstExit = t + (loopEnd - from) / rate;
          const exit = firstExit + Math.max(0, Math.ceil((rt - firstExit) / cycle - 1e-9)) * cycle;
          if (exit < part.end) {
            stop(src, exit);
            if (loopEnd < buf.duration) {
              const tail = ctx.createBufferSource();
              tail.buffer = buf;
              tail.playbackRate.value = rate;
              pitchParams.push(tail.detune);
              for (const lfo of pitchLfos) lfo.connect(tail.detune);
              tail.connect(filter ?? amp);
              tail.start(exit, loopEnd);
              stop(tail, part.end);
              nodes.push(tail);
            }
            part.end = Math.min(part.end, exit + (buf.duration - loopEnd) / rate + 0.05);
          }
        }
        stop(src, part.end);
        lfos.forEach((l) => stop(l, part.end));
      },
    };
    parts.push(part);
    if (r.exclusive) exclusiveKeys.add(`${chId}:${r.exclusive}`);
  }

  if (!parts.length) return null;
  const latest = () => Math.max(...parts.map((part) => part.end));
  const voice = { nodes, t0: t, out: top, end: latest(), parts, released: false, pitchParams, blockEnds };
  voice.release = (when) => {
    if (voice.released) return;
    voice.released = true;
    for (const part of parts) part.release(Math.max(when, t + 0.002), p.release ?? 1);
    voice.end = latest();
  };
  voice.kill = (when) => {
    if (voice.end <= when || voice.cutAt <= when) return;
    voice.cutAt = when;
    voice.released = true;
    top.gain.cancelAndHoldAtTime(when);
    if (when <= t) top.gain.setValueAtTime(0, when);
    else top.gain.setTargetAtTime(0, when, 0.004);
    voice.end = Math.min(voice.end, when + 0.04);
    for (const node of nodes) stop(node, voice.end);
  };
  // exclusive classes (e.g. a closed hat chokes an open hat on the same channel)
  for (const k of exclusiveKeys) {
    // A later lane can schedule an earlier strike in the same lookahead.
    // Retain future starts and at most one sounding predecessor.
    const group = exclusive.get(k) ?? [];
    let stale = 0;
    while (stale < group.length && (group[stale].end <= ctx.currentTime ||
      group[stale + 1]?.t0 <= ctx.currentTime)) stale++;
    if (stale) group.splice(0, stale);
    let i = group.length;
    while (i && group[i - 1].t0 > t) i--;
    group[i - 1]?.kill(t);
    if (group[i]) voice.kill(group[i].t0);
    group.splice(i, 0, voice);
    exclusive.set(k, group);
  }
  if (Number.isFinite(dur)) voice.release(t + dur);
  return voice;
}
