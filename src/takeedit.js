import { takeStack, clearTake, linkPasses } from './takegroups.js';
import { automaticLayout, audioEnd } from './audio/crossfades.js';
import { sliceClip } from './clipedit.js';
import { TempoMap } from './tempo.js';
import { checkStep } from './timeline.js';

const EPS = 1e-6;

// Consecutive recording boundaries are rounded to whole frames independently.
// A complete pass can fall one frame short of the exact musical selection.
export function takeEnd(store, tempo, clip, end) {
  const rate = store.samples.get(clip.sampleId)?.buffer?.sampleRate;
  if (!rate || end <= clip.start) return end;
  const frame = clip.stretch?.bpm > 0 ? clip.stretch.bpm / (15 * rate) : tempo.stepsForDuration(end, 1 / rate);
  return end + frame;
}

function covers(store, tempo, clips, range) {
  const end = audioEnd(store, tempo);
  let through = range.start;
  for (const c of clips.slice().sort((a, b) => a.start - b.start)) {
    if (c.start > through + EPS) break;
    through = Math.max(through, takeEnd(store, tempo, c, end(c)));
    if (through >= range.end - EPS) return true;
  }
  return false;
}

export function stackable(clips) {
  if (clips.length < 2) return false;
  let start = 0, end = Infinity;
  for (const c of clips) {
    if (c.type !== 'audio' || c.takeGroup != null) return false;
    start = Math.max(start, c.start);
    end = Math.min(end, c.start + c.len);
  }
  return end > start + EPS;
}

// Slice only passages changing state. Use the same source and fade
// arithmetic as the Playlist knife, including tempo automation.
function choose(store, passes, selected, range) {
  const tempo = new TempoMap(store, 'song');
  if (range) {
    checkStep(range.start);
    checkStep(range.end);
    if (range.end <= range.start + EPS) throw new RangeError('Choose a nonempty Playlist range.');
    const pass = passes.find((p) => p.number === selected);
    if (!covers(store, tempo, pass.clips, range)) {
      throw new RangeError('This take does not cover the whole selection. Shorten the range or choose another pass.');
    }
  }
  const layout = range && automaticLayout(store, tempo);
  const added = [], changed = [];
  for (const pass of passes) {
    const mute = pass.number !== selected;
    for (const clip of pass.clips) {
      if (!!clip.mute === mute) continue;
      let part = clip;
      if (range) {
        if (clip.start + clip.len <= range.start + EPS || clip.start >= range.end - EPS) continue;
        const right = sliceClip(store, clip, range.end, layout);
        if (right) added.push(right);
        const center = sliceClip(store, clip, range.start, layout);
        if (center) { added.push(center); part = center; }
      }
      part.mute = mute;
      changed.push(part);
    }
  }
  return { added, changed };
}

/** One transaction for Playlist or MCP edits. No sample
 * buffers are created, copied or discarded when assembling a comp. */
export function editTakes(store, action, clips, range = null) {
  const live = new Set(store.project.playlist.clips);
  if (!clips.length || clips.some((c) => !live.has(c)) || new Set(clips).size !== clips.length) {
    throw new RangeError('Choose distinct audio clips in the current Playlist.');
  }
  if (range && action !== 'choose') throw new RangeError('A range only applies when choosing a take.');
  const first = clips[0];
  const result = store.transaction(() => {
    if (action === 'stack') {
      if (!stackable(clips)) throw new RangeError('Select overlapping audio clips that are not already takes.');
      linkPasses(store, clips);
      for (const c of clips) c.mute = c !== first;
      return { changed: clips, added: [] };
    }
    const passes = takeStack(store, first);
    if (clips.length !== 1 || passes.length < 2) throw new RangeError('Choose one clip from a take stack.');
    if (action === 'unstack') {
      const changed = passes.flatMap((p) => p.clips);
      for (const c of changed) clearTake(c);
      return { changed, added: [] };
    }
    if (action !== 'choose') throw new RangeError('Unknown take operation.');
    return choose(store, passes, first.takePass, range);
  });
  if (result.changed.length) store.emit('playlist');
  return result;
}
