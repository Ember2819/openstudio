import { playDrum, playSynth, playFm, playOrgan, playPluck, playSfx, playSample, playWavetable, reversed, PARAM_META } from './instruments.js';
import { decodeWave } from './wave-reader.js';
import { pitchRamp } from './portamento.js';
import { MonoQueue } from './mono.js';
import { canResume } from './note-chase.js';
import { selectRenderChannel } from './variation.js';
import { SoundFont } from './sf2.js';
import { clipBlocks, playBlocks } from './clipblocks.js';
import { scheduleClipGain } from './clipgain.js';
import { stretchBuffer } from './stretchbuffer.js';
import { chokePads, padTap, strikePad } from './pad-playback.js';
import { padAudible } from './pads.js';
import { pickZones } from './zones.js';
import { playSoundfont } from './soundfont.js';
import { createEffect, loadEffectWorklets, pendingEffectWorklets, compressorMakeupDb, sampleCeiling, MASTER_CEILING_DB } from './effects.js';
import { faderToGain, channelGain, ROOT_NOTE } from '../util.js';
import { alignLink, defaultLatency, effectLatency, latencyProfile, mixerLatency } from './latency.js';
import { mixerRouting } from './routing.js';
import { stripId, stripIndex } from '../mixerorder.js';
import { MIXER_TRACKS } from '../state.js';

let sharedSoundfont = null;
let soundfontLoading = null;
export const getSoundfont = () => sharedSoundfont;

/** Load the bundled GeneralUser GS bank once (shared between the live and offline engines). */
export function loadSoundfont() {
  if (!soundfontLoading) {
    soundfontLoading = window.studioAPI.readAsset('soundfonts/GeneralUser-GS.sf2').then((buf) => {
      sharedSoundfont = new SoundFont(buf);
      return sharedSoundfont;
    });
  }
  return soundfontLoading;
}

const MAX_VOICES = 160;
const SILENT = Object.freeze([0, 0]);

function fadeVoice(v, when, fade) {
  if (v.cutAt != null && v.cutAt <= when) return;
  v.cutAt = when;
  v.cutEnd = when + fade * 2;
  v.cancelPending?.();
  for (const output of v.outputs ?? [v.out]) {
    try {
      const g = output.gain;
      if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(when);
      else g.cancelScheduledValues(when);
      if (v.t0 >= when) g.setValueAtTime(0, when);
      else g.setTargetAtTime(0, when, fade / 3);
    } catch { /* an already released layer */ }
  }
  for (const n of v.nodes) {
    // A second stop() replaces the first. Never extend a completed block
    // into the next block when a queued loop pass is cut.
    if (v.blockEnds?.get(n) <= v.cutEnd) continue;
    try { n.stop(when + fade * 2); } catch { /* already stopped */ }
  }
  if (v.bendSrc) { try { v.bendSrc.stop(v.cutEnd); } catch { /* stopped */ } }
  v.end = v.cutEnd;
}

/** Several voices that start and stop together (layered sampler zones) as one. */
function layered(parts) {
  const v = {
    nodes: parts.flatMap((p) => p.nodes), out: parts[0].out, outputs: parts.map((p) => p.out), released: false,
    pitchParams: parts.flatMap((p) => p.pitchParams ?? []),
    get end() { return Math.max(...parts.map((p) => p.end)); },
    set end(_) { /* each part keeps its own */ },
    release: (when) => { v.released = true; for (const p of parts) p.release(when); },
  };
  return v;
}

/**
 * Per-note Mod X / Mod Y. Instruments with a cutoff (and resonance) control get those moved (X: up to four octaves
 * either way; Y: up to half the resonance range); the rest get a per-note low-pass when X closes it or Y adds
 * resonance.
 */
export function modParams(ch, mx, my) {
  const meta = PARAM_META[ch.type] || [];
  const cut = meta.find((m) => m.key === 'cutoff');
  const res = meta.find((m) => m.key === 'res');
  const out = {};
  let freq = 20000 * 2 ** (Math.min(0, mx) * 8); // no cutoff control: X only closes a per-note filter
  if (cut || res) {
    const p = { ...ch.params };
    if (cut && mx) p.cutoff = Math.max(cut.min, Math.min(cut.max, (p.cutoff ?? cut.def) * 2 ** (mx * 4)));
    if (res && my) p.res = Math.max(res.min, Math.min(res.max, (p.res ?? res.def) + (my * (res.max - res.min)) / 2));
    if (cut && !res && my > 0) { freq = p.cutoff ?? cut.def; p.cutoff = cut.max; } // the per-note filter takes over
    out.params = p;
  }
  if ((!cut && mx < 0) || (!res && my > 0)) out.filter = { freq: Math.min(20000, freq), q: 0.7 + Math.max(0, my) * 12 };
  return out;
}

// A slot has a linear wet/dry control independent of the effect's preset.
// Keep the direct branch phase-aligned with processors that buffer audio.
function slotBlend(ctx, fx, slot, frames) {
  const input = ctx.createGain(), output = ctx.createGain();
  const dry = ctx.createGain(), wet = ctx.createGain();
  input.connect(fx.input);
  // A held Listen control should isolate the band even at a low slot
  // blend. Keep both automated gain nodes running underneath the audition.
  let sum = output;
  if (fx.audition) {
    sum = ctx.createGain();
    const monitor = ctx.createGain(), audition = fx.audition.bind(fx);
    monitor.gain.value = 0;
    sum.connect(output);
    fx.output.connect(monitor).connect(output);
    fx.audition = (selection) => {
      audition(selection);
      monitor.gain.setTargetAtTime(selection ? 1 : 0, ctx.currentTime, 0.003);
      sum.gain.setTargetAtTime(selection ? 0 : 1, ctx.currentTime, 0.003);
    };
  }
  fx.output.connect(wet).connect(sum);
  alignLink(ctx, null, input, dry, frames);
  dry.connect(sum);
  return { input, output, dry, wet, slot };
}

