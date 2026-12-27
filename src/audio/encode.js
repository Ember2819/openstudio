/** Shared by desktop encoders and stem writers. Never return partial audio on cancellation. */
export function checkCancelled(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Export cancelled'), { name: 'AbortError' });
}

export async function encodingProgress(fraction, onProgress, signal) {
  onProgress?.(fraction);
  if (fraction < 1) await new Promise((resolve) => setTimeout(resolve, 0));
  checkCancelled(signal);
}
