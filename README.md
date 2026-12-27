# OpenStudio

An open-source, pattern-based digital audio workstation for the desktop — a familiar step-sequencer /
piano-roll / playlist / mixer workflow built with **Tauri** and the **Web Audio API**. The interface is plain ES modules, with no bundler.

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![OpenStudio](docs/screenshot.png)

> **Stable and current: [v2.1.0](https://github.com/Ember2819/openstudio/releases/tag/v2.1.0)** — ready-made
> packages for Windows, macOS and Linux (`.exe`, `.dmg`, `.AppImage`, `.deb` and `.rpm`) on the
> [releases page](https://github.com/Ember2819/openstudio/releases). See [what's new](CHANGELOG.md).

## Features

**Sound**
- 261 General MIDI instruments and 13 drum kits (TR-808/909, Electronic, Jazz, Orchestral, …) from the
  [GeneralUser GS](assets/CREDITS.md) SoundFont, played by a built-in sampler engine (velocity, loops, envelopes,
  filters, vibrato, hi-hat choke).
- Built-in generators with presets: a subtractive synth (dual oscillator, 11 waveforms, unison, sub, 12/24 dB filter,
  LFO, mono / legato with glide for 808 slides), a wavetable synth (morphing tables with position envelope / LFO), an
  FM synth, a tonewheel organ, Karplus-Strong plucked strings and a Sound FX generator (risers, impacts, sweeps,
  textures); 26 synthesized drum voices (808, punchy, acoustic-style); and a sampler for your own audio (root note,
  start / end, loop region, Slicex-style slicing at the hits, and multi-sample key / velocity zones).
- **Channel settings**. Drag a point to shape the volume envelope, sweep a wavetable, adjust the pick
  position or pull down the organ drawbars. The keyboard follows the selected instrument. Press near
  the bottom of a key for more velocity, or use the arrow keys and hold Space to play. When note recording
  is armed, it records through the same input as a MIDI controller.
- **Instrument presets**. Use the arrows beside the sound name to audition the next or previous patch.
  Save settings from any of the six built-in generators under **My presets** in the Browser. Drag a sound
  to the rack to add it, or Shift-drop a preset on the same kind of generator to keep the channel's notes
  and mixer route. Saved sounds are local. Projects keep a copy of their settings.
- **Drum pads** with two banks of 16 pads, up to 32 layers per pad, MIDI learn, choke groups and individual
  mixer outputs. Choose **Add → Drum pads** for a playable starter kit or build one from samples. Drop files onto
  a pad to replace consecutive sounds. Shift-drop to layer them on one pad. Drop onto the rack channel to fill
  only empty pads.
- Mixer effects, each in its own window: parametric EQ (graphical, with a live spectrum), spectrum analyser, reverb,
  delay (stereo, mono or ping-pong), chorus, phaser, flanger, tremolo, distortion, bitcrusher, filter, 3-band EQ, compressor,
  multiband compressor, sidechain compressor, volume shaper (tempo-synced pumps and gates), gate, limiter, stereo width,
  pitch shifter, pitch correction (key / scale, from natural to robot) and a 16-band vocoder.
- **Effect presets and A/B**. Save a setting to **My presets** or browse the factory patches under
  **Effect presets**. Drag one to an empty mixer slot to add it or to a matching effect to change
  the active settings. The first switch to B copies A. Click A or B to compare. The arrow between
  them copies the active settings over the other bank. Both stay in the project. Your slot blend,
  bypass state, sidechain input and automation stay in place.
- **Parametric EQ** starts flat. Drag any of seven numbered bands for frequency and gain. Hold Ctrl
  or Cmd to keep the frequency fixed, Alt to keep the gain fixed, or Shift to listen without editing.
  Scroll over a band for Q. Select its number to change filter shape, bypass it or choose a cut slope
  from 12 to 48 dB/octave. Double-click the point to reset one band. **Peak hold** and **Freeze** work
  on the spectrum while the music and controls stay live.
- **Delay** follows the song tempo in Sync mode, including changes from automation. Choose a straight,
  dotted or triplet division, or switch to Free and tap the time in milliseconds. Drag the repeat graph
  horizontally for time or vertically for feedback. The two rows show the left and right repeats before filtering.
- **Compressor and limiter**. History shows six seconds of input, output and gain reduction. Click a
  reading to hide its trace, or freeze the display and point to a transient. Switch to Curve to see
  how a steady input maps to the output. Drag the graph to set the threshold or ceiling. The final
  master limiter caps sample peaks at −2 dB before encoding. It does not measure intersample peaks.
- **Multiband compressor**. Drag a divider to set a crossover. Select Low, Mid or High to adjust
  that band’s gain, bypass it or mute it. Hold **Listen** to isolate it. The three compressors share
  settings initially. Click **Linked controls** to give the selected band its own threshold, ratio,
  knee, attack and release, starting from the current settings. Its meter shows the gain reduction.

**Workflow**
- **Open FL Studio projects** with File → Open or drop an `.flp` or zipped project onto the workspace.
  Choose the project and arrangement when there are several. Patterns, clips, groups, markers, channels
  and mixer routing transfer. Zipped projects use their included samples. For loose `.flp` files use
  File → Open to look beside the project. If audio is missing, search your Browser folders, drop a
  batch of files or choose a replacement for a single row. Unresolved sounds use substitutes. The
  import report lists missing sounds and unsupported plugins. Plugin settings and automation clips
  stay in the source, and later meter changes appear as markers. Save the result as `.osp`.
- **Channel rack** with swing, mute/solo and routing to all 500 mixer inserts. Click a melody preview to open
  the piano roll, or change the display under **View**. Turn on **Mute removed steps** to restore hits with
  their original timing and velocity. Tab to the grid, move with the arrows and press **Space** to toggle
  a step. **Escape** returns Space to playback.
- **Sample editor**. Choose **Edit sample** in the sampler or a drum layer, or right-click a project sample
  or audio clip. Drag to select, Shift-drag to move and use the wheel to zoom. Enter exact frames or milliseconds
  for the selection and fades. Compare the original with the edit, loop it, trim silence, change channels,
  reverse, remove DC offset or normalize. **Create copy** saves a 32-bit float WAV in the project and can point
  one clip, sampler or layer at it. Other uses of the source stay unchanged.
- **Zone map**. Shift-drop samples on the sampler waveform or choose **Zones → Add samples as zones**.
  Select **Map** to adjust key and velocity ranges, or right-click a layer on the keyboard strip.
  Drag a rectangle or its edges. Right-click a key to set the root. Choose **Play layer** to isolate
  a sample and **Play map** to hear the stack. **Split velocities** divides a stack from soft to hard
  in list order. The map supports [tagged library filenames and WAV instrument fields](docs/AGENTS.md#map-a-sampled-instrument).
- **Drum editor**. Hit higher on a pad for more velocity or turn on **Full velocity**. In **Layers**, use
  **Spread** to split the velocity range, or overlap ranges and play them together, round robin or at random.
  **Learn** assigns one MIDI note. **Kit → Learn bank** takes 16 distinct notes as one undoable change.
  To stop an open hat with a closed hat, set **Cut** on the closed hat and **Cut by** on the open hat to the
  same nonzero group. **Page Up/Down** switches banks and the arrows move between pads.
- **Graph** edits velocity, pan, pitch, fine pitch, modulation or step timing. Drag to draw, right-drag to
  ramp, Ctrl-drag to adjust the whole row, or Alt-drag to reset. A right-click resets a single step.
  Use Left/Right to visit hits, Up/Down to adjust the value and Delete to reset it.
- **Piano roll** with a playable keyboard, all 128 MIDI pitches, scale highlighting, chord stamps, slides and
  ghost notes. Double right-click a ghost to switch channels, or enable **Editable ghost notes** with **Ctrl+Alt+V**.
  Double-click a note to edit its exact position and properties. Tab to the grid to browse notes, then use
  **Space** to select, **Enter** to edit or **Insert** to add. The wheel over the channel name switches between
  parts with notes. Hold **Ctrl** to include empty parts.
- **Piano roll tools** preview quantization strength and swing (**Alt+Q**), humanization, arpeggios, strums,
  chops and pitch limits. Apply the displayed take as one undo step. **Shift+Q** quantizes just the starts.
- **Scale** can highlight a key or snap drawing, typing, MIDI input and on-screen keys independently.
  Scale triads and sevenths follow the key. Named chord stamps retain their intervals. Drums and slices
  keep their original keys. Right-click the toolbar keyboard to adjust live snapping even with the roll closed.
- **Event lane** for velocity, pan, mod X, mod Y and fine pitch. Drag its divider to resize it. **Shift+Enter**
  hides or restores it. Right-drag to draw a ramp, Shift-drag a single chord voice or Alt-scroll on a note to adjust its velocity. Tab to the lane and
  use Left/Right to visit individual notes and Up/Down to change their values.
- **Playlist** with pattern, audio and automation clips, time markers, loop regions, split by channel, fades,
  gain, pan, reverse and tempo-following (stretch or resample). Mute, solo or route a track from its header.
  Double-click an audio clip to set its own mixer output, or right-click a clip title to route several
  selected recordings at once. Choose **Follow track** to use the output of the lane again.
  Group selected clips with **Ctrl+G**, ungroup with **Ctrl+Shift+G** and duplicate independently with **Ctrl+B**.
  Tab to the clip list and use the arrows to visit clips by time or track. **Shift** and arrows move a selection.
  **F2** edits placement and trim. **Enter** opens the source. Use **Ctrl+Shift+L** to set a precise ruler range,
  then **Ctrl+Insert** to insert space, **Ctrl+Delete** to close the gap or **Ctrl+Shift+B** to repeat the section.
- **Song overview**. Drag the box above the Playlist to pan, pull its edges to zoom, or Shift-drag
  across the bars you want to see. Double-click to fit the song. With the overview focused, use the
  arrows to move a bar, **+** and **−** to zoom and **Enter** to fit.
- **Follow**. Use the button on either timeline or **Scroll Lock** to follow playback in the Playlist,
  Piano roll and Channel rack. Right-click the button for page turns or continuous scrolling. Moving
  the view by hand while playing pauses following. Click **Follow** to resume or stop and restart.
- **Fit tempo**. Right-click an audio clip and choose **Detect tempo and fit**, or use **Fit tempo**
  inside clip properties. Compare pulse estimates from the first 90 seconds, tap along to the source
  or type the intended length in bars. Choose whether pitch follows speed. Fitting preserves trims and
  fades. The Playlist action can also set the base project tempo and leave the clip alone.
- **Editing** in either timeline. Draw places one item, Paint repeats it, Shift-drag copies it, and a right-drag
  erases notes and regular clips along the pointer path. Click **Fit** for the entire arrangement or pattern. Shift-click it to zoom
  to the selection. Use **Shift+4** to return to the previous view.
- **Mixer** with 500 inserts, ten effect slots each, and stereo meters with resettable peaks. Filter to
  **Used** or choose **Compact** to fit more strips. **Ctrl+G** finds an insert by number, name, input or
  effect. The same search is available when choosing destinations for channels, audio tracks, pads, sends
  and sidechains. Click a level for exact dB entry. Shift-select a range
  or Ctrl-click individual headers to move faders together. Alt isolates one control. **F2** renames and colors
  tracks. **Alt+←/→** reorders them with all their routing. Eight fader groups are saved with the project.
- **Routing**. Select the source and click **Send** below the destination. Shift-click for that destination
  only, or right-click to add a sidechain. Click an input to find its source. Drag effects from the Browser into
  the rack. Drag between slots or use **Alt+↑/↓** to swap effects with their automation and MIDI links.
  Bypass the whole chain or blend each effect separately. Parallel paths compensate for processing delays.
- **Automation** for knobs, faders, tempo and instrument or effect parameters. Right-click a control to create
  a curve over the Playlist range or the whole arrangement, reopen one or link a MIDI controller.
  In the Playlist, drag round points or diamond handles, right-click to add a point or **Shift** and right-click
  to divide a curve without changing its sound. **Paint** draws a point per grid line. Use **Delete** to erase a clip.
  Reuse curves from the Project browser or choose **Make unique** on a clip title to change just one copy.
- **Curve editor** with exact bar and step times, control units or 0–1 values, eight segment shapes and adjustable
  bend or repetition count. Use **Slide** to move following points together. In the length menu choose **Stretch**
  to scale their timing. **Trim or extend** keeps the remaining points at their original positions.
- **Playback** resumes sustained instruments when you start inside a note, including at a loop boundary.
  Drum hits stay on their original attacks. Toggle this under **Options → Resume held notes on seek**.
  Range exports always include held instruments. Synth oscillators and modulation restart their phase.
- **Recording** from MIDI, the typing keyboard, the on-screen piano or an audio input. Open the arrow beside
  Record to choose note timing, check input levels, select left, right or stereo, set monitoring and route
  the recording to a mixer insert. **Ctrl+P** toggles the count-in. **Ctrl+I** waits for the first note instead.
  To punch in, Shift-drag a range on the Playlist ruler and choose **Punch in / out** from Record. Enable
  Loop for multiple passes. Material before the range stays out of the recording.
- **Recover played notes** from Tools or the Record menu, even if you forgot to arm recording.
  Choose a phrase or the last 2, 5, 10, 20 or 30 minutes. Filter to one instrument or keep all parts,
  listen and recover a new pattern, or layer on or append to the current pattern. The score log holds
  up to 50,000 played notes in memory and clears on project changes or exit. Turn it off under Tools.
  Recovery uses the current project tempo and includes MIDI sustain.
- **Compare takes** with **Shift+T** on a loop recording. Use ↑ and ↓ to change passes, Space to listen, or
  **Hear current edit** to compare at the same position. Drag across a waveform, type bar and step positions
  or use **Playlist range**. **Use phrase** switches just that section. **Whole** selects a complete pass.
  Escape cancels. To compare existing recordings, select overlapping audio clips and right-click one to stack them.
- **Browser** with All, Project, Files and Starred views. **Ctrl+F** searches instruments, effects, project
  items and subfolders of your sample folders, including closed folders. Try `kick OR "floor tom" -room`.
  Press **↓** to focus a result, **F3** for the next one, **Space** to preview, **Enter** to add or
  <kbd>*</kbd> to star it. Favorites persist across sessions.
- **Sample preview** shows the waveform, duration, channels and sample rate. Click to hear up to five seconds,
  **Alt+click** for the full file, or drag along the waveform to start anywhere. The Browser menu can play
  full samples by default or audition as you navigate. Click the pencil to edit a copy before importing.
- **Accessibility & remappable shortcuts** — knobs, faders and menus are focusable sliders that screen readers announce
  with their value, every dialog is reachable from the keyboard, the system's "reduce motion" setting turns animations
  off, and **Settings → Keys** lets you add, remove or reset the keys of any command (with clash detection).
- **Export** a song, pattern or range to WAV (16/24-bit PCM or 32-bit float), FLAC (16/24-bit), MP3 (128–320 kbps) or separate mixer stems. Drag across the overview to trim a selection, then leave, cut or wrap its release. MIDI export is available from Quick export.
- **Projects** use `.osp` files with recent files and undo/redo. OpenStudio checks unsaved work every
  30 seconds for crash recovery. If you close the recovery prompt, reopen it from **File → Project backups**.
  Keep a labelled copy there or turn on automatic history every 5, 10 or 15 minutes. History is off by default.
  Automatic history retains the most recent 12 copies up to 256 MiB across projects. Kept and interrupted
  copies stay until deleted. All backups are local to this app profile. Opening one creates an unsaved copy,
  and Save asks for a destination.
- **Agents** can read your highlighted notes and clips through the [MCP server](docs/AGENTS.md),
  edit a selection, preview a batch of changes, or apply a batch in one undo step. They can also
  arrange patterns, compare measured stems and request a short stereo WAV preview of a render.
  In **Settings → Agents**, copy the connection details, review recent activity, allow edits, restrict
  access to inspection and mix measurements, or pause tool calls and live resources.

**Desktop**
- **Theming** — 13 preset themes (including the new Studio default and three light themes), 10 accent palettes and custom colours in a Settings drawer
  (gear button, <kbd>Ctrl</kbd>+<kbd>,</kbd>); 8 preset wallpapers, gradients, solid colours or your own image (with fit,
  dim and blur), plus **Theme from wallpaper**, which builds a matching theme from an image's colours.
- **Tiling or floating layout** — niri-style tiling (**Alt+T**): windows tile in columns on a sideways-scrolling strip,
  the window you're working in grows to fit and the others make room; every binding, the gaps, centre-focus and each
  window's preferred shape are configurable in **Settings → Windows & keys**. The default workspace fits the rack
  above the Playlist until you move or resize either window. Existing layouts are preserved. Use **View → Reset window
  layout** to try the new arrangement.
- **In-app updates** — **Help → Check for updates…** finds the newest GitHub release and installs it in one click, with
  SHA-256 verification; Linux AppImages ship a statically-linked runtime so they run without `libfuse2`.
- **Transport** with keyboard tempo entry, playback status, a draggable song-position slider and stereo meters.
  Double-click the tempo to type a value or press **Shift+↑/↓** on it for tenths of a BPM.
  Right-click for **Tap tempo**. Tap with the mouse or Space, adjust half or double time if needed,
  then choose **Set tempo** to apply the result in one undo step.

## Screenshots

**Channel rack & mixer** — step sequencing with swing, mute/solo and mixer routing, beside a 500-insert mixer with
sends and stereo meters.

![Channel rack and mixer](docs/channel-rack-and-mixer.png)

**Piano roll** — paint notes, edit a chord voice in the event lane and fit a selection to the window.

![Piano roll](docs/piano-roll.png)

**Theming** — pick a preset theme, accent and colours, and match the whole UI to your wallpaper in one click.

![Themes and wallpaper](docs/themes-and-wallpaper.png)

**Layout** — floating or tiling, with per-window shape presets, gaps and centre-focus behaviour you can tune.

![Tiling and window shapes](docs/layout-and-window-shapes.png)

**Browser & wallpapers** — browse instruments, drum kits and project content beside the wallpaper picker.

![Browser and wallpaper picker](docs/browser-and-wallpaper-picker.png)

## Getting started

Requirements: [Node.js](https://nodejs.org) 22 or newer, [Rust](https://rustup.rs) 1.88 or newer, and on Linux the
development packages of WebKitGTK 4.1 and ALSA:

```bash
# Debian / Ubuntu
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libasound2-dev gstreamer1.0-plugins-good
# Fedora
sudo dnf install gcc webkit2gtk4.1-devel alsa-lib-devel gstreamer1-plugins-good
# Arch
sudo pacman -S --needed base-devel webkit2gtk-4.1 alsa-lib gst-plugins-good
```

macOS needs the Xcode command line tools (`xcode-select --install`); Windows needs the
[C++ build tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) and the WebView2 runtime (part of
Windows 11 and of up-to-date Windows 10).

```bash
git clone <this repository>
cd openstudio
npm start
```

That's it. Before launching, `npm start` installs the npm dependencies and the ~31 MB checksum-verified GeneralUser GS instrument bank if they are missing, and names any system library you still need (the `prestart` hook in `scripts/ensure.mjs`). The first start compiles the native side, which takes some minutes; after that only what changed is compiled. On a machine without Node.js or Rust, run `./start.sh` instead: it installs those and the libraries first (apt, dnf, pacman or Homebrew), then starts the app.

Then choose **File → Open demo project**, press <kbd>Space</kbd> to play, and <kbd>F1</kbd> for shortcuts.

### Handy keys

| Key | Action |
| --- | --- |
| <kbd>Space</kbd> | Play / pause |
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | Find commands, shortcuts, patterns, automation, markers, channels and inserts |
| <kbd>Ctrl</kbd>+<kbd>T</kbd> | Toggle the typing piano. External MIDI stays active. |
| <kbd>P</kbd> <kbd>B</kbd> <kbd>D</kbd> <kbd>T</kbd> <kbd>C</kbd> <kbd>E</kbd> | Draw, Paint, Delete, Mute, Slice, Select with the typing piano off |
| <kbd>S</kbd> / <kbd>N</kbd> | Slip in the playlist / Drum paint in the piano roll with the typing piano off |
| <kbd>Page Up</kbd> / <kbd>Page Down</kbd> | Zoom in / out in either timeline |
| <kbd>Scroll Lock</kbd> | Toggle playback scrolling |
| <kbd>F5</kbd> <kbd>F6</kbd> <kbd>F7</kbd> <kbd>F9</kbd> | Playlist, Channel rack, Piano roll, Mixer |
| <kbd>Z</kbd>…<kbd>M</kbd> / <kbd>Q</kbd>…<kbd>U</kbd> | Play the selected channel from the keyboard |
| <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Y</kbd> | Undo / redo |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> / <kbd>O</kbd> / <kbd>R</kbd> | Save, open, quick WAV export |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd> | Export audio with range, tail, format and effect settings |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> | Quick WAV stems plus the master |
| Right-click a knob | Create or edit automation, or link a controller |

## Agents (MCP)

OpenStudio serves the Model Context Protocol on `http://127.0.0.1:6736/mcp` while it runs (this computer only;
`--no-mcp` turns it off), so an AI agent can compose, arrange, mix and export in the open app while you watch.

**Quick setup:** download the OpenStudio app from the [releases page](https://github.com/Ember2819/openstudio/releases),
then copy this prompt into your coding agent (Claude Code, Codex, OpenCode, Antigravity, Pi, Cursor, …) and it will connect itself:

````text
Set up OpenStudio (an open-source DAW) so you can work on music projects in it through its built-in MCP server.

1. Find the OpenStudio app I downloaded (look in Downloads and the usual app locations: OpenStudio-*.exe,
   OpenStudio-*.AppImage, OpenStudio.app) and launch it. If you can't find it, ask me where it is. Linux AppImages
   may need `chmod +x` first. Leave it running.
2. Check that http://127.0.0.1:6736/mcp is up: POST a JSON-RPC `ping` to it. If the port is busy, the app prints
   `[mcp] listening on <url>` on start-up; use that URL instead.
3. Register it as an MCP server named "openstudio" (Streamable HTTP, no auth) in whichever way YOUR client supports.
   For Claude Code: `claude mcp add --transport http openstudio http://127.0.0.1:6736/mcp`. For OpenCode: add
   `"mcp": { "openstudio": { "type": "remote", "url": "http://127.0.0.1:6736/mcp", "enabled": true } }` to
   `~/.config/opencode/opencode.json` and restart it. For Codex: `codex mcp add openstudio --url http://127.0.0.1:6736/mcp`.
   For Pi: `pi mcp add openstudio --url http://127.0.0.1:6736/mcp`. For Antigravity: add
   `"mcpServers": { "openstudio": { "serverUrl": "http://127.0.0.1:6736/mcp" } }` to `~/.gemini/config/mcp_config.json`
   (it needs `serverUrl`, not `url`) and refresh its MCP servers. For other clients with a JSON
   config: `{ "mcpServers": { "openstudio": { "url": "http://127.0.0.1:6736/mcp" } } }`. If your client only
   supports stdio MCP servers, use the bridge in the OpenStudio repo instead:
   `node scripts/mcp-stdio.mjs --launch` (clone https://github.com/Ember2819/openstudio if needed).
4. Reload or restart yourself if your client needs that to pick up new MCP servers, then confirm the `openstudio`
   tools are available (e.g. call `get_project`).
5. Read https://github.com/Ember2819/openstudio/blob/main/docs/AGENTS.md for the tool list and conventions
   (there are 16 steps per bar in 4/4 and MIDI 60 is C5). Use `render_audio` for mix measurements.
   Its optional `audioPreview` sends a short stereo WAV to clients with audio support.
6. Tell me when it works, then ask what I'd like to make. Don't overwrite my unsaved work.
````

More setup options, the tool list and the security model are in [docs/AGENTS.md](docs/AGENTS.md).

## Development

```bash
npm run lint        # ESLint
npm test            # unit tests (node:test) — store, automation, MIDI writer, SoundFont parser
npm run test:native # Rust unit tests (files, updater, MCP server)
npm run test:e2e    # launches the real app headlessly and smoke-tests playback, mixing, export
npm run test:e2e:mcp # drives the real app through its MCP server with the official client
```

The app is plain ES modules loaded straight by the system's webview — edit a file and restart. A headless screenshot /
scripting harness is built into debug builds (see [CONTRIBUTING](CONTRIBUTING.md#debugging-and-screenshots)).
For a tour of the code read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Limitations

Plugin (VST/CLAP) hosting, plugin settings and automation clips in imported FL Studio projects, and many of the
commercial DAWs' bundled instruments and effects are not implemented. OpenStudio is an independent project and is not
affiliated with, endorsed by, or derived from any commercial DAW; product names mentioned in this repository belong to
their respective owners.

## Contributing

Bug reports, ideas and pull requests are welcome — start with [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

Code: [MIT](LICENSE). Audio assets are covered by their own licenses — see [assets/CREDITS.md](assets/CREDITS.md).
