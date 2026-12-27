// Import in two phases. Reads and audio decoding may finish after a project
// switch. Only commit the prepared buffers together, in a synchronous edit.
export async function decodeImport(engine, file) {
  const { name } = file;
  const data = file.data ?? await file.arrayBuffer();
  try {
    const buffer = file.buffer ?? await engine.decodeSample(data);
    if (buffer?.duration > 0) return { name, data, buffer };
  } catch { /* WebKit can reject with an empty error */ }
  throw new Error(`Could not decode “${name}”. Check that it is a supported audio file.`);
}

export const isAudioFile = (file) => !/\.(mid|midi|rmi)$/i.test(file.name)
  && (/^audio\//.test(file.type) || /\.(wav|mp3|ogg|flac|aiff?|m4a|aac)$/i.test(file.name));

export const sampleTitle = (name) => name.replace(/\.[^.]+$/, '') || name;

/** The empty string means the drag format isn't present. It must never
 * resolve to sample or pattern 0 in an imported project. */
export function droppedId(data, kind) {
  const id = data.getData('text/openstudio-' + kind);
  return /^\d+$/.test(id) && Number.isSafeInteger(+id) ? +id : null;
}

const sampleTypes = ['text/openstudio-file', 'text/openstudio-sample', 'Files'];
export const acceptsAudio = (data) => sampleTypes.some((t) => data?.types.includes(t));

export function droppedAudio(data, browser) {
  const library = data.getData('text/openstudio-file');
  if (library) return [browser.audioFile(library)];
  const id = droppedId(data, 'sample');
  if (id != null) return [{ id }];
  return [...data.files].filter(isAudioFile);
}
