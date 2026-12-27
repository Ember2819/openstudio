import { EFFECT_DEFS } from '../audio/effects.js';
import { PARAM_META } from '../audio/instruments.js';

// Match numeric entry to the control's display. The delay stores milliseconds
// directly while envelopes and most effect times use seconds. Frequency entry
// stays in hertz even when the readout abbreviates high values in kHz.
export function parameterUnits(meta) {
  const example = String(meta?.fmt?.((meta.min + meta.max) / 2) ?? '');
  const unit = /(ms|st|ct|Hz|dB\/oct|dB|bit|%| s)$/.exec(example)?.[0]?.trim() ?? '';
  const suffix = example.startsWith('−') && unit === 'dB' ? '−dB' : unit;
  const milliseconds = unit === 'ms' && parseFloat(meta.fmt(meta.max)) > meta.max * 10;
  return { suffix, factor: milliseconds ? 1000 : unit === '%' ? 100 : 1 };
}

export function automationUnits(store, target) {
  const { kind, param, track, slot, id, key } = target;
  if (kind === 'send') return { suffix: 'Send %', factor: 100 / 0.8 };
  if (kind === 'slotMix') return { suffix: 'Wet %', factor: 100 };
  if (kind === 'tempo') return { suffix: 'BPM', factor: 1 };
  if (kind === 'channel' || kind === 'mixer') {
    if (param === 'pan') return { suffix: 'Pan %', factor: 100 };
    return { suffix: 'Vol %', factor: 100 / (kind === 'channel' ? 0.78 : 0.8) };
  }
  const params = kind === 'chparam' ? PARAM_META[store.channel(id)?.type] : EFFECT_DEFS[store.project.mixer[track]?.fx[slot]?.type]?.params;
  return parameterUnits(params?.find((p) => p.key === key));
}
