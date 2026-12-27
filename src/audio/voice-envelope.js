/** Source seconds, including the first pass before a sustained loop. */
export function loopPosition(offset, start, end) {
  return offset < end || !(end > start) ? offset : start + (offset - end) % (end - start);
}

// Start at the current level of the original ramp. Using the same curve
// for the remaining segment preserves the envelope when playback seeks.
export function attackRamp(param, t, elapsed, initial, peak, attack, exponential = false) {
  if (elapsed >= attack) {
    param.setValueAtTime(peak, t);
    return;
  }
  const u = elapsed / attack;
  const value = exponential ? initial * (peak / initial) ** u : initial + (peak - initial) * u;
  param.setValueAtTime(value, t);
  const end = t + (attack - elapsed);
  if (exponential) param.exponentialRampToValueAtTime(peak, end);
  else param.linearRampToValueAtTime(peak, end);
}

export function attackDecay(param, t, elapsed, initial, peak, sustain, attack, decay, exponential = false) {
  if (elapsed >= attack) {
    attackRamp(param, t, elapsed - attack, peak, sustain, decay, true);
    return;
  }
  attackRamp(param, t, elapsed, initial, peak, attack, exponential);
  param.exponentialRampToValueAtTime(sustain, t + (attack + decay - elapsed));
}

export function approach(start, target, elapsed, tau) {
  return target + (start - target) * Math.exp(-elapsed / tau);
}

/** A SoundFont delay, attack, hold and decay. The amplitude uses a
 * linear attack, the filter an exponential rise in frequency. */
export function regionEnvelope(param, t, elapsed, initial, peak, sustain, env, tau, exponential = false) {
  const rise = env.delay + env.attack;
  const hold = rise + env.hold;
  if (elapsed >= hold) {
    param.setValueAtTime(approach(peak, sustain, elapsed - hold, tau), t);
    param.setTargetAtTime(sustain, t, tau);
    return;
  }
  if (elapsed < env.delay) param.setValueAtTime(initial, t);
  attackRamp(param, t + Math.max(0, env.delay - elapsed), Math.max(0, elapsed - env.delay), initial, peak, env.attack, exponential);
  if (env.hold > 0) param.setValueAtTime(peak, t + (hold - elapsed));
  param.setTargetAtTime(sustain, t + (hold - elapsed), tau);
}
