import { bool, choice, int, num, obj, step, str } from '../schema.js';
import { edit, fail, guardRecording, pickByName } from '../helpers.js';
import { songContext, rememberSong } from '../music/session.js';
import { isDrumRole } from '../music/roles.js';
import { critique } from '../music/critique.js';
import { applyMixPlan } from '../music/mixing.js';
import { STYLES, STYLE_IDS, DRUM_LANES } from '../music/styles.js';
import { ENGINE_PRESETS, DRUM_KIT, allEnginePresets } from '../../audio/instruments.js';
import { autoMix } from '../automix.js';
import { COLORS } from '../../util.js';
import { MIXER_TRACKS, Store, blankProject } from '../../state.js';
import { SFX } from '../../audio/sfx.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const DEFAULT_KEY = { house: 'F minor', techno: 'A minor', trance: 'A minor', trap: 'F# minor', hiphop: 'D minor', lofi: 'E minor', pop: 'C major', rock: 'E minor', dnb: 'F minor', synthwave: 'A minor', funk: 'E dorian', ambient: 'D major' };
const ROLE_ORDER = [...DRUM_LANES, 'bass', 'chords', 'stabs', 'pad', 'arp', 'lead', 'fx'];
const ROLE_COLOR = { kick: '#c76c5d', snare: '#c4824f', clap: '#bb5d85', hat: '#bfa650', openhat: '#bfa650', perc: '#a0527f', tom: '#c4824f', crash: '#6a7f93', ride: '#6a7f93', bass: '#5b8bc4', chords: '#8b6cc0', stabs: '#a0527f', pad: '#5f9ea0', arp: '#6cae8f', lead: '#92a95c', fx: '#6a7f93' };

/** Turn a style's cast entry into the spec store.addChannel takes. */
function channelSpec(cast) {
  switch (cast.kind) {
    case 'drum': return { name: cast.name ?? cast.voice, type: 'drum', voice: cast.voice };
    case 'kitpiece': return { name: cast.name, type: 'sf', bank: 128, program: cast.kit, fixedKey: cast.key };
    case 'sf': return { name: cast.name, type: 'sf', bank: 0, program: cast.program };
    default: {
      const preset = Object.values(ENGINE_PRESETS[cast.kind]).flat().find((p) => p.name === cast.preset);
      if (!preset) throw new Error(`Style refers to a missing ${cast.kind} preset "${cast.preset}"`);
      return { name: preset.name, type: cast.kind, preset: preset.params };
    }
  }
}

/** "Slap Bass 1", "Reese Bass", "kick808" … -> a channel spec, searching engine presets, drum voices and the General MIDI bank. */
function specFromText(app, text, role) {
  const q = text.trim().toLowerCase();
  const presets = allEnginePresets();
  const exact = presets.filter((p) => p.name.toLowerCase() === q);
  const hit = exact.length === 1 ? exact[0] : presets.filter((p) => p.name.toLowerCase().includes(q)).length === 1 ? presets.filter((p) => p.name.toLowerCase().includes(q))[0] : null;
  if (hit) return { name: hit.name, type: hit.type, preset: hit.params };
  if (isDrumRole(role)) {
    const d = DRUM_KIT.find((x) => x.voice === q || x.name.toLowerCase() === q);
    if (d) return { name: d.name, type: 'drum', voice: d.voice };
  }
  const cat = app.actions.catalog?.();
  if (cat) {
    const p = pickByName(cat.families.flatMap((f) => f.presets), text, 'instrument');
    return { name: p.name.replace(/ \(variation \d+\)$/, ''), type: 'sf', bank: p.bank, program: p.program };
  }
  return fail(`"${text}" is not a synth / FM / organ / plucked / sfx preset, and the General MIDI bank is not loaded yet — see list_catalog`);
}