export class Engine {
  constructor(store, ctx = new AudioContext({ latencyHint: 'interactive' }), plan = null) {
    this.store = store;
    this.ctx = ctx;
    this.offline = typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
    this.plan = plan;
    this.profile = plan?.profile ?? defaultLatency(ctx.sampleRate);
    this.tracks = [];
    this.order = store.project.mixerOrder;
    this.routing = { keys: new Map(), solo: null };
    this.levels = new WeakMap();
    this.session = store.session;
    this.channelNodes = new Map();
    this.voices = new Set();
    this.exclusive = new Map();
    this.padHistory = new WeakMap();
    this.presetCache = new Map();
    this.fxInstances = new Map(); // `${track}:${slot}` -> {type, fx}
    this.sendNodes = new Map(); // `${from}:${to}` -> GainNode
    this.mono = new MonoQueue();
    this.lastNote = new Map(); // separate glide histories for playback, held keys and auditions
    this.stepped = new Map(); // effects that follow the song step by step (volume shaper, delay): slot key -> instance
    this.meterBuf = new Float32Array(512);
    this.clicks = new Set();

    // WebKit can detach a chain when its final source finishes even
    // though a downstream delay still holds the last buffers. A shared
    // zero-valued input keeps the topology stable while tails drain.
    this.silence = ctx.createConstantSource();
    this.silence.offset.value = 0;
    this.silence.start();
    this._buildMaster();
    this.syncAll();
    this.ready = this.offline ? pendingEffectWorklets(ctx) : Promise.all([
      loadEffectWorklets(ctx),
      latencyProfile(ctx.sampleRate).then((profile) => {
        if (this.disposed) return;
        this.profile = profile;
        this.syncAll();
      }),
    ]);

    this.unsubscribe = [
      store.on('project', () => {
        this.resetAutomation();
        if (store.session !== this.session) {
          this.session = store.session;
          this.order = store.project.mixerOrder;
          this.killAll();
          this._releaseEffects();
          this.levels = new WeakMap();
        }
        this.syncAll();
      }),
      store.on('channels', () => this.syncChannels()),
      store.on('pads', () => this.syncChannels()),
      store.on('channelMix', () => this.syncChannels()),
      store.on('mixer', () => this.syncMixer()),
      store.on('channelParams', (id) => this._decodeSampleFor(store.channel(id))),
    ];
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.silence.stop();
    this.silence.disconnect();
    this.resetAutomation();
    this.unsubscribe.forEach((off) => off());
    this._releaseEffects();
  }

  _releaseEffects() {
    for (const inst of this.fxInstances.values()) this._dropFx(inst);
    this.fxInstances.clear();
    this.stepped.clear();
  }

  ensure() {
    if (this.ctx.state !== 'running') this.ctx.resume();
  }

  // ------------------------------------------------------------------ graph
  _newStrip(i) {
    const c = this.ctx;
    const t = {
      index: i,
      source: c.createGain(), // direct channel and playlist signals, separate from incoming sends
      input: c.createGain(),
      pan: c.createStereoPanner(),
      fader: c.createGain(),
      gate: c.createGain(),
      fxNodes: [],
      peak: [0, 0],
    };
    // A stereo source ending can leave just the silent mono keep-alive.
    // If the feed changes channel count, WebKit drops the frames waiting
    // in its compensation delay. Fix the width before that delay as well
    // as before the balance pan, where a mono input would lose 3 dB.
    for (const bus of [t.source, t.input]) {
      bus.channelCount = 2;
      bus.channelCountMode = 'explicit';
    }
    t.pan.connect(t.fader).connect(t.gate);
    // Exports measure the finished buffer. Only live strips need the meter taps.
    if (!this.offline) {
      t.split = c.createChannelSplitter(2);
      t.aL = c.createAnalyser();
      t.aR = c.createAnalyser();
      t.aL.fftSize = t.aR.fftSize = 512;
      t.aL.smoothingTimeConstant = t.aR.smoothingTimeConstant = 0;
      t.gate.connect(t.split);
      t.split.connect(t.aL, 0);
      t.split.connect(t.aR, 1);
    }
    this.silence.connect(t.source);
    t.input.connect(t.pan);
    return t;
  }

  _buildMaster() {
    const t = this._newStrip(0);
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = MASTER_CEILING_DB;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    // the compressor node adds its own makeup gain; take it back out so the master fader means what it says
    const out = this.ctx.createGain();
    const trim = Math.pow(10, -compressorMakeupDb(MASTER_CEILING_DB, 0, 20) / 20);
    const guard = sampleCeiling(this.ctx, MASTER_CEILING_DB, trim);
    t.gate.connect(limiter).connect(guard.input);
    guard.output.connect(out).connect(this.ctx.destination);
    this.limiter = limiter;
    this.limiterOut = out;
    this.tracks[0] = t;
  }

  /**
   * A mixer strip, built on first use. Most projects use only a few inserts, and each strip is ~9
   * nodes (two of them analysers that the browser keeps processing), so strips nobody routes to stay unbuilt —
   * which also makes every offline render (export, agent analysis) start much faster.
   */
  track(i) {
    return this.tracks[i] ?? this._buildTrack(i);
  }

  /**
   * Send the master straight to the output, skipping the final safety limiter. Used by offline measurements to see
   * how hot a mix really is: the limiter flattens the peaks, so a mix that is 6 dB too loud still reads "-1 dB".
   */
  bypassLimiter(on = true) {
    const t = this.tracks[0];
    t.gate.disconnect();
    if (t.split) t.gate.connect(t.split);
    // The output can feed the first pair of a multichannel stem render.
    // Bypassing must preserve that destination and remove the makeup trim.
    if (on) t.gate.connect(this.limiterOut);
    else t.gate.connect(this.limiter);
  }

