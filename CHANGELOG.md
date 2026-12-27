# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/)
and the project uses [Semantic Versioning](https://semver.org/) once it reaches 1.0.

## [Unreleased]

## [2.2.0]

### Added
- **Ctrl+K** finds commands, shortcuts and project items. The Browser searches nested sample folders
  and previews waveforms. Drag the divider to resize the rack and Playlist together.
- A song overview, adjustable playback scrolling, selection zoom and keyboard navigation in the editors.
  Draw, paint, slip, split and trim clips, repeat song sections or make a single copy independent.
- Piano roll scale snapping for drawing and live input, editable ghosts, exact note properties,
  a resizable event lane and previews for quantizing, strumming, arpeggios and other note tools.
- Inline automation editing, a dedicated curve editor and adjustable segment shapes.
- Two banks of drum pads with velocity layers, choke groups, MIDI learn and per-pad outputs.
  Map multisamples by pitch and velocity, edit a copy of a waveform and save instrument presets.
- Count-in, wait for input, punch recording, loop takes and phrase-by-phrase comping.
  **Recover played notes** keeps up to 30 minutes or 50,000 instrument notes in memory by default.
  Switch it off in **Tools**. The log clears on project changes and exit.
- Tap tempo and audio tempo detection. Fit a trimmed clip to the song or set the project tempo from it.
- Searchable mixer routing, linked fader edits, sidechain inputs, slot blend controls, delay
  compensation, A/B effect settings and Auto Mix previews with level matching.
- A seven-band parametric EQ, tempo-synced delay, compressor and limiter history, independent
  multiband dynamics and factory presets across all 22 processors.
- Range and tail controls for audio exports, 24-bit WAV and FLAC, dither and staged stem exports.
- Crash recovery per session and optional local backup history. Open a backup as an unsaved copy.
- Open zipped FL Studio projects, choose an arrangement and relink missing samples. Plugin settings
  and automation clips stay in the original. Later meter changes appear as markers.
- **Settings → Agents** shows the local MCP address, setup prompts, activity and access controls.
  **Edit** is the default. **Inspect** permits project queries and measurements. **Paused** blocks
  live reads and calls. Launch with `--no-mcp` to turn off the listener.
- MCP resources, review prompts, selection and workspace queries, revision-checked batch previews,
  paged results, sample and arrangement editing, and optional stereo WAV excerpts from renders.

### Changed
- The Mixer and Playlist each support 500 destinations. Long step grids, mixer banks and Playlist
  headers build the visible controls and a small buffer around them.
- Playback can resume held instruments on seeks. Range renders include sustained notes and use
  the project tempo map. Each clip can follow its lane or choose its own mixer output.
- Saves stage a replacement before changing the original. Project loads and multi-step edits
  validate their changes before publishing them. Undo restores sample bank membership.
- The MCP server supports per-request discovery and earlier handshakes. Disconnects cancel pending
  work. The stdio bridge preserves request IDs and avoids retrying a write with an unknown outcome.

### Fixed
- Protected unsaved work during overlapping saves, imports, recording shutdown and recovery.
- Kept independent MIDI ports, channels, repeated strikes and sustain pedals separate. Preserved
  program changes, markers, quiet notes, pickups and trailing rests during import.
- Corrected fractional clip timing, reversed trims, crossfades, tempo changes, automation boundaries,
  solo paths, mono levels and the alignment of parallel mixer paths and stems.
- Preserved the end of stereo audio clips when the last source stops with audio still waiting
  in the mixer's compensation delay.
- Prevented runaway delay feedback, removed gain from neutral multiband crossovers and caught
  short peaks at the limiter ceiling. **Existing mixes using these effects may sound different.**
- Recovered from invalid saved theme colors, tiling shortcuts and window placements on startup.
- Stopped the shortcut editor from recording the next key after leaving Settings. Added lookup
  by command or shortcut in **Settings → Keys** and preserved numeric keypad + bindings.
- Kept cancelled renders, stale selections and provisional agent edits from replacing newer work.
- Switching MCP access now cancels queued edits together with the active request.

## [2.1.0]

### Added
- Draw velocity, pan, fine pitch and modulation across a channel with **Graph** in the Channel rack.
- Group Playlist clips with **Ctrl+G** and ungroup them with **Ctrl+Shift+G**. Duplicated groups move independently.
- In the Piano roll, glue touching or overlapping notes of the same pitch with **Ctrl+G**, or flip a phrase vertically.
- Star sounds in the Browser. Press **Ctrl+F** to search, **↓** to select a result, **Space** to preview and **Enter** to add it.
- Drag effects from the Browser into mixer slots. Drag or press **Alt+↑/↓** to reorder effects with their automation and MIDI links.

### Changed
- The Studio theme and a compact transport accompany a new default layout that fits the Channel rack above the Playlist.
  Existing themes and layouts are preserved. Choose **Settings → Theme → Studio** and **View → Reset window layout** to try both.
- Long patterns draw only nearby steps. The mixer builds strips when opened and skips redraws for unchanged meters.
- Adding notes, scheduling large arrangements and rendering long MIDI imports take less work.

### Fixed
- Playback resumes at the exact pause position. Fractional loops wrap on time, and audio clips no longer pile up across passes.
- All 125 mixer inserts are available for routing and sends. Bus meters now show levels for tracks fed by sends.
- MIDI import and export preserve tempo changes more accurately. Rendering a stem leaves the live project's solo settings alone.
- Autosave handles edits and project changes during a write and tries to save pending changes when the app is hidden or closed.
- Clicking a knob or fader without moving it preserves redo history. Wheel and drag edits undo in a single step.

## [2.0.0]

### Changed
- **OpenStudio now runs on [Tauri](https://tauri.app) instead of Electron.** The app uses the webview of the system
  (WebView2 on Windows, WebKit on macOS and Linux) instead of shipping a browser of its own. Windows, files, the updater
  and the MCP server are written in Rust (`src-tauri/`); the interface and the audio engine are the same code as before.
  - Sample folders and recent files are taken over from the previous version. The theme, window layout, shortcuts and an
    unsaved autosave are not, as the old browser profile can't be read: save your work before updating.
  - The packages keep their names, so the in-app updater of earlier versions finds them.
  - The `.deb` and `.rpm` packages are now called `open-studio` and replace an installed `openstudio` 1.x package.
  - Building from source needs [Rust](https://rustup.rs) and, on Linux, WebKitGTK 4.1 (see the README).
  - MIDI input is opened by the native side, so it works the same in every webview, and devices can be plugged in at any time.

### Fixed
- **Work could be lost**: undoing or redoing after a save did not count as a change, *Open demo project* replaced unsaved
  work without asking (and Save then overwrote your project with the demo), edits made while a save was running were
  marked as saved, and a full disk during a save could destroy the project file, or stop autosave for good.
- **Failed saves, exports and imports are reported** instead of silently doing nothing.
- **Clips that don't start on a step play correctly**: audio clips off the grid (such as recorded takes) were silent, and
  pattern clips lost the notes before the next step.
- **Recording**: pressing Play right after Stop lost the new take, and the input device could stay open after Record was
  switched off.
- Dropping an `.osp` project on the window opens it.
- Unplugging or switching off a MIDI device releases the keys held on it.
- Dropping a sample on a multi-sample channel replaces its zones, which kept playing the old samples.
- *Reset* on a mixer track also routes it to the master again.
- FLAC and 16-bit WAV used a different scale for the two halves of the wave; they now decode to exactly the samples written.
- Dropping several files on the playlist or the channel rack adds all of them, and the playlist takes `.aiff`.
- Agents: bar numbers follow the time signature, and `~` in project paths is resolved.
- *Help → About* shows the version that is running.

## [1.0.2]

### Fixed
- **Play no longer rewinds the playhead**: pausing mid-step and hitting Play used to jump the playhead slightly
  back and replay the step you were already inside. Playback now resumes from the exact paused position — notes
  behind the resume point are skipped and the rest of the step keeps its exact timing — and seeking while playing
  continues from the exact target instead of snapping to the nearest grid line.
- **Piano-roll playhead in song mode**: the playhead was still invisible in song mode unless a clip of the edited
  pattern covered the play position, and a song with nothing placed (or everything muted) was completely silent.
  Song mode now falls back to the edited pattern when nothing can sound, so Play is never silent; the piano roll
  shows a full playhead while your pattern is playing and a dimmed ghost marker at the song position everywhere
  else, so it never disappears entirely.

## [1.0.1]

### Added
- **Initialization screen**: the app now shows a splash the moment it opens — a wordmark, an animated loading
  bar and a status line that follows the real boot stages ("Building the interface…" → "Loading instruments…" →
  "Ready") instead of sitting on a bare background while the interface builds and the instrument bank loads. It
  follows the active theme, fades out when the app is ready, a watchdog guarantees it can never stick, and the
  first-run dialogs (autosave recovery, the welcome tour) wait for it so they are never hidden behind it.
- **Fluid floating-window animations**: floating windows glide between their spots when they are collapsed,
  maximized, restored or moved by the app, glide back when leaving tiling mode, and pop in softly when opened.
  Dragging and resizing stay glued to the pointer. `prefers-reduced-motion` disables all of it.
- **Adjustable transition speed**: a Speed slider (Settings → Windows → Behaviour, 0–600 ms, default 220 ms)
  controls how quick and fluid window transitions are, shared by floating and tiling mode. The Animate checkbox
  now turns off both.

### Fixed
- **Piano-roll playhead in song mode**: the playhead only ever showed in pattern mode while playing, so there
  was no way to see where you were in the song. It now marks the play position in pattern mode at all times
  (including while paused), and in song mode it shows where you are inside whichever clip of the edited pattern
  is playing (respecting the clip's start and offset — the same mapping the live note recorder uses); when the
  pattern isn't playing it hides instead of pointing at a meaningless spot. The grid auto-scrolls to follow it
  while playing in both modes.
- The settings drawer no longer re-renders itself out from under a slider while you are dragging it.

## [1.0.0]

### Performance
- Undo history is capped by memory (~190 MB) as well as by steps, so big projects can't exhaust memory.
- Autosave stores samples as raw buffers instead of re-encoding every sample to base64 every 30 seconds.

### Fixed
- Dropping a file on a part of the window that doesn't take it no longer navigates the app away (losing the session);
  links open in the web browser.
- The master's safety limiter added ~1.1 dB of hidden gain to everything; playback and exports now match the master
  fader (about 1 dB quieter than before).
- The Compressor added up to ~10 dB of hidden gain (Web Audio's automatic makeup) on top of its Makeup knob; it is now
  unity below the threshold and Makeup is the real makeup. Projects that relied on it will play quieter — raise
  Makeup. The Limiter now holds its ceiling exactly instead of overshooting by up to 1 dB.
- Duplicating, copying and pasting notes keeps their mute state (and the new per-note pan and fine pitch).
- MIDI export left muted notes in.
- Mixer track names changed by an agent or by undo didn't show on the strip until the mixer was rebuilt.

### Added
- Linux packages for every release: **.deb and .rpm** (x64 and arm64) join the .AppImage files.
- **Open FL Studio projects (.flp)** from File → Open (FL Studio 11.5 – 21): channels, patterns and every note (with
  velocity, per-note pan and fine pitch), the playlist arrangement with track names, colours and muted tracks, tempo, and
  the mixer (insert names, colours, faders, pan, routing and recognisable effects). Layer channels play their children.
  FL-only plugins get a built-in stand-in chosen from the plugin and channel name (3x Osc → synth, Sytrus → FM, a "Pad"
  VST → a pad sound, "Kick" → the kick voice …); samples are found beside the project or in the FL Studio install, and
  audio clips whose file is missing are played by the stand-in. A report lists what was substituted. Agents can do the
  same with `open_project`.
- Notes can carry their own **pan** and **fine pitch** (cents).
- **Mod X / Mod Y** per note (event-lane choices in the piano roll): X moves the instrument's filter cutoff up to four
  octaves either way, Y its resonance; instruments without a filter get a per-note low-pass. Imported from FL projects.
- **Slide notes** (the slide button in the piano roll, or Tools → Toggle slide): instead of playing, a slide note
  glides the notes already sounding on its channel to its pitch over its length — chords keep their shape. Works on the
  synth, FM, organ, wavetable, plucked string, sampler and SoundFont instruments; FL slide notes import as slide notes.
- **Tempo automation**: right-click the tempo display → Create automation clip (or an agent's `create_automation` with
  target `{ kind: "tempo" }`). Playback, export, the song clock and the position slider all follow the tempo curve, and
  the tempo display shows the current tempo while the song plays. After a tempo clip ends the song keeps its last tempo.
- **Time signatures** (2/4, 3/4, 5/4, 6/8, 7/8, 12/8 … any n/2, n/4, n/8, n/16): the box beside the snap selector in the
  toolbar, or `set_project` `timeSig`. Bars, beats, grid lines, rulers, snapping, the bar:beat clock, the metronome,
  channel-rack pad groups and pattern lengths follow it; MIDI files carry it both ways, as do FL Studio projects.
  Changing it keeps every note where it is.
- **Piano-roll tools** (Tools menu): Arpeggiate (Alt+A: up, down, up-down, random; rate, gate, octaves), Strum (Alt+S),
  Chop (Alt+U), Flam, Articulate (staccato / short / tenuto), Snap pitches to scale, Limit to range, velocity fade
  in / out. Agents get the same through `transform_notes`.
- The piano roll's event lane switches between **Velocity, Pan and Fine pitch** (click its label).
- **Audio recording**: arm Record with Options → Record → "Audio into the playlist" (or right-click the record button),
  press Play, and the take lands in the playlist as an audio clip where you started, on a free track named "Audio".
  Takes are kept as lossless 32-bit float WAV, compensated for output latency, and undoable; pick the device under
  Options → Audio input. Record can capture notes, audio or both. **Loop recording**: with a loop on, every pass
  becomes its own take, stacked on new tracks with the earlier passes muted, ready to comp.
- **Accessibility**: knobs and mixer faders are focusable sliders (arrows, Shift for fine steps, Page Up / Down,
  Home / End, Delete to reset) that screen readers announce with their value; menus work from the keyboard (arrows,
  Right / Left for submenus, Enter); icon buttons, windows, editors and dialogs are named for assistive tech; dialogs
  take keyboard focus; the system's "reduce motion" setting turns animations off.
- **Keyboard shortcuts you can change**: Settings → Keys lists every app-wide command (transport, file, windows,
  patterns …) with its keys; add, remove or reset them, with clashes flagged. Menus and Help → Keyboard shortcuts show
  your keys. New bindable commands without a default: Record, Loop, Export MP3.
- **Mixer groups**: right-click a track → Group → 1-8. Grouped faders move together (by the same amount), and mute
  and solo switch the whole group; hold Alt to adjust one track alone. Agents: `update_mixer_track` `group`.
- **Pitch shifter** (±24 semitones and cents, adjustable grain), **pitch correction** (snaps a voice to the nearest
  note of a key and scale; speed from natural to the robotic hard-tune) and a 16-band **vocoder** (put it on the synth,
  pick the voice's mixer track as the modulator; formant shift, sibilance, release).
- **Sampler zones (multi-sample)**: Zones → "Add samples as zones…" maps several samples across the keyboard, each
  played from its own root key — the root is read from the file name ("Piano C4.wav") with its octave checked against
  the detected pitch, and key ranges meet halfway between roots. Right-click a zone on the key map to change its root,
  make it a soft / hard velocity layer, or remove it. Agents: `set_zones`.
- **Sampler**: root note, end point and a loop region (all draggable on the waveform), and **slicing** like FL Studio's
  Slicex — auto-slice at the hits (sensitivity presets), equal slices, or add / move / remove slice lines by hand;
  each slice plays from the root key up, and "Slices → pattern" writes the loop back as notes so it follows the tempo.
  Agents get `slice_sample`.
- **FLAC export** (File → Export audio (FLAC, lossless)…): about half the size of WAV, bit-identical audio. Agents
  can write `.flac` from `render_audio`.
- **MP3 export** (File → Export audio (MP3) → 320 / 256 / 192 kbps): a built-in encoder (no dependencies), with a
  gapless header so players trim the codec delay and the file is exactly as long as the song. Agents can write `.mp3`
  from `render_audio`.
- **File → Open recent**: the last 12 projects you opened or saved (also FL Studio projects); missing files are hidden.
- **Sample folders in the browser**: add the folders where your samples live (Browser → Sample folders → Add a
  folder…), browse them, click a file to hear it, double-click to make a sampler channel, or drag it into the playlist
  (an audio clip) or the channel rack (a new sampler, or onto a sampler to swap its sample). The app can only read
  audio files inside folders you added.
- The synth has **Mono / legato** and **Glide** (portamento): overlapping notes slide into each other without
  retriggering — 808 glides — with a new "808 Glide" preset.
- **Link to controller** (MIDI learn): right-click any knob, fader, effect parameter or the tempo → "Link to
  controller…", then move a knob or fader on your MIDI controller. Links are saved with the project, each gesture is
  one undo step, and Options → MIDI controller links lists and removes them.
- Mixer meters show a **peak hold** line and a latched **clip** indicator (click a meter to reset). Right-click a
  track with another one selected to **route the selected track into it** (only, or as an extra send), as in FL Studio.
- **Input monitoring**: hear your microphone or instrument through a mixer track (its effects and fader) — Options →
  Audio input → Monitor through the selected mixer track; works with or without recording.
- Audio clips can be **pitch-shifted** in semitones without changing their length (right-click → Pitch…).
- **Audio clips can follow the project tempo** (right-click → Follow the project tempo): *Stretch* keeps the pitch
  (WSOLA time-stretching), *Resample* speeds up and pitches up like a record. The loop's own tempo is guessed from
  its length; tempo automation is followed too. Agents: `update_clips` `stretch`.
- **Drop files anywhere**: a project (.osp or FL Studio .flp) opens, a MIDI file is imported, audio becomes sampler
  channels. Dropping a MIDI file on the piano roll writes its notes into the channel being edited, where you drop it.
- **File → New from template**: twelve styles (house, techno, trance, trap, hip-hop, lo-fi, pop, rock, drum & bass,
  synthwave, funk, ambient), each with a matching set of instruments on their own mixer tracks, reverb and delay
  buses, a master chain, tempo and swing.
- **Render to audio clip** (right-click pattern or audio clips): renders them, through their mixer tracks, into one
  audio clip and mutes the originals — FL Studio's consolidate / freeze. Agents: `edit_clips` render_to_audio.
- **Wavetable synth**: six morphing tables (basic shapes, pulse width, harmonic sweep, vowels, digital, organ drawbars)
  with a position envelope and LFO, unison and a filter, plus 8 presets (Morph Pad, Choir Vowels, Growl Bass …).
- **Volume shaper**: tempo-synced pumps and gates (Pump 1/4 and 1/2, Gate 1/8 and 1/16, Offbeat, Trance 3+3+2,
  Stutter 1/32) with depth and smoothing — locked to the song by the scheduler, in playback and export alike.
- **Sidechain compressor**: duck a track from another mixer track's output (the kick pumping the bass and pads):
  pick the key input in its effect window; threshold, ratio, maximum reduction and release. The **Gate** now has a
  real envelope follower (instant open, hold, release) instead of a smoothed average.
- **Playlist**: named **time markers** (right-click the ruler: add, jump to, loop between markers; click a marker to
  jump, double-click to rename), **Split by channel** for pattern clips, and audio-clip **gain, fade in / out and
  reverse** (right-click an audio clip). Agents: `markers`, `edit_clips` split_by_channel, `update_clips` fades.
- **Export stems** (File menu, Ctrl+Shift+R): one WAV per used mixer track (post-fader) plus the master, into a folder
  you pick — FL Studio's "split mixer tracks". Rendered in one pass for up to 15 tracks. Agents: `export_stems`.
- **Effect windows**: clicking an effect in the mixer opens its editor in its own window (like FL Studio's plugin
  windows), with a power switch and Reset.
- **New effects**: a 7-band **Parametric EQ** with a response graph you drag directly (wheel = Q, double-click = reset)
  over a live spectrum; a **Spectrum analyser**; a **Gate**; a 3-band **Multiband compressor**; and a **ping-pong**
  mode for the Delay.
- Exported MIDI files include tempo automation as tempo changes.
- Mixer inserts can be taken **off the master** (Sends → "→ Master"), as in FL Studio, so a track can feed a bus only.

## [0.5.0]

### Changed
- Releases now build automatically after a version-bump change reaches `main`, and the release workflow rejects duplicate or
  non-increasing package versions.
### Added
- Agent quickstarts for **Codex**, **Google Antigravity** and **Pi** in Settings → Agents, next to Claude Code and OpenCode: copy
  the prompt, paste it into the agent, and it registers OpenStudio's MCP server in its own config (`codex mcp add`,
  Antigravity's `mcp_config.json` with the `serverUrl` key it requires, `pi mcp add`). Setup for each is in
  [docs/AGENTS.md](docs/AGENTS.md).

### Fixed
- **FM synth:** presets with a stacked second modulator (FM Lead, FM Slap Bass, FM Pad, Metallic Pad) played out of tune and
  inharmonic — FM Lead's A4 came out near 63 Hz. When one modulator's ratio is a multiple of the next, the stacked modulator carries
  a DC offset that shifts the carrier's pitch; it is now filtered out before it reaches the carrier.
- **Plucked strings** sounded like a buzzy wire rather than a guitar or bass: the pluck was white noise (every harmonic as loud as
  the fundamental) and the highs barely decayed. The string is now plucked with a triangle shape at the pick position plus a little
  noise, low-passed relative to the pitch, and a loss filter makes the highs die away faster than the fundamental. The upright bass
  now has its energy at the fundamental instead of 1–8 kHz.
- **Subtractive synth:** the filter envelope started wide open and closed during the attack, so slow pads and brass got darker as they
  faded in. It now opens over the attack and closes over the decay.
- **Ride, crash and tambourine** are rebuilt from 808-style metallic oscillators: the ride was a buzzy five-note chord, the crash plain
  hiss that died in under a second, and the tambourine filtered noise with no jingle.
- Choir Pad uses the vocal waveform (it was triangle waves, which sound like a flute), and the synth E Piano has a tine and a filter
  bark instead of a bare sine.

## [0.4.0]

### Added
- **Agents write songs, not loops.** A producer toolset for MCP agents: `setup_song` (12 styles → instruments, routing, reverb and
  delay buses, master chain), `build_song` (a full arrangement in a real song form with fills, crashes, risers and impacts),
  `compose` (key-aware drums, bass, voice-led chords, arpeggios and motif-based melodies), `arrange`, `analyze_song` (a critic that
  works from the notes: key, chords per bar, register clashes, dynamics, form, repetition — each warning with a fix), `auto_mix`
  (role-based mix, calibrated from per-channel stem renders), `music_theory` and `songwriting_guide`. `render_audio` can report
  per-channel stems and masking. The server instructions teach the workflow. See [docs/AGENTS.md](docs/AGENTS.md).
- **New instruments:** FM synth, tonewheel organ (drawbars, percussion, rotary), Karplus-Strong plucked strings (guitar, harp, koto,
  banjo, …) and a Sound FX generator (risers, impacts, sweeps, whooshes, lasers, vinyl crackle, ocean, …), each with presets;
  ~25 new synth presets; the subtractive synth gains a sub oscillator, noise, 24 dB filter, key tracking, drive, vibrato, filter LFO and
  seven new waveforms (pulse widths, vocal, reed, glass, organ, hollow).
- **13 new synthesized drum voices:** 808 and punchy kicks, 808 and fat snares, snap, rimshot, conga, bongo, wood block, triangle,
  cabasa, pedal hat, ride bell (26 in total). Drum noise starts at a random point each hit, so hats no longer repeat sample-identically.
- Transport: a back-to-start button, a solid green Play while running (ring while paused), a PLAYING / PAUSED / STOPPED indicator,
  and a song-position slider in the second toolbar row — click or drag to jump, arrow keys to nudge, with elapsed and total time,
  bar lines and the loop region. In pattern mode it follows the pattern.
- Channel settings: a preset menu for every generator, and the window grows to show all of a big engine's controls.
- Channels have a `role` (kick, bass, chords, pad, lead, fx …) that agents use; it is guessed from the instrument when unset.
- `npm run test:e2e` renders every drum voice and preset offline and checks level, NaN and tuning.

### Fixed
- Linux AppImages ship a statically-linked runtime, so downloads run without `libfuse2` installed.
- Undo and redo no longer stop playback.
- A 100% wet effect (send buses) is now fully wet; before, 30% of the dry signal always leaked through.

### Performance
- The audio engine builds mixer strips on first use instead of all 126 up front (~1,100 audio nodes, including 252 analysers the
  browser keeps processing, for every project and every offline render).
- The scheduler computes each pattern's length once per tick, not once per clip per step (every note was visited each time).
- Offline renders can cover a window of the song, so analysis of one section does not render the whole thing.

- First-launch welcome dialog: recommends tiling mode (floating stays the default) and points to Settings, update checks and the MCP server.

### Changed
- Existing synth channels get key tracking (0.3), so cutoff follows the note a little: bass and high notes of one patch are closer in brightness.
- Exporting audio shows a progress bar with a percentage, and the export can be cancelled.
- Menu-bar menus (File, Edit, View…) open on hover instead of needing a click, and close by themselves when the pointer leaves both the word and its menu.
- The project-name box in the toolbar is the same height as the snap and pattern controls.
- The toolbar's project-name box shows only the project name; hover hints are a tooltip beside the cursor instead of text inside that box.
- Help → Agents (MCP server)… opens Settings → Agents instead of a dialog.
- Update check failures against a private repository now say so.

### Removed
- The "Agents ready" indicator in the toolbar (Help → Agents (MCP server)… is unchanged).

## [0.3.0]

### Added
- Tiling window manager mode modelled on niri (**Alt+T**): windows tile in columns on a sideways-scrolling strip and are driven
  from the keyboard. Each window type has a preferred shape and a content-aware ideal size, so the window you are working in
  grows to fit and the rest make room; windows open next to the ones they belong with. Every binding, the modifier key, gaps
  and behaviour are configurable in **Settings → Windows & keys**.
- Theming: every interface colour is derived from a theme's base colours. 12 preset themes (including light ones),
  10 accent palettes and custom colours in a new **Settings** drawer (gear button, **Ctrl+,**).
- Wallpapers: 8 preset images, gradients, solid colours or your own image (with fit, dim and blur), plus
  **Theme from wallpaper**, which builds a matching theme from the image's colours.
- MCP server (Streamable HTTP on `127.0.0.1:6736/mcp`, plus a stdio bridge) with tools for everything a person can do:
  projects and files, transport, channels, patterns and notes, playlist, mixer and effects, automation, MIDI import/export,
  offline rendering with audio analysis, screenshots and window control. Every call is an undo step. See `docs/AGENTS.md`.
- Four new drum kit voices (ride, shaker, tambourine, clave) and 13 new synth presets across three new families (Keys, Bells, Brass), including Supersaw, Acid Bass and Choir Pad.
- Toolbar indicator and Help → Agents dialog for the MCP server.
- In-app updates: **Help → Check for updates…** (and a quiet check on startup) finds the newest GitHub release and installs it in one click — the AppImage / Windows portable exe is replaced in place and the app restarts; macOS opens the downloaded .dmg. Downloads are verified against GitHub's SHA-256 digest.

### Changed
- Mixer: the dB scale sits in its own column at positions that match the fader curve, and faders and meters stretch with the window.
- Slim overlay scrollbars keep the piano keys, track headers and mixer master strip aligned with their grids; the mouse wheel
  scrolls the mixer and editor toolbars sideways, so no touchpad is needed.
- Toolbars never wrap: the main toolbar hides lower-priority items on narrow windows (it fits from 960 px), editor
  toolbars scroll. Windows also shrink in height with the app window, and default layouts always open fully on screen.
- The keyboard shortcuts page (F1) is grouped into sections with key caps and lists the tiling bindings.

### Fixed
- MCP server: replies now wait until the request body has been fully read (unread bodies are drained, up to a 64 MB cap), so one rejected or oversized request can no longer reset the keep-alive connection and take the client's next request down with it; oversized requests get a 413, and JSON-RPC ids that are not strings or numbers are rejected with a protocol error.
- MCP stdio bridge: forwarded requests time out after six minutes (override with `OPENSTUDIO_MCP_TIMEOUT_MS`) instead of hanging forever when the app dies mid-call.

## [0.2.0]

### Added
- SoundFont engine with 261 General MIDI instruments and 13 drum kits (GeneralUser GS), including a kit-aware piano roll.
- Audio clips (with waveforms), automation clips and an automation editor, playlist loop region, swing.
- Mixer sends with feedback protection; chorus, phaser, limiter and stereo-width effects; a better reverb.
- Piano roll mute/slice tools, quantize and scale highlighting; synth unison.
- MIDI keyboard input and MIDI file export.
- Unit tests, an end-to-end smoke test, ESLint and CI; open-source project files.

### Changed
- Flat, calmer UI with one consistent icon set; master meter and audio status in the toolbar.
- Application moved to the repository root; the large instrument bank is downloaded with `npm run assets`.

## [0.1.0]

### Added
- First playable version: toolbar, channel rack, piano roll, playlist, mixer, browser, synthesized drums and synth,
  undo/redo, project files and WAV export.