// A different meter can resize the initial pattern. Reading it can also
// create empty note lists. Ignore both when recognizing a fresh project.
function needsClear(p) {
  if (p.song || p.automations.length || p.controllerLinks.length || p.playlist.clips.length) return true;
  if (p.patterns.length !== 1 || Object.values(p.patterns[0].notes).some((l) => l.length)) return true;
  const initial = new Store().project;
  const pat = p.patterns[0];
  return pat.name !== initial.patterns[0].name || pat.color !== initial.patterns[0].color ||
    JSON.stringify(p.channels) !== JSON.stringify(initial.channels) ||
    JSON.stringify(p.mixer) !== JSON.stringify(initial.mixer);
}

export const tools = [
  {
    name: 'setup_song',
    title: 'Set up a song',
    description: 'Start a song in a style: creates a well-chosen set of instruments (drums as separate kick / snare / hat … channels, bass, chords, pad, arpeggio, lead, riser and impact effects), routes each to its own mixer track with sensible levels, pan, high-pass, compression, shared reverb and delay buses and a master chain, sets tempo and swing, and remembers style and key for compose and build_song. A fresh project\'s four default drum channels are replaced; an edited rack, mix, or arrangement needs clear: true. Swap any instrument afterwards with update_channel, or choose them up front with `instruments` (a name per role, e.g. { "bass": "Slap Bass 1", "lead": "Vocal Lead" }). Style list: music_theory kind "styles".',
    inputSchema: obj({
      style: choice(STYLE_IDS, 'Style'),
      key: str('Key, e.g. "A minor" (default: a typical key for the style)'),
      progression: str('Chord progression: roman numerals, chord names, or a name (default: the style\'s)'),
      bpm: num('Tempo (default: the style\'s typical tempo)', { minimum: 40, maximum: 220 }),
      name: str('Project name'),
      instruments: { type: 'object', description: 'Override instruments by role: { role: "instrument or preset name" }, e.g. { "bass": "Reese Bass", "chords": "Grand Piano" }', additionalProperties: true },
      mix: bool('Also apply the starting mix (default true)'),
      clear: bool('Start fresh with the same project name, meter and sample library. Clears the rack, patterns, playlist, markers, loop, automation, controller links and mix.'),
    }, ['style']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Set up a song' },
    run(a, app) {
      const { store, transport } = app;
      const proj = store.project;
      const style = STYLES[a.style];
      guardRecording(app);
      const ctx = songContext(app, { style: a.style, key: a.key ?? DEFAULT_KEY[a.style], progression: a.progression }, { fresh: true });
      if (!a.clear && needsClear(proj)) fail('This project already contains edits. Pass clear: true to start over, or add channels with add_channel.');

      const cast = { ...style.cast };
      const overrides = {};
      for (const [role, text] of Object.entries(a.instruments ?? {})) {
        if (!ROLE_ORDER.includes(role)) fail(`instruments: "${role}" is not a role (${ROLE_ORDER.join(', ')})`);
        if (typeof text !== 'string') fail(`instruments.${role} must be a name`);
        overrides[role] = specFromText(app, text, role);
      }
      const roles = ROLE_ORDER.filter((r) => cast[r] || overrides[r]);
      const specs = roles.map((role) => ({ role, spec: overrides[role] ?? channelSpec(cast[role]) }));
      // risers and hits for transitions (not for ambient pieces, which have none)
      const fxSound = cast.fx ? Object.values(ENGINE_PRESETS.sfx).flat().find((p) => p.name === cast.fx.preset)?.params.sound : null;
      if (cast.fx && !SFX[fxSound]?.texture) {
        const hit = Object.values(ENGINE_PRESETS.sfx).flat().find((p) => p.name === 'Impact');
        specs.push({ role: 'fx', spec: { name: hit.name, type: 'sfx', preset: hit.params } });
      }

      const made = [];
      edit(store, () => {
        if (a.clear) {
          const fresh = blankProject();
          for (const key of ['playlist', 'automations', 'markers', 'controllerLinks', 'mixer', 'selected', 'masterPitch', 'loop']) {
            proj[key] = fresh[key];
          }
          delete proj.song;
        }
        proj.channels = [];
        proj.playlist.clips = [];
        proj.patterns = [];
        store._addPattern('Pattern 1');
        proj.selected.pattern = proj.patterns[0].id;
        specs.forEach(({ role, spec }, i) => {
          const ch = store._addChannel({ ...spec, color: ROLE_COLOR[role] ?? COLORS[i % COLORS.length] });
          ch.role = role;
          made.push(ch);
        });
        proj.selected.channel = made.find((c) => c.role === 'bass')?.id ?? made[0]?.id ?? null;
        proj.bpm = a.bpm ?? style.bpm[1];
        proj.swing = style.swing;
        proj.mode = 'pattern';
        if (a.name) proj.name = a.name.trim() || proj.name;
        rememberSong(app, ctx, { bpmSet: true });
        if (a.mix !== false) applyMixPlan(app, { style: a.style, bpm: proj.bpm });
      });
      if (!app.staging) {
        transport.stop();
        transport.seek(0);
        if (a.clear) transport.setLoop(false);
      }
      store.emit('project', { history: true });
      transport.emit('bpm');
      transport.emit('mode');
      return {
        style: a.style, about: style.blurb, key: ctx.key.name, bpm: proj.bpm, swing: proj.swing, chords: ctx.chordNames,
        channels: made.map((c) => ({ id: c.id, name: c.name, role: c.role, type: c.type, mixer: c.mixer })),
        next: 'build_song for a complete first draft, or compose into a pattern for one section at a time. Swap instruments with update_channel; preview with preview_note.',
      };
    },
  },
  {
    name: 'analyze_song',
    title: 'Analyse the song',
    description: 'A musical review that works from the notes (you cannot listen): the detected and intended key and how much of the music stays in it, the chord of every bar and whether the bass follows it, each channel\'s register and dynamics, the energy curve and sections, and warnings with a fix for each — flat velocities, muddy or out-of-range registers, notes out of key, empty channels, patterns never placed, a song with no build or a single repeated loop, no intro or ending. Run it after writing, fix the warnings, and run it again. Reviews the playlist in song mode, the selected pattern otherwise (scope overrides).',
    inputSchema: obj({
      key: str('The key the song should be in (default: detect it)'),
      scope: choice(['auto', 'song', 'pattern'], 'What to review (default: follow the project mode)'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Analyse the song' },
    run(a, app) {
      const scope = a.scope ?? 'auto';
      const song = scope === 'auto' ? undefined : scope === 'song';
      const key = a.key ?? app.store.project.song?.key;
      return critique(app.store, app.store.project.bpm, { key, song });
    },
  },
  {
    name: 'auto_mix',
    title: 'Automatic mix',
    description: 'Set a starting mix for dedicated instruments and balance levels from offline measurements. Protect shared inserts, manually adjusted effects, sends and linked controls. Include Playlist recordings and adjust their dedicated faders. Check headroom before the final safety limiter. Use dryRun to review the proposal first.',
    inputSchema: obj({
      scope: choice(['song', 'pattern'], 'Measure the playlist or selected pattern without changing transport mode'),
      calibrate: bool('Measure stems and balance the faders (default true)'),
      plan: bool('Start with role-based routing, levels, pan and effects (default true). false only adjusts measured levels.'),
      range: obj({ start: step('First absolute step'), end: step('Exclusive end step') }, ['start', 'end'], 'Measure up to 64 bars or 15 minutes. Default is the busiest four bars of the current song or pattern.'),
      maxSources: int('Maximum measured instruments and audio tracks (default 24)', { minimum: 1, maximum: MIXER_TRACKS - 1 }),
      dryRun: bool('Preview without changing the project or playback'),
      expectedRevision: str('Revision from get_project or a mix preview', { minLength: 1, maxLength: 128 }),
      style: choice(STYLE_IDS, 'Style, for the amount of reverb and delay (default: the song\'s)'),
      strength: num('0-1: how far calibration moves faders toward the target (default 0.7)', { minimum: 0.1, maximum: 1 }),
    }),
    annotations: { ...WRITE, destructiveHint: true, title: 'Automatic mix' },
    run: autoMix,
  },
];