  /** Consolidated clips will pass through the master strip during playback. */
  bypassMaster() {
    this.preMaster = true;
    const m = this.tracks[0];
    m.input.disconnect();
    m.input.connect(m.pan);
    for (const [param, value] of [[m.pan.pan, 0], [m.fader.gain, 1], [m.gate.gain, 1]]) {
      param.cancelScheduledValues(0);
      param.value = value;
    }
    this.bypassLimiter();
  }

  _buildTrack(i) {
    const t = this._newStrip(i);
    t.direct = this.ctx.createGain();
    t.gate.connect(t.direct);
    this.tracks[i] = t;
    this._rebuildFxChain(i);
    this._applyStrip(i);
    return t;
  }

  /** A strip whose settings are all at their defaults does nothing, so it needs no nodes until something uses it. */
  _stripIdle(i) {
    if (this.plan && !this.tracks[i] && !this.plan.tracks.has(i)) return true;
    const m = this.store.project.mixer[i];
    return !this.tracks[i] && m.vol === 0.8 && m.pan === 0 && !m.mute && !m.solo && m.master !== false && !m.fx.some(Boolean) && !Object.keys(m.sends || {}).length;
  }

  _rebuildFxChain(i) {
    if (this._stripIdle(i)) return;
    if (!this.tracks[i]) { this._buildTrack(i); return; }
    const t = this.tracks[i];
    const m = this.store.project.mixer[i];
    const slots = m.fx;
    t.bypass = !!m.bypass;
    t.input.disconnect();
    for (const n of t.fxNodes) n.output.disconnect();
    t.fxNodes = [];
    let tail = t.input;
    slots.forEach((slot, k) => {
      const key = `${i}:${k}`;
      let inst = this.fxInstances.get(key);
      if (!slot || (this.offline && (!slot.on || t.bypass))) {
        this.stepped.delete(key);
        if (inst) { this._dropFx(inst); this.fxInstances.delete(key); }
        return;
      }
      const frames = effectLatency(slot.type, this.profile);
      if (!inst || inst.type !== slot.type || inst.frames !== frames) {
        if (inst) this._dropFx(inst);
        const identity = stripId(this.store.project, i) + ':' + k;
        const fx = createEffect(this.ctx, slot.type, slot.params, identity, frames);
        const blend = slotBlend(this.ctx, fx, k, frames);
        inst = { type: slot.type, fx, blend, track: i, slot: k, frames, applied: { ...slot.params } };
        this.fxInstances.set(key, inst);
      } else {
        // keep the live effect in step with the project (undo/redo, loading)
        for (const [name, value] of Object.entries(slot.params)) {
          if (inst.applied[name] !== value) { inst.fx.set(name, value); inst.applied[name] = value; }
        }
      }
      inst.fx.calibrate?.(this.profile.feedback, this.store.project.bpm);
      if (!slot.on || t.bypass) {
        if (this.stepped.delete(key)) inst.fx.reset?.();
        return;
      }
      if (inst.fx.onStep) this.stepped.set(key, inst);
      tail.connect(inst.blend.input);
      tail = inst.blend.output;
      t.fxNodes.push(inst.blend);
    });
    tail.connect(t.pan);
  }

  /** Effects use setters rather than AudioParams. Guard pending callbacks by slot identity. */
  automateEffect(target, value, time) {
    const { track, slot, key } = target;
    const effect = this.store.project.mixer[track]?.fx[slot];
    if (!effect) return;
    const apply = () => {
      if (this.store.project.mixer[track]?.fx[slot] === effect) this.setEffectParam(track, slot, key, value);
    };
    if (this.offline) {
      if (!this.fxInstances.has(`${track}:${slot}`)) return;
      if (this.atRenderTime) this.atRenderTime(time, apply); else apply();
      return;
    }
    (this.automatedFx ??= new Map()).set([track, slot, key].join(':'), { target, effect });
    const delay = time - this.ctx.currentTime;
    if (delay <= 0.005) { apply(); return; }
    const timer = setTimeout(() => {
      this.fxTimers.delete(timer);
      apply();
    }, delay * 1000);
    (this.fxTimers ??= new Set()).add(timer);
  }

  /** Restore controls after stopping, seeking or replacing the current playback state. */
  resetAutomation() {
    if (this.fxTimers) {
      for (const timer of this.fxTimers) clearTimeout(timer);
      this.fxTimers.clear();
    }
    if (this.automatedFx) {
      for (const { target: { track, slot, key }, effect } of this.automatedFx.values()) {
        if (this.store.project.mixer[track]?.fx[slot] === effect) this.setEffectParam(track, slot, key, effect.params[key]);
      }
      this.automatedFx.clear();
    }
    if (this.automatedParams) {
      const now = this.ctx.currentTime;
      for (const [param, initial] of this.automatedParams) {
        param.cancelScheduledValues(now);
        // Prefer a manual change made since automation began.
        param.setValueAtTime(this.levels.get(param) ?? initial, now);
      }
      this.automatedParams.clear();
    }
  }

  setEffectParam(track, slot, key, value) {
    const inst = this.fxInstances.get(`${track}:${slot}`);
    if (!inst) return;
    inst.fx.set(key, value);
    inst.applied[key] = value;
    if (key === 'source' && inst.fx.key) this.syncMixer();
  }

  /**
   * Feed a sidechain effect's key input from the mixer track named by its `source` parameter (that track's output,
   * after its fader). Skipped when it would make a loop (the keyed track feeding its own key source).
   */
  _wireKey(inst, want) {
    let frames = 0;
    if (want != null) {
      const to = this.timing[inst.track];
      frames = to.start + (to.slots[inst.slot]?.offset ?? 0) - this.timing[want].end;
    }
    inst.keyLink = alignLink(this.ctx, inst.keyLink, want == null ? null : this.track(want).gate, inst.fx.key, frames);
    inst.keyFrom = want;
  }

