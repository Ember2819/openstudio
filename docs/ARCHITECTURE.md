# Architecture

OpenStudio is a [Tauri](https://tauri.app) app: a Rust binary that shows the system's webview, in which the app itself
runs as plain ES modules (no bundler). The audio engine is built on the
Web Audio API; everything is driven by one project model.

```
              ┌────────────┐   events    ┌────────────┐
 UI windows ─▶│   Store    │────────────▶│  UI / Engine│
 (src/ui)     │ (state.js) │             │  listeners  │
              └─────┬──────┘             └────────────┘
                    │ project data
              ┌─────▼──────┐  schedules   ┌──────────────┐
              │ Transport  │─────────────▶│    Engine    │──▶ speakers
              │(transport) │  notes/clips │ (engine.js)  │
              └────────────┘              └──────────────┘
```

## Process model
- `src-tauri/` (native side, Rust): `main.rs` creates the window and registers the commands; `files.rs` has the dialogs
  and all file access, `midi.rs` MIDI input (the webviews of Linux and macOS have no Web MIDI), `snapshot.rs` pictures of
  the window, and `harness.rs` the screenshot/eval harness of debug builds (active only with `--screenshot`).
- `src-tauri/src/mcp/`: the MCP server for AI agents (`server.rs` protocol, `bridge.rs` wiring to the page). See
  [AGENTS.md](AGENTS.md).
- `src-tauri/src/updater.rs`: in-app updates. Releases are tagged `v<version>`, and `release.yml` compiles the build
  number in (`OPENSTUDIO_BUILD`) so a packaged app knows its own. The UI is `src/ui/updater.js`; it never passes URLs to
  the native side, which only downloads the asset found by its own last check.
- `src/native.js`: defines `window.studioAPI`, the small bridge everything native goes through. The page has no Tauri
  permissions beyond OpenStudio's own commands (`src-tauri/capabilities/`), and it can only read files that the user
  picked or that lie in their sample folders; the agents' file commands are the exception. File contents cross as raw bytes, not JSON.
- `scripts/stage-frontend.mjs`: copies `index.html`, `src/`, `styles/` and `assets/` to `dist/`, which Tauri embeds in the
  binary. It also stages the native-streams module from [zip.js](https://github.com/gildas-lormeau/zip.js)
  with its license under `vendor/zip.js`. The FL Studio importer loads it on demand.
- `src/main.js` (entry of the page): builds the `app` object — store, engine, transport, window manager, actions —
  and creates each window. `window.openstudio` exposes it for debugging and tests.

## The project model (`src/state.js`)
One plain JSON object, `store.project`:

| Field | Meaning |
| --- | --- |
| `channels[]` | Instrument type (`sf`, `synth`, `fm`, `organ`, `pluck`, `wavetable`, `sfx`, `sampler`, `drum` or `pads`), levels, mixer destination and settings |
| `patterns[]` | `notes[channelId] = [{ p, s, l, v, m? }]` — pitch, start and length in **steps** (16th notes), velocity, mute |
| `playlist` | 500 `tracks[]` and `clips[]` of type `pattern`, `audio` or `auto` (start/len in steps) |
| `automations[]` | A target descriptor plus curve points (`x` in steps, `y` normalised 0–1) |
| `mixer[]` | Track 0 is master, 1–500 are inserts with volume, pan, mute/solo, 10 FX slots, sends |
| `loop`, `swing`, `bpm`, `timeSig`, `mode` | Transport-level settings |

Conventions worth knowing:
- Time is measured in **steps** (16th notes). A bar is `barSteps(project)` steps: 16 in 4/4, 12 in 3/4 and 6/8
  (`project.timeSig`). Composition templates use 16 divisions per bar. `src/agent/music/session.js`
  scales note starts and ends into the project's meter after humanization.
- Tempo can be automated (target `{ kind: 'tempo' }`); `src/tempo.js` maps steps to seconds for the scheduler,
  offline renders and clocks.
- Pitch uses FL-style octave naming: MIDI 60 is **C5**.
- The channel rack's step pads *are* notes: a pad is lit when a note starts within that step.
- `store.samples` holds sample bytes and decoded audio outside `project`. The saved `.osp` embeds the bytes.

**Undo/redo** keeps a JSON project snapshot and a copy of sample bank membership per frame.
Frames share immutable sample data. Use `store.transaction(fn)` for a synchronous compound edit.
Nested edits share the outer transaction. It validates the timeline, records a single changed frame
or rolls back on failure. Prepare asynchronous work first and confirm the target session is still
current. For a continuous gesture, take one `store.checkpoint()` before its first change and emit the
usual events. Undo and redo restore both the project and the sample map, then emit `project`.

**Events** (`store.on(name, fn)`): `project` (full replace), `channels` (structural; rebuilds the rack),
`channelMix` (volume/pan drag — does *not* rebuild), `patterns`, `notes`, `selection`, `playlist`, `mixer`,
`loop`, `sampleReady`, `soundfontReady`.

## Audio (`src/audio/`)
- `engine.js` — owns the `AudioContext`. Graph: *channel gain → pan → mixer track input → [FX chain] → pan →
  fader → mute gate → master*. Sends tap the gate and feed another track's input. `playNote()` dispatches to a
  voice implementation and tracks voices (pruned by end time, stolen over 160). `playAudio()` plays audio clips.
- `latency.js` measures the local compressor and 4× oversampler delays with an isolated pulse at the output
  rate. At each insert, shorter input paths wait for the longest one. A sidechain key aligns with its own
  slot. Effect automation follows the input of the effect and volume automation follows the output.
  Offline dynamics receive a silent lead-in to avoid attenuating the opening attack. Each stem and the
  master lose their individual processing delay before encoding. The timing of echoes, pitch effects and
  reverb reflections is intentional and stays in the audio.
- `crossover.js` builds two linear-phase filters with the same delay of `ceil(sampleRate / 120)` frames.
  The mid band subtracts the lower low-pass from the upper. The high band subtracts the upper filter
  from the delayed input. The three unprocessed outputs reconstruct the input. The mixer compensates
  both that delay and the compressor look-ahead, including the dry paths inside the effect.
- `compression.js` shares a static knee model between the transfer graph and the gain calculation.
  The History view taps both channels while the editor is open and aligns input and output using the
  processor delay. A final sample clamp catches overshoots after the insert limiter’s oversampling
  filters and after the separate master compressor. Bypassed renders skip the master clamp.
- `transport.js` — a look-ahead scheduler (25 ms timer, 120 ms horizon). `scheduleStep()` fires everything that
  starts on a step and is shared with offline export, so exported audio matches playback. UI positions are
  derived from the audio clock, not from timers.
- `sf2.js` — SoundFont 2 parser; resolves presets into flat *regions* (sample + generators).
  `soundfont.js` plays regions with buffer sources, filter, envelope, LFOs and exclusive-class choking.
- `instruments.js` — parameter metadata (which drives the settings window, automation and agent validation) and
  the preset libraries of every generator; the voices live beside it: `synths.js` (subtractive, FM, organ,
  Karplus-Strong plucked strings), `drums.js` (26 synthesized drum voices), `sfx.js` (risers, impacts, textures),
  and `dsp.js` (shared noise, band-limited custom waveforms, envelopes). `effects.js` — effect factories and their
  parameter metadata. Mixer strips are built the first time something uses them (`engine.track(i)`).
- `catalog.js` — instrument/drum-kit catalogue built from the loaded SoundFont. `wav.js` — WAV encoder.
- `render.js` — offline rendering for export. It schedules steps just ahead of the render position with
  `OfflineAudioContext.suspend()`. Scheduling and effect changes share render quanta. A cancelled or
  failed render rejects immediately, disconnects its output taps and skips pending work. It still
  [resumes](https://developer.mozilla.org/en-US/docs/Web/API/OfflineAudioContext/resume) each suspension
  so the context can finish and release its graph and output buffer.

The bundled SoundFont is fetched from the app's own assets and shared between the live engine and
the offline engine used for export.

## Live note input

MIDI, typing keys, on-screen keys and drum pads share `src/input.js`. The recorder and in-memory
score log get the pitch after scale snapping. Each sustain pedal belongs to a MIDI port and channel.
A fresh strike under sustain has its own recording key so lifting the pedal can finish the older note.

`src/scorelog.js` keeps at most 50,000 onsets from the last 30 minutes of this project session.
Four seconds without a sounding note starts another phrase. The log stores only channel IDs, note
properties and times. It stays out of projects, undo, backups and MCP reads. The dialog takes a fixed
snapshot, uses the project BPM to convert elapsed time into steps and schedules separate preview
voices. Recovery checks that the original project and selection are current before adding notes in one
transaction. Only the resulting pattern enters project history.

## Automation (`src/automation.js`)
Controls describe their target with a JSON object. Channel, mixer and effect targets identify a parameter.
A tempo target changes the song clock. Each source stores sorted points in local steps and normalized levels.
A Playlist placement adds a start time, offset and duration. Copies share a source until made unique.

The UI and MCP apply the same point operations from `automationedit.js`. A point carries the shape to its
right. The UI exposes that shape on the destination point and the segment handle. Splitting a curved
segment stores the original span and levels in a `window` so each half retains the original motion.
`automationcurve.js` defines interpolation, one-sided values at jumps and extrema for the tempo index,
MIDI export, the canvas path and audio scheduling.

`audio/automation-playback.js` groups unmuted placements by target. The most recent start takes over,
then holds the final value after its end. The scheduler reads instrument controls at note onset.
`audio/control-ramp.js` fits fader ramps in signal gain and samples effect setters in audio time.
Live Playlist edits replace affected pending notes and cancel stale controls in the scheduling window.

## Files and safety nets
- `midifile.js` writes Standard MIDI Files; `midiimport.js` reads them (type 0/1, running status, RMID) and
  splits parts by source track, MIDI channel and instrument program. Channel 10 uses a drum kit.
  Import keeps markers, note-off timing under sustain, tempo changes and trailing silence.
- `autosave.js` checks for unsaved changes every 30 seconds. `backupstore.js` updates a small
  directory and raw sample records atomically in IndexedDB. Recovery keys are per window.
  Only optional automatic history rotates old versions. Opening a backup detaches the original path.
- `flpsource.js` identifies a loose FLP or an archive member. It reads audio only for matching
  project references in a ZIP and checks sizes and checksums while expanding each entry.
  `flp.js` builds an imported project separately before committing it to the live store.
- `Store.load()` repairs missing or invalid fields so old and hand-edited projects open safely.

## UI (`src/ui/`)
- `windows.js` — floating window manager (drag, resize, maximize, persisted layout).
- Each window is a module exporting `createX(app)`; canvas-based editors (piano roll, playlist, automation)
  use an invisible native scroller for scrolling and draw only the visible region.
- `follow.js` shares the playback scrolling preference across both timelines and the rack.
  `arrangementoverview.js` caches a compact drawing of the used Playlist lanes. Its viewport and
  playhead move independently of the clip drawing. Manual gestures suspend following during playback.
- `knob.js`, `menu.js`, `dialog.js`, `snapselect.js` — shared controls. Colours come from `styles/theme.css`.

## Agents (`src/agent/`, `src-tauri/src/mcp/`)
The native server handles protocol negotiation, discovery and HTTP request lifetimes. `context.rs`
maps resource URIs to fixed project queries and builds static review prompts. `bridge.rs` applies
the profile's `access.rs` policy to calls, including screenshots and resource reads. It sends the
authorizing mode with each page request. Changing modes aborts the active and queued page jobs
together. This prevents the next edit from starting between individual cancellation messages.
The page rejects late requests from the previous mode. Recent activity holds timing, tool names
and outcomes in memory.

The page registers tool definitions and runs calls against the same `Store`, `Transport` and `Engine`
as the desktop. `src/agent/index.js` validates arguments and propagates cancellation. `revision.js`
checks the actual project and sample bank so an edit made during a drag counts even before an
event fires. `edits.js` runs batches on a draft and checks the revision again before publishing
one undo step. `render_audio` reuses the offline renderer, measures the result and can send a short
stereo WAV in a separate content block. See the [agent guide](AGENTS.md).

`src/agent/music/` is the music knowledge the producer tools stand on, as pure functions (no audio, no DOM):
`theory.js` (keys, scales, chord symbols and roman numerals, voice-led voicings, a seeded PRNG), `styles.js` (12
styles — grooves, bass and chord rhythms, instrument casts, mix roles — plus progressions and song forms),
`generate.js` (drums, bass, chords, pads, arpeggios and melodies as note lists), `critique.js` (the notes-only
song critic), `roles.js`, `mixing.js` (role-based mixer setup) and `session.js` (resolves key / style / progression
and writes a channel's part). Every generated note is fitted inside its pattern, and the same seed gives the same music.

## Testing
- `test/*.test.mjs` — `node:test` unit tests for DOM-free modules (store, automation, MIDI writer, SoundFont parser).
- `test/music-*.test.mjs` — theory, generators (every style: in key, in range, on the chord roots, deterministic) and the critic.
- `test/agent-*.test.mjs`, `test/mcp-server.test.mjs` — the agent tools (real Store, stub engine) and the MCP server
  (checked with the official MCP client). `scripts/e2e-mcp.mjs` drives the real app through MCP.
- `test/e2e/*.js` runs in the desktop WebView. Use `npm run test:e2e -- playlist follow` to filter by
  filename. Every script gets a private app profile. A `// @relaunch` line starts a new process on
  that profile for persistence checks. The harness supplies a virtual audio input. Tests cover UI
  gestures, accessibility, project recovery, scheduling, DSP, recording, export and MCP controls.
