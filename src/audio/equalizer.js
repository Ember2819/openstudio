// The shape, frequency and bandwidth of each band are independent. Q is
// linear throughout the editor, including high/low cuts where Web Audio's
// native BiquadFilterNode expects a resonance value in decibels.
export const EQ_TYPES = {
  peaking: 'Bell', lowshelf: 'Low shelf', highshelf: 'High shelf',
  highpass: 'Low cut', lowpass: 'High cut', bandpass: 'Band pass', notch: 'Notch',
};
export const EQ_SLOPES = ['12 dB/oct', '24 dB/oct', '36 dB/oct', '48 dB/oct'];
export const PEQ_BANDS = [63, 125, 250, 630, 1500, 3500, 8000].map((f, i) => ({
  f, type: i === 0 ? 'lowshelf' : i === 6 ? 'highshelf' : 'peaking',
  q: i === 0 || i === 6 ? Math.SQRT1_2 : 1,
}));
export const isCut = (type) => type === 'highpass' || type === 'lowpass';
export const hasGain = (type) => type === 'peaking' || type === 'lowshelf' || type === 'highshelf';

const legacyTypes = ['highpass', 'lowshelf', 'peaking', 'peaking', 'peaking', 'highshelf', 'lowpass'];
const legacyFreq = [20, 90, 250, 1000, 3500, 8000, 20000];

/** Upgrade fixed-band projects once. Their cut Q values were sent to the
 * native node in dB. Its shelves always used a fixed Butterworth slope. */
export function upgradeEq(params) {
  if (PEQ_BANDS.some((_, i) => params['type' + (i + 1)] != null)) return false;
  legacyTypes.forEach((type, i) => {
    const n = i + 1;
    params['type' + n] = type;
    if (!Number.isFinite(params['f' + n])) params['f' + n] = legacyFreq[i];
    if (isCut(type)) {
      const old = params['q' + n];
      params['q' + n] = 10 ** ((Number.isFinite(old) ? Math.max(0.1, Math.min(18, old)) : 0.71) / 20);
    } else if (type !== 'peaking') params['q' + n] = Math.SQRT1_2;
  });
  return true;
}

// Preserve the transfer law on existing clips and MIDI mappings. Converting
// just the endpoints breaks bends, split segments, and even a linear ramp.
export const cutScale = {
  min: 10 ** (0.1 / 20), max: 10 ** (18 / 20), scale: 'cutDb',
};
export const fromCutPosition = (y) => 10 ** (0.1 * 180 ** y / 20);
export const toCutPosition = (q) => Math.log(200 * Math.log10(q)) / Math.log(180);

const db = (v) => 20 * Math.log10(Math.max(1e-6, v));
const limit = (hz, rate) => Math.min(rate * 0.4999, hz);

/** Butterworth poles at the selected order. Scale the final section's
 * resonance alone so changing slope doesn't multiply the resonant boost. */
export function cutQ(q, index, count) {
  const base = 0.5 / Math.cos(Math.PI * (2 * index + 1) / (4 * count));
  return index === count - 1 ? base * q * Math.SQRT2 : base;
}

function filters(ctx, input, output, type, count) {
  const nodes = Array.from({ length: count }, () => ctx.createBiquadFilter());
  let last = input;
  for (const filter of nodes) { filter.type = type; last.connect(filter); last = filter; }
  last.connect(output);
  return {
    update(f, q, gain) {
      nodes.forEach((filter, i) => {
        filter.frequency.value = f;
        filter.Q.value = isCut(type) ? db(cutQ(q, i, count)) : q;
        if (type === 'peaking') filter.gain.value = gain;
      });
    },
    response(freqs, total, mag, phase) {
      for (const filter of nodes) {
        filter.getFrequencyResponse(freqs, mag, phase);
        for (let i = 0; i < total.length; i++) total[i] += db(mag[i]);
      }
    },
    disconnect() { for (const filter of nodes) filter.disconnect(); },
  };
}

/** Native shelves ignore Q. A low shelf with linear gain A² has response
 * (s² + A·s/Q + A²) / (s² + s/Q + 1) around its shifted pole frequency.
 * This is a dry path plus (A−1) times a band pass and (A²−1) times a low
 * pass. A high shelf uses a high pass instead. All paths remain tunable
 * during automation without replacing a filter or resetting its history. */