  /** Time for a scheduled change at a given point on the signal path. */
  controlDelay(track, slot, output = false) {
    const timing = this.timing?.[track];
    if (!timing) return 0;
    if (slot == null) return timing.end / this.ctx.sampleRate;
    const at = timing.slots[slot];
    return (timing.start + (at?.offset ?? 0) + (output ? at?.frames ?? 0 : 0)) / this.ctx.sampleRate;
  }

  syncTempo() {
    for (const { fx } of this.stepped.values()) fx.calibrate?.(this.profile.feedback, this.store.project.bpm);
  }

  /** Called by the scheduler for every step: tempo-synced effects schedule their envelopes. */
  stepEffects(step, time, stepDur) {
    for (const [key, inst] of this.stepped) {
      if (this.fxInstances.get(key) !== inst) { this.stepped.delete(key); continue; }
      inst.fx.onStep(step, time + this.controlDelay(inst.track, inst.slot), stepDur);
    }
  }

  _dropFx(inst) {
    if (inst.keyLink) this._wireKey(inst, null);
    inst.blend.input.disconnect();
    inst.fx.output.disconnect();
    inst.blend.output.disconnect();
    inst.fx.dispose();
  }

  // Re-index existing nodes before reconciling settings. A running delay,
  // held voice, sidechain or monitor must not jump to the adjacent track.
  _syncOrder() {
    const p = this.store.project;
    if (this.order === p.mixerOrder) return;
    const dest = p.mixer.map((_, i) => stripIndex(p, this.order?.[i] ?? i));
    this.order = p.mixerOrder;
    if (dest.every((to, i) => i === to)) return;
    const tracks = [];
    this.tracks.forEach((t, i) => { t.index = dest[i]; tracks[t.index] = t; });
    this.tracks = tracks;
    this.stepped.clear(); // _rebuildFxChain restores the enabled slots
    const effects = new Map();
    for (const inst of this.fxInstances.values()) {
      inst.track = dest[inst.track];
      if (inst.keyFrom != null) inst.keyFrom = dest[inst.keyFrom];
      effects.set(inst.track + ':' + inst.slot, inst);
    }
    this.fxInstances = effects;
    const sends = new Map();
    for (const [key, send] of this.sendNodes) {
      send.from = dest[send.from];
      sends.set(send.from + ':' + dest[key.split(':')[1]], send);
    }
    this.sendNodes = sends;
    for (const n of this.channelNodes.values()) {
      n.mixer = dest[n.mixer];
      if (!n.routes) continue;
      const routes = new Map();
      for (const route of n.routes.values()) {
        route.mixer = dest[route.mixer];
        routes.set(route.mixer, route);
      }
      n.routes = routes;
    }
  }

  syncAll() {
    this._syncOrder();
    this.routing = this.plan?.routing ?? mixerRouting(this.store.project.mixer);
    this.timing = this.plan?.timing ?? mixerLatency(this.store.project.mixer, this.routing.keys, this.profile);
    for (let i = 0; i < MIXER_TRACKS; i++) this._rebuildFxChain(i);
    if (!this.plan) {
      for (const c of this.store.project.playlist.clips) if (c.type === 'audio') this.ensureSample(c.sampleId);
    }
    this.syncMixer(this.routing, this.timing);
    this.syncChannels();
  }

  syncMixer(routing = mixerRouting(this.store.project.mixer), timing) {
    const mixer = this.store.project.mixer;
    this.routing = routing;
    this.timing = timing ?? mixerLatency(mixer, routing.keys, this.profile, this.plan?.tracks);
    mixer.forEach((m, i) => { if (!this._stripIdle(i)) this._applyStrip(i); });
    this._applyChannelMuting();
    this._syncRouting();
  }

  // A newly connected node must start at its actual level. Fading from unity
  // leaks muted audio into the opening frames and corrupts offline measurements.
  _level(param, value, smooth = 0.01) {
    if (this.levels.get(param) === value) return;
    if (this.offline || !this.levels.has(param)) param.setValueAtTime(value, this.ctx.currentTime);
    else param.setTargetAtTime(value, this.ctx.currentTime, smooth);
    this.levels.set(param, value);
  }

  _applyStrip(i) {
    const t = this.track(i);
    const m = this.store.project.mixer[i];
    const { solo } = this.routing;
    const output = !solo || solo.outputs.has(i);
    const input = !solo || solo.inputs.has(i);
    if (t.bypass !== !!m.bypass) this._rebuildFxChain(i);
    for (const blend of t.fxNodes) {
      const wet = m.fx[blend.slot]?.wet ?? 1;
      this._level(blend.wet.gain, wet);
      this._level(blend.dry.gain, 1 - wet);
    }
    const path = this.timing[i];
    t.feed = alignLink(this.ctx, t.feed, t.source, t.input, path.start);
    if (t.direct) t.main = alignLink(this.ctx, t.main, t.direct, this.tracks[0].input, this.timing[0].start - path.end);
    this._level(t.pan.pan, m.pan);
    this._level(t.fader.gain, faderToGain(m.vol));
    this._level(t.source.gain, input ? 1 : 0);
    this._level(t.gate.gain, !m.mute && (i === 0 || input || output) ? 1 : 0);
    if (t.direct) this._level(t.direct.gain, output && m.master !== false ? 1 : 0);
  }

