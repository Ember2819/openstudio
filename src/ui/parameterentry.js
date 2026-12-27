import { clamp } from '../util.js';
import { formDialog } from './dialog.js';
import { parameterUnits } from './parameterunits.js';

/** Both instruments and effects use the value's display unit for entry.
 * Ignore an unchanged rounded value and leave a concurrent edit alone. */
export async function enterParameter(meta, control, read, set) {
  const { label } = meta;
  const { suffix, factor } = parameterUnits(meta);
  const from = read(), initial = +(from * factor).toFixed(8);
  const data = await formDialog('Set ' + label.toLowerCase(), [{
    key: 'value', label: label + (suffix ? ' (' + suffix + ')' : ''), value: initial,
    min: meta.min * factor, max: meta.max * factor, step: meta.step ? meta.step * factor : 'any',
  }]);
  if (!data || !control.isConnected || data.value === initial || read() !== from) return;
  const value = data.value / factor;
  set(clamp(meta.step ? Math.round(value / meta.step) * meta.step : value, meta.min, meta.max));
}