function shelf(ctx, input, output, type) {
  const high = type === 'highshelf';
  const pass = ctx.createBiquadFilter(), band = ctx.createBiquadFilter();
  const edge = ctx.createGain(), middle = ctx.createGain();
  pass.type = high ? 'highpass' : 'lowpass';
  band.type = 'bandpass';
  input.connect(output);
  input.connect(pass).connect(edge).connect(output);
  input.connect(band).connect(middle).connect(output);
  const k = Math.PI / ctx.sampleRate;
  let a, pole, width;
  return {
    update(f, q, gain) {
      a = 10 ** (gain / 40);
      width = q;
      pole = Math.tan(k * f) * (high ? Math.sqrt(a) : 1 / Math.sqrt(a));
      pass.frequency.value = band.frequency.value = Math.atan(pole) / k;
      pass.Q.value = db(q);
      band.Q.value = q;
      middle.gain.value = a - 1;
      edge.gain.value = a * a - 1;
    },
    response(freqs, total) {
      if (a === 1) return;
      for (let i = 0; i < freqs.length; i++) {
        const r = Math.tan(k * freqs[i]) / pole;
        if (high && !r) continue;
        const u = high ? 1 / r : r;
        const real = u * u, imag = u / width;
        const numerator = (a * a - real) ** 2 + (a * imag) ** 2;
        const denominator = (1 - real) ** 2 + imag ** 2;
        total[i] += 10 * Math.log10(numerator / denominator);
      }
    },
    disconnect() { for (const node of [pass, band, edge, middle]) node.disconnect(); },
  };
}

function section(ctx, input, n) {
  const output = ctx.createGain();
  let shape, stage;
  function disconnect() {
    input.disconnect();
    stage?.disconnect();
    stage = null;
  }
  function update(p) {
    const type = p['enabled' + n] ? p['type' + n] : null;
    const count = isCut(type) ? EQ_SLOPES.indexOf(p['slope' + n]) + 1 : 1;
    const next = type + '/' + count;
    if (shape !== next) {
      disconnect();
      shape = next;
      if (!type) input.connect(output);
      else if (type.endsWith('shelf')) stage = shelf(ctx, input, output, type);
      else stage = filters(ctx, input, output, type, count);
    }
    stage?.update(limit(p['f' + n], ctx.sampleRate), p['q' + n], p['g' + n]);
  }
  return { output, update, disconnect, response: (...args) => stage?.response(...args) };
}

export function createPeq(ctx, p) {
  const input = ctx.createGain(), chain = ctx.createGain(), output = ctx.createGain();
  input.connect(chain);
  let node = chain;
  const bands = PEQ_BANDS.map((_, i) => {
    const band = section(ctx, node, i + 1);
    band.update(p);
    node = band.output;
    return band;
  });
  const main = ctx.createGain(), level = ctx.createGain();
  node.connect(level).connect(main).connect(output);
  level.gain.value = 10 ** (p.out / 20);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 8192;
  analyser.smoothingTimeConstant = 0.8;
  output.connect(analyser);
  let listen, monitor, revision = 0;
  const change = (param, value) => {
    param.cancelScheduledValues(ctx.currentTime);
    param.setTargetAtTime(value, ctx.currentTime, 0.003);
  };
  return {
    input, output, analyser, params: p,
    get revision() { return revision; },
    // The temporary monitor always hears the input, even on a disabled
    // band. It belongs to this live effect instance and is never saved.
    audition(options) {
      if (!options && !monitor) return;
      if (!monitor) {
        listen = ctx.createBiquadFilter();
        listen.type = 'bandpass';
        monitor = ctx.createGain();
        monitor.gain.value = 0;
        input.connect(listen).connect(monitor).connect(output);
      }
      if (options) {
        listen.frequency.value = limit(options.frequency, ctx.sampleRate);
        listen.Q.value = options.q;
      }
      change(monitor.gain, options ? 1 : 0);
      change(main.gain, options ? 0 : 1);
    },
    response(freqs, selected) {
      const mag = new Float32Array(freqs.length), phase = new Float32Array(freqs.length);
      const total = new Float32Array(freqs.length).fill(p.out);
      for (const band of selected ? selected.map((i) => bands[i]) : bands) band.response(freqs, total, mag, phase);
      return total;
    },
    set(key, value) {
      if (p[key] === value) return;
      p[key] = value;
      if (key === 'out') level.gain.value = 10 ** (p.out / 20);
      else bands[Number(key.at(-1)) - 1]?.update(p);
      revision++;
    },
    dispose() {
      input.disconnect();
      for (const band of bands) band.disconnect();
      node.disconnect();
      listen?.disconnect();
      monitor?.disconnect();
      output.disconnect();
    },
  };
}