  _syncRouting() {
    const { keys, solo } = this.routing;
    for (const [key, inst] of this.fxInstances) {
      if (inst.fx.key && inst.keyFrom !== keys.get(key)) this._wireKey(inst, null);
    }
    const want = new Set();
    this.store.project.mixer.forEach((m, i) => {
      if (this.plan && !this.plan.tracks.has(i)) return;
      for (const [dest, level] of Object.entries(m.sends || {})) {
        const key = `${i}:${dest}`;
        want.add(key);
        let entry = this.sendNodes.get(key);
        if (!entry) {
          const node = this.ctx.createGain();
          const gate = this.ctx.createGain();
          this.track(i).gate.connect(gate).connect(node);
          entry = { from: i, node, gate };
          this.sendNodes.set(key, entry);
        }
        const to = Number(dest);
        entry.link = alignLink(this.ctx, entry.link, entry.node, this.track(to).input, this.timing[to].start - this.timing[i].end);
        const live = !solo || solo.outputs.has(i) || solo.inputs.has(Number(dest));
        // Keep solo isolation separate from the automated send amount.
        this._level(entry.gate.gain, live ? 1 : 0);
        this._level(entry.node.gain, faderToGain(level));
      }
    });
    for (const [key, entry] of this.sendNodes) {
      if (want.has(key)) continue;
      this.tracks[entry.from]?.gate.disconnect(entry.gate);
      entry.gate.disconnect();
      alignLink(this.ctx, entry.link, null, null, 0);
      this.sendNodes.delete(key);
    }
    for (const [key, source] of keys) {
      if (this.plan && !this.plan.tracks.has(source)) continue;
      const inst = this.fxInstances.get(key);
      if (inst?.fx.key) this._wireKey(inst, source);
    }
  }

  /** Recreate every effect on a track from scratch (after slots were reordered). */
  resetFx(track) {
    for (let k = 0; k < this.store.project.mixer[track].fx.length; k++) {
      const key = `${track}:${k}`;
      const inst = this.fxInstances.get(key);
      if (inst) this._dropFx(inst);
      this.fxInstances.delete(key);
      this.stepped.delete(key);
    }
    this.syncFx(track);
  }

  /** Rebuild effect chain for one track (after slot add/remove/bypass). */
  syncFx(track) {
    this._rebuildFxChain(track);
    this.syncMixer();
  }

  _channelPath() {
    const n = { gain: this.ctx.createGain(), pan: this.ctx.createStereoPanner(), mixer: -1, mute: this.ctx.createGain() };
    n.gain.connect(n.pan).connect(n.mute);
    return n;
  }

  _channelNode(ch) {
    if (!this.channelNodes.has(ch.id)) this.channelNodes.set(ch.id, this._channelPath());
    return this.channelNodes.get(ch.id);
  }

  _routeChannel(n, ch, mixer) {
    this._level(n.gain.gain, channelGain(ch.vol));
    this._level(n.pan.pan, ch.pan);
    if (n.mixer !== mixer) {
      n.mute.disconnect();
      n.mute.connect(this.track(mixer).source);
      n.mixer = mixer;
    }
  }

  syncChannels() {
    const ids = new Set();
    for (const ch of this.store.project.channels) {
      if (this.plan && !this.plan.channels.has(ch.id)) continue;
      ids.add(ch.id);
      const n = this._channelNode(ch);
      this._routeChannel(n, ch, ch.mixer);
      if (ch.pads || n.routes) {
        // Pads with the same override share the channel's fader, pan,
        // automation and mute state on their way to the chosen insert.
        n.routes ??= new Map();
        const used = new Set();
        for (const { mixer } of ch.pads ?? []) {
          if (mixer == null || mixer === ch.mixer || used.has(mixer)) continue;
          used.add(mixer);
          if (!n.routes.has(mixer)) n.routes.set(mixer, this._channelPath());
          this._routeChannel(n.routes.get(mixer), ch, mixer);
        }
        for (const [i, route] of n.routes) {
          if (used.has(i)) continue;
          route.mute.disconnect();
          n.routes.delete(i);
        }
        for (const [index, tap] of n.taps ?? []) {
          if (ch.pads?.[index]?.layers.length) padTap(this, n, ch, index);
          else { tap.pan.disconnect(); n.taps.delete(index); }
        }
      }
      if (!this.plan) this._decodeSampleFor(ch);
    }
    for (const [id, n] of this.channelNodes) {
      if (ids.has(id)) continue;
      n.mute.disconnect();
      for (const route of n.routes?.values() ?? []) route.mute.disconnect();
      this.channelNodes.delete(id);
    }
    this._applyChannelMuting();
  }

  _applyChannelMuting() {
    const chs = this.store.project.channels;
    const anySolo = chs.some((c) => c.solo);
    for (const ch of chs) {
      const n = this.channelNodes.get(ch.id);
      if (!n) continue;
      const audible = !ch.mute && (!anySolo || ch.solo);
      this._level(n.mute.gain, audible ? 1 : 0, 0.005);
      for (const route of n.routes?.values() ?? []) this._level(route.mute.gain, audible ? 1 : 0, 0.005);
    }
  }

  // ---------------------------------------------------------------- samples
  _decodeSampleFor(ch) {
    if (ch?.type === 'pads') {
      for (const pad of ch.pads) for (const layer of pad.layers) if (layer.sampleId != null) this.ensureSample(layer.sampleId);
    }
    if (ch?.type !== 'sampler') return;
    if (ch.sampleId != null) this.ensureSample(ch.sampleId);
    for (const z of ch.zones ?? []) this.ensureSample(z.sampleId);
  }

  /** Decode before committing a sample import. decodeAudioData detaches its argument. */
  async decodeSample(data) {
    return await decodeWave(this.ctx, data) ?? this.ctx.decodeAudioData(data.slice(0));
  }

  /** Decode a stored sample (once). Resolves to its AudioBuffer. */
  async ensureSample(id) {
    const s = this.store.samples.get(id);
    if (!s) return null;
    if (s.buffer) return s.buffer;
    if (s.decoding) return s.decoding;
    s.decoding = this.decodeSample(s.data).then((buf) => {
      s.buffer = buf;
      s.decoding = null;
      if (this.store.samples.get(id) === s) this.store.emit('sampleReady', id);
      return buf;
    }).catch((err) => {
      console.error('Could not decode sample', s.name, err);
      s.decoding = null;
      return null;
    });
    return s.decoding;
  }

