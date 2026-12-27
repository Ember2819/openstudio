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
