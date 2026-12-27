import { clamp } from './util.js';
import { checkClipTime } from './timeline.js';
import { watchProject } from './projectio.js';
import { clipGain } from './audio/clipgain.js';
import { FADE_KEYS, FADE_CURVES, setFade } from './audio/clipfades.js';
import { retimeAudio } from './audio/cliprange.js';
import { automaticLayout } from './audio/crossfades.js';
import { guessLoopBpm } from './audio/stretch.js';

function range(n, min, max, name) {
  if (!Number.isFinite(n) || n < min || n > max) throw new RangeError(`${name} must be between ${min} and ${max}.`);
  return n;
}

/** A local working copy. Retiming preserves the current source window.
 * Only controls actually edited by the user may round stored values. */
export async function openClipDraft(app, original) {
  const { store, engine } = app;
  const unchanged = watchProject(store);
  function check() {
    if (!unchanged() || !store.project.playlist.clips.includes(original)) {
      throw new Error('Project changed. Reopen the clip to edit it.');
    }
  }
  const sample = store.samples.get(original.sampleId);
  const buffer = sample?.buffer ?? await engine.ensureSample(original.sampleId);
  check();
  if (!buffer) throw new Error('Could not decode this recording.');
  const map = app.transport.songTempo;
  const guess = original.stretch?.bpm ?? clamp(guessLoopBpm(buffer.duration, store.barSteps / 4, store.project.bpm), 20, 400);
  let clip, shown, bpm;
  function update(next) {
    checkClipTime(next);
    const { playlist } = store.project;
    const draft = {
      samples: store.samples,
      project: playlist.autoCrossfades ? {
        ...store.project, playlist: { ...playlist, clips: playlist.clips.map((c) => c === original ? next : c) },
      } : store.project,
    };
    const layout = automaticLayout(draft, map);
    shown = layout?.effective.get(next) ?? next;
    clip = next;
  }
  function reset() {
    bpm = guess;
    update({ ...original });
  }
  reset();
  function change(field, value) {
    const next = { ...clip };
    if (field === 'start') return update(retimeAudio(clip, map, { start: value }));
    if (field === 'fit') return update(retimeAudio(clip, map, { fit: buffer.duration }));
    if (field === 'tempoFit') {
      const tempo = range(value.bpm, 20, 400, 'Source BPM');
      update(retimeAudio(clip, map, { stretch: { mode: value.mode, bpm: tempo } }));
      bpm = tempo;
      return;
    }
    if (field === 'mode' || field === 'bpm') {
      const mode = field === 'mode' ? value : clip.stretch?.mode;
      const tempo = field === 'bpm' ? range(value, 20, 400, 'Source BPM') : bpm;
      const stretch = mode ? { mode, bpm: tempo } : null;
      update(retimeAudio(clip, map, { stretch }));
      bpm = tempo;
      return;
    }
    if (field === 'track') {
      if (!Number.isInteger(value) || !store.project.playlist.tracks[value]) throw new RangeError('Choose a Playlist track.');
      next.track = value;
    } else if (field === 'mixer') {
      if (value == null) delete next.mixer;
      else if (Number.isInteger(value) && store.project.mixer[value]) next.mixer = value;
      else throw new RangeError('Choose a mixer output.');
    } else if (field === 'pan') {
      if (range(value, -100, 100, 'Pan')) next.pan = value / 100; else delete next.pan;
    } else if (field === 'len' || field === 'offset') {
      next[field] = value;
      for (const key of FADE_KEYS) if (next[key] > next.len) next[key] = next.len;
    } else if (field === 'gain') next.gain = clipGain(range(value, -96, 36, 'Gain'));
    else if (field === 'pitch') {
      if (range(value, -24, 24, 'Pitch')) next.pitch = value; else delete next.pitch;
    } else if (field === 'reverse' || field === 'manualFades') {
      if (value) next[field] = true; else delete next[field];
    } else {
      const key = FADE_KEYS.find((k) => field.startsWith(k));
      if (!key || ![key, key + 'Curve', key + 'Tension'].includes(field)) throw new Error('Unknown clip control.');
      if (shown[key] && !clip[key]) throw new Error('Switch to manual fades to edit an automatic transition.');
      if (field === key) setFade(next, key, range(value, 0, next.len, 'Fade length'));
      else {
        if (!next[key]) throw new Error('Set the fade length first.');
        if (field === key + 'Tension') next[field] = range(value, -100, 100, 'Bend') / 100;
        else if (FADE_CURVES.includes(value)) next[field] = value;
        else throw new Error('Choose a fade shape.');
      }
    }
    update(next);
  }
  function apply() {
    check();
    store.transaction(() => {
      for (const k of Object.keys(original)) if (!Object.hasOwn(clip, k)) delete original[k];
      Object.assign(original, clip);
    });
    store.emit('playlist');
  }
  return { sample, map, reset, change, apply, check, get bpm() { return bpm; }, get raw() { return clip; }, get clip() { return shown; } };
}
