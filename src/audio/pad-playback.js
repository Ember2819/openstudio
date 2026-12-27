import { playDrum, playSample, defaultParams } from './instruments.js';
import { padLayers, padAudible } from './pads.js';
import { voiceRandom } from './variation.js';
import { ROOT_NOTE } from '../util.js';

const drumParams = defaultParams('drum');

/** A tap exists only after a pad first sounds. Updating it also affects long
 * samples that were already playing when the user moved or muted the pad. */
export function padTap(engine, node, ch, index) {
  const pad = ch.pads[index];
  node.taps ??= new Map();
  let tap = node.taps.get(index);
  if (!tap) {
    tap = { gain: engine.ctx.createGain(), pan: engine.ctx.createStereoPanner() };
    tap.gain.connect(tap.pan);
    node.taps.set(index, tap);
  }
  const target = node.routes?.get(pad.mixer) ?? node;
  if (target !== tap.target) {
    tap.pan.disconnect();
    tap.pan.connect(target.gain);
    tap.target = target;
  }
  engine._level(tap.gain.gain, padAudible(ch.pads, pad) ? pad.gain : 0, 0.004);
  engine._level(tap.pan.pan, pad.pan);
  return tap.gain;
}

/** One gain stage per strike controls every layer, including the separate
 * attack noise in synthesized drums. A cut or a key-up releases them together. */
export function strikePad(engine, dest, ch, pad, time, dur, velocity, semis) {
  const { ctx, store } = engine;
  const layers = padLayers(pad, velocity, engine.padHistory, voiceRandom(ctx));
  if (!layers.length) return null;
  const p = ch.params;
  const out = ctx.createGain();
  out.gain.value = p.velocity ? velocity : 1;
  out.connect(dest);
  let input = out;
  if (p.cutoff < 19500) {
    input = ctx.createBiquadFilter();
    input.type = 'lowpass';
    input.frequency.value = p.cutoff;
    input.connect(out);
  }
  const nodes = [], pitchParams = [];
  let end = time;
  for (const layer of layers) {
    const buffer = layer.sampleId != null && store.samples.get(layer.sampleId)?.buffer;
    if (!buffer && !layer.voice) continue;
    const gain = ctx.createGain();
    gain.gain.value = layer.gain;
    if (layer.pan) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = layer.pan;
      gain.connect(pan).connect(input);
    } else gain.connect(input);
    const shift = semis + p.pitch + pad.tune + layer.tune;
    const part = layer.voice
      ? playDrum(ctx, gain, layer.voice, time, 1, shift, drumParams)
      : playSample(ctx, gain, buffer, ROOT_NOTE, time, Infinity, 1, shift, {
        attack: p.attack, cutoff: 20000, start: layer.start, end: layer.end, reverse: layer.reverse,
      });
    if (!part) continue;
    nodes.push(...part.nodes);
    if (part.pitchParams) pitchParams.push(...part.pitchParams);
    end = Math.max(end, part.end);
  }
  if (!nodes.length) return null;
  const voice = {
    nodes, out, pitchParams, end, cutGroup: pad.cut, cutBy: pad.cutBy,
    release(when) {
      if (!pad.gate || voice.released || voice.cutAt != null || when >= voice.end) return;
      voice.released = true;
      const start = Math.max(time + 0.001, when);
      out.gain.setTargetAtTime(0, start, p.release / 3);
      const stop = start + 2 * p.release;
      if (stop < voice.end) {
        for (const node of nodes) node.stop(stop);
        voice.end = stop;
      }
    },
  };
  if (Number.isFinite(dur)) voice.release(time + dur);
  return voice;
}

/** Clips on different playlist lanes need not arrive in onset order.
 * Compare both directions so the later strike always chokes the earlier one. */
export function chokePads(voices, voice, fade) {
  if (!voice.cutGroup && !voice.cutBy) return;
  for (const other of voices) {
    if (other.channelId !== voice.channelId) continue;
    const [earlier, later] = other.t0 <= voice.t0 ? [other, voice] : [voice, other];
    if (later.cutGroup && earlier.cutBy === later.cutGroup && earlier.end > later.t0) {
      fade(earlier, later.t0, 0.004);
    }
  }
}
