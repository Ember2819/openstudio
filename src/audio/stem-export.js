import { renderStems } from './render.js';
import { renderOptions, exportBuffer, encodeExport } from './export.js';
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

export function stemName(project, track, format = 'wav') {
  const suffix = track ? String(track).padStart(2, '0') + ' ' + filePart(project.mixer[track].name) : 'Master';
  return filePart(project.name) + ' - ' + suffix + '.' + format;
}

/** Render and stage one file at a time. Desktop and MCP provide their own destination. */
export async function exportStemFiles(store, plan, tracks, { exportBatch, write, signal, onProgress }) {
  const files = [];
  let rendered = 0;
  const total = tracks.length + 1;
  checkCancelled(signal);
  return exportBatch(async (batch) => {
    await renderStems(store, plan.to, tracks, {
      ...renderOptions(plan), signal,
      onProgress(f) {
        rendered = f;
        onProgress?.(rendered * 0.8 + (files.length / total) * 0.2);
      },
      async onStem(track, raw) {
        const name = stemName(store.project, track, plan.format);
        const buffer = await exportBuffer(raw, plan, { master: track === 0, signal });
        const data = await encodeExport(buffer, plan, {
          signal, ditherSeed: track,
          onProgress: (f) => onProgress?.(rendered * 0.8 + ((files.length + f) / total) * 0.2, name),
        });
        checkCancelled(signal);
        files.push(await write(name, data, batch));
      },
    });
    checkCancelled(signal);
    return { tracks, files, seconds: plan.seconds };
  });
}