  /** Fill the first block before the transport starts the audio clock. */
  prepareAudio({ buffer, sourceOffset, time, options }) {
    if (buffer.block) {
      const block = clipBlocks(buffer, sourceOffset, time, options.rate, options.rates).next().value;
      if (block) buffer.block(block.index);
    } else if (options.reverse) reversed(this.ctx, buffer);
  }

  /**
   * Play an audio-clip segment into a mixer track. opts: { reverse, pan, fadeIn, fadeOut, into } — fades in seconds of the
   * whole clip, `into` = how far into the clip this segment starts (so a clip started half-way picks up its fade).
   */
  playAudio(buffer, mixer, when, offset, dur, gain = 1, opts = {}) {
    if (offset >= buffer.duration) return null;
    const ctx = this.ctx;
    const rate = opts.rate || 1; // resampling: speed and pitch together
    const length = opts.rates ? dur : Math.min(dur, (buffer.duration - offset) / rate);
    let stream = buffer.block ? buffer : null;
    if (!stream && opts.rates) {
      const data = opts.reverse ? reversed(ctx, buffer) : buffer;
      stream = { block: () => data, count: 1, sampleRate: data.sampleRate, span: data.length, duration: data.duration };
    }
    const parts = stream && clipBlocks(stream, offset, length, rate, opts.rates);
    const piece = parts && parts.next().value;
    if (parts && !piece) return null;
    const first = piece && { piece, buffer: stream.block(piece.index) };
    const t = Math.max(when, ctx.currentTime);
    const g = ctx.createGain();
    scheduleClipGain(g.gain, t, length, gain, opts);
    // Audition through the monitor input so an unrelated solo or a song
    // loop cannot silence the clip editor. The master fader still applies.
    const preview = mixer === 'preview';
    const output = preview ? this.track(0).input : this.track(mixer in this.store.project.mixer ? mixer : 0).source;
    if (opts.pan) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = opts.pan;
      g.connect(panner);
      panner.connect(output);
    } else g.connect(output);
    const end = Math.min(t + length, opts.until ?? Infinity);
    const v = { nodes: [], out: g, t0: t, end: end + 0.02, audio: true, preview, release() {} };
    if (parts) {
      if (end < t + length) v.cutEnd = end;
      playBlocks(this, v, stream, parts, first);
    } else {
      const src = ctx.createBufferSource();
      src.buffer = opts.reverse ? reversed(ctx, buffer) : buffer;
      src.playbackRate.value = rate;
      src.connect(g);
      if (end < t + length) { src.start(t, offset); src.stop(end); }
      else src.start(t, offset, length * rate);
      v.nodes.push(src);
    }
    this.voices.add(v);
    return v;
  }

  /**
   * Stop every audio-clip segment that is still playing at `when` (with a short fade), e.g. where a loop wraps:
   * segments are started for the rest of their clip, so without this the pass that ends keeps playing under the next
   * one. Notes are left to ring out as before.
   */
  cutAudio(when, fade = 0.005) {
    for (const v of this.voices) if (v.audio && !v.preview && v.end > when) fadeVoice(v, when, fade);
  }

  /** A transport wrap should not stack up the previous pass's sustains.
   * Let release tails ring and leave live keyboard or MIDI input alone. */
  cutHeld(when) {
    this.mono?.clear();
    for (const v of this.voices) {
      if (v.clipId == null || v.audio || !(v.noteEnd > when)) continue;
      if (v.t0 >= when || v.sustained) fadeVoice(v, when, 0.005);
    }
  }

  cutPlaylist(ids, when, keepPlaying, channels) {
    this.mono?.cut(this, ids, when, keepPlaying, channels);
    for (const v of this.voices) {
      if (v.end <= when || v.clipId == null) continue;
      const instrumentEdit = v.t0 >= when && channels?.has(v.channelId);
      if (!instrumentEdit && (!ids.has(v.clipId) || (v.t0 < when && keepPlaying?.has(v.clipId)))) continue;
      fadeVoice(v, when, 0.005);
      // A loop cut in the look-ahead window can still be superseded by
      // an earlier mute, stop or edit before the scheduled pass plays.
      if (when <= this.ctx.currentTime) this.voices.delete(v);
    }
  }

  stretchedBuffer(sample, speed, warp, range) {
    return stretchBuffer(sample.buffer, speed, warp, range);
  }

  // ------------------------------------------------------------------ notes
  /**
   * Trigger a note on a channel. `dur` in seconds (Infinity = held, use voice.release).
   * Returns the voice (or null).
   */
  /**
   * `note` (optional) carries per-note properties: `pan` (-1..1), `fine` (cents), `mx` / `my` (FL's Mod X / Mod Y,
   * -1..1: filter cutoff and resonance) and `sl` (a slide note: it bends the notes already sounding on the channel to
   * its pitch over its length instead of playing a note of its own).
   */
  playNote(ch, pitch, vel, when, dur, note = null, elapsed = 0) {
    const node = this._channelNode(ch);
    const live = dur === Infinity;
    const fine = note?.fine ? note.fine / 100 : 0;
    const semis = (this.store.project.masterPitch || 0) + fine;
    const t = Math.max(when, this.ctx.currentTime);
    if (note?.sl) return this._slide(ch, pitch + semis, t, dur, elapsed);
    let dest = node.gain, pad;
    if (ch.type === 'pads') {
      const index = ch.pads.findIndex((p) => p.key === Math.round(pitch));
      pad = ch.pads[index];
      if (!pad?.layers.length || !padAudible(ch.pads, pad)) return null;
      dest = padTap(this, node, ch, index);
    }
    if (note?.pan) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, note.pan));
      p.connect(dest);
      dest = p;
    }
    if (note && (note.mx || note.my)) {
      const mod = modParams(ch, note.mx || 0, note.my || 0);
      if (mod.params) ch = { ...ch, params: mod.params };
      if (mod.filter) {
        const f = this.ctx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = mod.filter.freq;
        f.Q.value = mod.filter.q;
        f.connect(dest);
        dest = f;
      }
    }
    let v = null;
    if (this.offline) selectRenderChannel(this.ctx, pad ? `${ch.id}:${pad.key}` : ch.id);
    if (pad) v = strikePad(this, dest, ch, pad, t, dur, vel, semis);
    else if (ch.type === 'drum') v = playDrum(this.ctx, dest, ch.voice, t, vel, pitch - ROOT_NOTE + semis, ch.params);
    else if (ch.type === 'synth') {
      // portamento and mono / legato (808 glides): the channel remembers its last note
      const p = ch.params;
      const key = live ? `held:${ch.id}` : note?.preview ? `preview:${ch.id}` : ch.id;
      const last = this.lastNote.get(key);
      const abs = pitch + semis;
      // Finite notes have a release scheduled in advance. A released
      // live voice, however, already has an irrevocable source stop.
      if (p.mono && !note?.preview && last?.mono && last.until > t + 0.002 && last.voice.end > t &&
          last.voice.cutAt == null && !(live && last.voice.released)) {
        last.voice.legato(abs, t, dur, p.glide || 0, elapsed);
        last.voice.noteEnd = t + dur;
        last.voice.pitchAbs = abs;
        last.pitch = abs;
        last.until = t + dur;
        return last.voice;
      }
      if (p.mono && last?.voice.end > t && last.voice.cutAt == null) last.voice.cut(t);
      v = playSynth(this.ctx, dest, pitch, t, dur, vel, semis, p, !note?.preview && !elapsed && p.glide > 0 && last ? last.pitch : null, elapsed);
      if (p.mono || p.glide > 0) this.lastNote.set(key, { voice: v, pitch: abs, until: t + dur, mono: p.mono });
      else this.lastNote.delete(key);
    }
    else if (ch.type === 'fm') v = playFm(this.ctx, dest, pitch, t, dur, vel, semis, ch.params, elapsed);
    else if (ch.type === 'organ') v = playOrgan(this.ctx, dest, pitch, t, dur, vel, semis, ch.params, elapsed);
    else if (ch.type === 'pluck') v = playPluck(this.ctx, dest, pitch, t, dur, vel, semis, ch.params, elapsed);
    else if (ch.type === 'wavetable') v = playWavetable(this.ctx, dest, pitch, t, dur, vel, semis, ch.params, elapsed);
    else if (ch.type === 'sfx') v = playSfx(this.ctx, dest, t, dur, vel, pitch - ROOT_NOTE + semis, ch.params);
    else if (ch.type === 'sampler') {
      if (ch.zones?.length) {
        // multi-sample: each zone that covers the key plays its own sample from its own root
        const parts = [];
        for (const z of pickZones(ch.zones, pitch, vel)) {
          const s = this.store.samples.get(z.sampleId);
          if (s?.buffer) { const p = playSample(this.ctx, dest, s.buffer, pitch, t, dur, vel, semis, ch.params, z.root, null, elapsed); if (p) parts.push(p); }
        }
        v = parts.length > 1 ? layered(parts) : parts[0] ?? null;
      } else {
        const s = this.store.samples.get(ch.sampleId);
        if (s?.buffer) v = playSample(this.ctx, dest, s.buffer, pitch, t, dur, vel, semis, ch.params, ch.rootPitch ?? ROOT_NOTE, ch.slices, elapsed);
      }
    } else if (ch.type === 'sf' && sharedSoundfont) {
      const preset = this._preset(ch);
      if (preset) {
        // regions are chosen by whole keys, so fine tuning goes in as cents
        const key = (ch.fixedKey != null ? ch.fixedKey + (pitch - ROOT_NOTE) : pitch) + (semis - fine);
        const params = fine ? { ...ch.params, tune: (ch.params.tune || 0) + fine } : ch.params;
        v = playSoundfont(this.ctx, dest, sharedSoundfont, preset, key, vel, t, dur, params, this.exclusive, ch.id, elapsed);
      }
    }
    if (v) {
      v.channelId = ch.id;
      v.t0 = t;
      if (elapsed) v.elapsed = elapsed;
      v.noteEnd = t + dur;
      if (live || note?.preview) v.manual = true;
      if (live) {
        const release = v.release;
        v.release = (at) => {
          if (v.cutAt != null || v.released) return;
          release(at);
          if (v.released) v.noteEnd = at;
        };
      }
      v.sustained = pad ? !!pad.gate : canResume(ch);
      v.pitchAbs = pitch + semis;
      if (pad) {
        v.padKey = pad.key;
        chokePads(this.voices, v, fadeVoice);
      }
      this.voices.add(v);
      // The offline queue contains future starts. Never silence an
      // earlier note because many strikes are scheduled in a later step.
      if (!this.offline && this.voices.size > MAX_VOICES) this._stealVoices(t);
    }
    return v;
  }

  /** Reuse the held voice without recording a second key press. */
  resumeMono(ch, voice, pitch) {
    if (voice.released) return;
    this.retargetMono(`held:${ch.id}`, voice, pitch + (this.store.project.masterPitch || 0),
      this.ctx.currentTime, ch.params.glide || 0);
  }

  retargetMono(key, voice, pitch, time, glide, end = voice.noteEnd) {
    const last = this.lastNote.get(key);
    if (last?.voice !== voice || voice.cutAt != null) return;
    const t = Math.max(this.ctx.currentTime, time);
    if (t >= end) return;
    if (voice.pitchAbs !== pitch || voice.bend) voice.legato(pitch, t, end - t, glide, t - time);
    else voice.holdUntil(end, t);
    last.pitch = voice.pitchAbs = pitch;
    last.until = voice.noteEnd = end;
  }

  /**
   * A slide note: every voice of the channel sounding at `t` glides by the same interval (so chords keep their shape),
   * taking the most recent one to `target` (absolute pitch) over `dur` seconds. The pitch stays there afterwards.
   */
  _slide(ch, target, t, dur, elapsed = 0) {
    let latest = null;
    const active = [];
    for (const v of this.voices) {
      if (v.manual || v.channelId !== ch.id || !v.pitchParams?.length || v.t0 > t + 1e-4 || v.noteEnd <= t + 1e-4 || v.cutAt <= t) continue;
      const onset = v.t0 - (v.elapsed || 0);
      if (elapsed && onset > t - elapsed + 1e-4) continue;
      active.push(v);
      if (!latest || onset >= latest.t0 - (latest.elapsed || 0)) latest = v;
    }
    if (!latest) return null;
    const delta = target - (latest.pitchAbs + (latest.bend || 0));
    const length = Math.max(0.005, Number.isFinite(dur) ? dur : 0.1);
    for (const v of active) {
      if (!v.bendSrc) {
        const src = this.ctx.createConstantSource();
        v.slideTo = pitchRamp(src.offset, 0, t);
        for (const param of v.pitchParams) src.connect(param);
        src.start(t);
        v.bendSrc = src;
        v.bend = 0;
        const stop = () => { if (Number.isFinite(v.end)) { try { src.stop(v.end + 0.05); } catch { /* stopped */ } } };
        stop();
        const release = v.release;
        v.release = (when) => { release(when); stop(); };
        if (v.kill) { const kill = v.kill; v.kill = (when) => { kill(when); stop(); }; }
      }
      v.bend += delta;
      v.slideTo(v.bend * 100, t, length, elapsed);
    }
    return latest;
  }

  _preset(ch) {
    const key = `${ch.bank}:${ch.program}`;
    let p = this.presetCache.get(key);
    if (!p) {
      p = sharedSoundfont.getPreset(ch.bank, ch.program) || sharedSoundfont.getPreset(ch.bank === 128 ? 128 : 0, ch.bank === 128 ? 0 : ch.program) || sharedSoundfont.getPreset(0, 0);
      this.presetCache.set(key, p);
    }
    return p;
  }

  pruneVoices() {
    const now = this.ctx.currentTime;
    for (const v of this.voices) if (v.end < now || v.cutEnd <= now) this.voices.delete(v);
  }

  _stealVoices(when) {
    this.pruneVoices();
    // A lookahead queue contains audio clips, release tails and future
    // onsets. Only instrument voices overlapping this attack count toward
    // the live pool. Keep scheduled cuts tracked until their fades finish.
    const active = [];
    for (const v of this.voices) {
      if (v.audio || v.t0 > when || v.end <= when || v.cutAt <= when) continue;
      active.push(v);
    }
    if (active.length <= MAX_VOICES) return;
    active.sort((a, b) => Number(a.noteEnd > when) - Number(b.noteEnd > when) || a.t0 - b.t0);
    for (let i = 0; i < active.length - MAX_VOICES; i++) fadeVoice(active[i], when, 0.005);
  }

  /** Short audition used by clicking channels / piano keys. */
  preview(ch, pitch = ROOT_NOTE, vel = 0.8, dur = 0.4) {
    this.ensure();
    return this.playNote(ch, pitch, vel, this.ctx.currentTime, dur, { preview: true });
  }

  /** Cut only this audition, including ungated samples and stacked voices. */
  stopPreview(voice) {
    if (voice && this.voices.has(voice)) fadeVoice(voice, this.ctx.currentTime, 0.012);
  }

  /** Audition an arbitrary channel spec that isn't in the project (browser preview). */
  previewSpec(spec, pitch = ROOT_NOTE) {
    this.ensure();
    const tmp = { id: -1, ...spec };
    if (tmp.type === 'sf' && !sharedSoundfont) return null;
    const node = this._channelNode(tmp);
    node.gain.gain.value = channelGain(0.78);
    if (node.mixer !== 0) { node.mute.disconnect(); node.mute.connect(this.tracks[0].input); node.mixer = 0; }
    node.mute.gain.value = 1;
    const prevSample = this.store.samples.get(tmp.sampleId);
    if (tmp.type === 'sampler' && !prevSample?.buffer) return null;
    return this.playNote(tmp, pitch, 0.8, this.ctx.currentTime, 0.6, { preview: true });
  }

  killAll(fade = 0.03) {
    this.resetAutomation();
    const now = this.ctx.currentTime;
    for (const click of this.clicks) click.stop(now);
    this.clicks.clear();
    this.lastNote.clear();
    this.mono?.clear();
    this.exclusive.clear();
    this.padHistory = new WeakMap();
    for (const inst of this.stepped.values()) inst.fx.reset?.();
    for (const v of this.voices) fadeVoice(v, now, fade);
    this.voices.clear();
  }

  click(when, accent) {
    // Clicks enter after the master effects. Align them to the mix.
    when += this.timing[0].end / this.ctx.sampleRate;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'square';
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(accent ? 0.35 : 0.22, when + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
    o.connect(g).connect(this.tracks[0].gate);
    this.clicks.add(o);
    o.onended = () => { this.clicks.delete(o); o.disconnect(); g.disconnect(); };
    o.start(when);
    o.stop(when + 0.06);
  }

  // ----------------------------------------------------------------- meters
  /** Returns [peakL, peakR] (linear 0..1+) for a mixer track. */
  readLevels(i) {
    const t = this.tracks[i];
    if (!t?.aL) return SILENT;
    const buf = this.meterBuf;
    const peak = (an) => {
      an.getFloatTimeDomainData(buf);
      let m = 0;
      for (let k = 0; k < buf.length; k++) { const a = Math.abs(buf[k]); if (a > m) m = a; }
      return m;
    };
    t.peak[0] = peak(t.aL);
    t.peak[1] = peak(t.aR);
    return t.peak;
  }

  get voiceCount() { this.pruneVoices(); return this.voices.size; }
}
