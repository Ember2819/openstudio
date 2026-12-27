import { flpSamplePaths } from './flp.js';
import { matchFlpSamples } from './flpsource.js';
import { decodeImport } from './samples.js';

/** Keep every proposed link separate from the import until all its audio
 * has decoded. A failed choice can be corrected without losing the rest. */
export class FlpLinks {
  constructor(flp, samples, ambiguous = []) {
    this.refs = flpSamplePaths(flp).filter((ref) => !samples.has(ref));
    this.unresolved = new Set(this.refs);
    this.ambiguous = new Set(ambiguous);
    this.chosen = new Map();
    this.decoded = new WeakMap();
  }

  choose(ref, file) {
    if (!this.unresolved.has(ref)) throw new Error(`No missing sample named “${ref}” in this project.`);
    if (file) this.chosen.set(ref, file);
    else this.chosen.delete(ref);
  }

  /** Files contain a display path and a lazy audio source. Match only
   * unresolved references, leaving the user's individual choices alone. */
  match(files) {
    const refs = this.refs.filter((ref) => !this.chosen.has(ref));
    const { matches, ambiguous } = matchFlpSamples(refs, '', files);
    for (const ref of ambiguous) this.ambiguous.add(ref);
    for (const [ref, file] of matches) this.chosen.set(ref, file);
    return matches.size;
  }

  async ready(engine, signal, progress) {
    const result = new Map();
    for (const [ref, file] of this.chosen) {
      signal?.throwIfAborted();
      progress?.(result.size, this.chosen.size, ref);
      let sample = this.decoded.get(file);
      if (!sample) {
        sample = await decodeImport(engine, file.audio());
        signal?.throwIfAborted();
        this.decoded.set(file, sample);
      }
      result.set(ref, sample);
    }
    return result;
  }
}
