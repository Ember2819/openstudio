/** A linear pitch ramp, in cents, that can be redirected mid-glide.
 * AudioParam.value is the render head, not the future scheduling time.
 * Restore the truncated ramp up to the turn, then explicitly place the
 * new start so WebKit never interpolates across a held pitch. */
export function pitchRamp(param, initial, start) {
  let finish = start, target = initial;
  param.setValueAtTime(initial, start);
  return (cents, at, length, elapsed = 0) => {
    const ramping = finish > start && at <= finish;
    const current = ramping ? initial + (target - initial) * Math.max(0, (at - start) / (finish - start)) : target;
    param.cancelScheduledValues(at);
    if (ramping && at > start) param.linearRampToValueAtTime(current, at);
    start = at;
    initial = current + (cents - current) * Math.min(1, elapsed / length);
    target = cents;
    finish = at + Math.max(0, length - elapsed);
    param.setValueAtTime(initial, at);
    if (finish > start) param.linearRampToValueAtTime(target, finish);
  };
}
