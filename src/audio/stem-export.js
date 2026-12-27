import { renderStems } from './render.js';
import { encodeWavAsync } from './wav.js';
import { checkCancelled } from './encode.js';

// Bound each part independently. In particular, preserve the track number even
// for long, multibyte project names under the native bridge's 116-character limit.
function filePart(name) {
  const text = String(name).normalize('NFC').replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').trim().replace(/^\.+/, '_');
  const encoder = new TextEncoder();
  let out = '', bytes = 0, count = 0;
  for (const ch of text) {
    bytes += encoder.encode(ch).length;
    if (bytes > 112 || ++count > 52) break;
    out += ch;
  }
  return out.trim() || 'Untitled';
}

export function stemName(project, track) {
  const suffix = track ? String(track).padStart(2, '0') + ' ' + filePart(project.mixer[track].name) : 'Master';
  return filePart(project.name) + ' - ' + suffix + '.wav';
}

/** Render and stage one WAV at a time. Desktop and MCP provide their own destination. */
export async function exportStemFiles(store, steps, tracks, { exportBatch, write, tail, signal, onProgress }) {
  const files = [];
  let seconds = 0, rendered = 0;
  const total = tracks.length + 1;
  checkCancelled(signal);
  return exportBatch(async (batch) => {
    await renderStems(store, steps, tracks, {
      tail, signal,
      onProgress(f) {
        rendered = f;
        onProgress?.(rendered * 0.8 + (files.length / total) * 0.2);
      },
      async onStem(track, buffer) {
        const name = stemName(store.project, track);
        seconds = Math.round(buffer.duration * 100) / 100;
        const data = await encodeWavAsync(buffer, {
          signal, onProgress: (f) => onProgress?.(rendered * 0.8 + ((files.length + f) / total) * 0.2, name),
        });
        checkCancelled(signal);
        files.push(await write(name, data, batch));
      },
    });
    checkCancelled(signal);
    return { tracks, files, seconds };
  });
}
