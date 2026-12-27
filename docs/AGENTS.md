# Working with AI agents (MCP)

OpenStudio runs a [Model Context Protocol](https://modelcontextprotocol.io) server. Connect an MCP client
to work in the open project. Use tools for individual operations, read resources for current project
context, or choose a review prompt in a client that supports them.

Most project edits are undoable with **Ctrl+Z**. Use `apply_edits` to commit several changes as one undo
step. Undo does not reverse file writes, local preset changes, playback or workspace changes. Opening
or replacing a project starts a new history.

## Connect

Start OpenStudio (`npm start`). **Settings → Agents** shows the active URL and offers **Copy quickstart**
for each supported client. The examples here use the default `http://127.0.0.1:6736/mcp` (Streamable HTTP).
Local clients have **Edit** access by default, including file tools. For measurements and queries only,
select **Inspect** before connecting.

**Claude Code**
```bash
claude mcp add --transport http openstudio http://127.0.0.1:6736/mcp
```

**OpenCode** — add to `~/.config/opencode/opencode.json` (or `opencode.json` in a project), then restart OpenCode
```json
{ "$schema": "https://opencode.ai/config.json", "mcp": { "openstudio": { "type": "remote", "url": "http://127.0.0.1:6736/mcp", "enabled": true } } }
```

**Codex** (CLI, IDE extension and app share `~/.codex/config.toml`), then start a new session
```bash
codex mcp add openstudio --url http://127.0.0.1:6736/mcp
```

**Pi** (writes `~/.pi/agent/mcp.json`; also read by the pi-mcp-adapter extension), then restart Pi
```bash
pi mcp add openstudio --url http://127.0.0.1:6736/mcp
```

**Google Antigravity** — add to `~/.gemini/config/mcp_config.json` (older versions: `~/.gemini/antigravity/mcp_config.json`;
in the IDE, *…* → *MCP Servers* → *Manage MCP Servers* → *View raw config* opens the right file). Antigravity only accepts
`serverUrl` for remote servers, not `url`:
```json
{ "mcpServers": { "openstudio": { "serverUrl": "http://127.0.0.1:6736/mcp" } } }
```

**Easiest:** Settings → *Agents* has a **Copy quickstart** button for Claude Code, OpenCode, Codex, Antigravity and Pi.
Paste the copied prompt into the agent and it registers the server in its own config for you.

**Clients that take a JSON config** (Cursor, VS Code, …)
```json
{ "mcpServers": { "openstudio": { "url": "http://127.0.0.1:6736/mcp" } } }
```

**Clients that only speak stdio** (e.g. Claude Desktop) — `scripts/mcp-stdio.mjs` bridges stdio to the endpoint, and
with `--launch` starts OpenStudio for you if it is not running:
```json
{ "mcpServers": { "openstudio": { "command": "node", "args": ["/path/to/openstudio/scripts/mcp-stdio.mjs", "--launch"] } } }
```

Help → *Agents (MCP server)…* (Settings → Agents) shows the live endpoint.

| Setting | How |
| --- | --- |
| Turn the server off | `--no-mcp` or `OPENSTUDIO_MCP=0` |
| Another port (0 = any free one) | `--mcp-port=N` or `OPENSTUDIO_MCP_PORT=N` (the port is printed on start-up: `[mcp] listening on …`) |
| Another URL for the stdio bridge | `--url …` or `OPENSTUDIO_MCP_URL` |

### Control access

Use **Settings → Agents** or **Help → Agents (MCP server)**. After the first request, the **MCP**
button in the toolbar opens the same controls. These settings apply to every client of this app
instance, including stdio clients that use the bridge.

| Mode | What a connected client can do |
| --- | --- |
| Edit (default) | Read and edit the project, control playback, take screenshots and use file tools. Connect trusted clients only. |
| Inspect | Read project data, selections, editor locations, catalogs and presets. Analyse the song and measure the mix with `render_audio` without `path` or `audioPreview`. No playback, edits, screenshots, file tools or audio attachments. |
| Paused | Connect, list tools and resources, and request static prompts. All tool calls and live resource reads are blocked. |

Changing mode cancels outstanding requests. An edit or disk write that already took effect may remain.
The app remembers the mode in `mcp-access.json` in the local settings folder. An unreadable or invalid
setting pauses access. If saving fails, the panel shows a warning and the change lasts for this session.
To stop listening entirely, launch with `--no-mcp`.

**Recent activity** keeps up to 24 calls in memory. It shows the tool name, time, duration and outcome.
Resource reads appear under the corresponding query tool. Arguments and results stay out of this list.
Clear removes finished calls. Active calls remain visible until they finish or are cancelled.

### Protocol compatibility

The same endpoint accepts [per-request metadata and discovery](https://modelcontextprotocol.io/specification/2026-07-28/server/discover)
and the [earlier initialization handshake](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle).
The supported revisions are `2026-07-28`, `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`.

For direct calls using the 2026 revision, send one JSON-RPC message per POST. Include the protocol version
and client capabilities in `params._meta`. Supply matching [HTTP headers](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
for the version, method and, on a tool call, the tool name. Call `server/discover` to read the supported versions
and server instructions. The server checks this metadata before forwarding any edit to the project.

### Live resources

Clients can list five JSON resources with [resources/list](https://modelcontextprotocol.io/specification/2026-07-28/server/resources).
Each read reflects the current project. Check `revision` when combining several reads. The server does
not publish change notifications. Read again after an edit or a project switch.

| URI | Contents |
| --- | --- |
| `openstudio://project/summary` | Tempo, transport, counts, selection, history and revision |
| `openstudio://project/index` | Names and IDs for lookup |
| `openstudio://project/selection` | Current highlights and selection revision |
| `openstudio://project/workspace` | Open editors, their targets and positions |
| `openstudio://project/playlist` | Used lanes and clips |

`resources/templates/list` adds the following addresses. Substitute one decimal ID from the index.

| Template | Corresponding reader |
| --- | --- |
| `openstudio://project/patterns/{pattern}` | `get_pattern` with note indices |
| `openstudio://project/mixer/{track}` | `get_mixer_track`, including master at 0 |
| `openstudio://project/automation/{id}` | `get_automation` |
| `openstudio://project/pads/{channel}` | `get_pads` for both banks |

Selection, playlist, note and curve resources return the first 128 items. Continue with the matching
tool, passing `page.nextOffset` as `offset`, a `limit` and `revision` as `expectedRevision`. For selections
also pass `selectionRevision` as `expectedSelection`. A null next offset means the page is complete.
Resource addresses never open local files.

### Review prompts and editor windows

Choose a [prompt](https://modelcontextprotocol.io/specification/2026-07-28/server/prompts) from
`prompts/list`. `prompts/get` returns a message for the client. Fetching it does not execute tools.
Use string arguments, including for track and slot numbers.

- `review_selection` accepts an optional `focus` of `timing`, `dynamics`, `harmony` or `all`.
- `check_mix` takes an optional `scope` of `auto`, `song`, `pattern` or `loop`.
- `explain_effect` takes `track` and `slot`. Master is track 0 and the first slot is 0.

`get_workspace` reports window bounds in CSS pixels relative to the app viewport. Open the effect on
insert 4 in its first slot with `show_window` and `{"window":"effect","track":4,"slot":0}`. Supply
`expectedRevision` to avoid targeting a replaced effect. For floating editors, use `maximized` to
maximize or restore the window. Use `visible:false` to hide it. Opening Channel settings can select
the channel and change the revision. Call `screenshot` separately when you need an image.

## Making a song: the producer workflow

For an existing project, read its structure and work on the requested part. For a new song,
the producer tools can draft an arrangement, check its harmony, and measure the mix. Audio-capable
clients can [request a short WAV](#listen-to-a-render-in-the-client).

```
 setup_song ──▶ build_song ──▶ analyze_song ──▶ (refine: compose, set_notes, automation) ──▶ auto_mix ──▶ render_audio ──▶ save_project
   style, key     whole song      key, chords, register,      another seed / energy / density            balance from        levels, clipping,
   instruments    in sections     dynamics, form, fixes       for the weak parts only                    stem renders        spectrum, stems
```

| Step | Tool | What it does |
| --- | --- | --- |
| Learn | `songwriting_guide`, `music_theory` | The producer's handbook (workflow, harmony, melody, rhythm, arrangement, sound, mixing, checklist), and lookups so no pitch has to be computed by hand: keys and their chords, named progressions, styles, song forms, registers |
| Start | `setup_song` | A style (house, techno, trance, trap, hip-hop, lo-fi, pop, rock, drum & bass, synthwave, funk, ambient) becomes instruments (drums as separate channels, bass, chords, pad, arp, lead, riser and impact), each on its own mixer track with level, pan, high-pass, compression, shared reverb and delay buses, a master chain, tempo and swing |
| Write | `build_song` | A complete first draft in a real form (intro, verse, chorus, bridge, outro; or intro, build, drop, breakdown, drop, outro): patterns per section with rising energy, drum fills, crashes, risers and impacts, clips placed on named playlist tracks |
| Write | `compose` | Generate parts into a pattern: drums with accents, ghost notes and fills; bass following the chord roots; voice-led chords and pads; arpeggios; melodies built from a motif that is answered and resolved. Same seed, same music |
| Arrange | `arrange` | Lay existing patterns out as sections, bar by bar |
| Review | `analyze_song` | Works from the notes: detected key and how much of the music stays in it, chord per bar, whether the bass follows, register clashes, flat velocities, the energy curve, missing intro / ending / variation, and a fix for each |
| Mix | `auto_mix` | Preview or apply a starting mix and balance instrument and recording levels over the busiest four bars or a chosen range |
| Listen | `render_audio` | Levels, clipping, loudness over time, spectral balance; `stems: true` adds a per-channel breakdown with masking warnings |

## What agents can do

Each **step** is a sixteenth note. A bar has `beats × 16 / beatUnit` steps (16 in 4/4, 12 in 3/4 or 6/8).
`compose` and `build_song` scale their 16-division templates to the current bar. For custom accents and groupings
use `set_notes` or `set_steps`. The builder adds section markers by default. Set `markers` to false to skip them.
To change only part of a sequence, use `edit_steps`. Positions are zero-based and `to` is exclusive. This
request delays the existing hi-hat hits by a tenth of a step and makes them progressively louder. Rests stay empty.

```json
{"channel": "Hat", "from": 0, "to": 16, "set": {"shift": 0.1, "velocity": 0.3}, "rampTo": {"velocity": 0.8}}
```

Use `action: "mute"` to keep a hit's settings, `"unmute"` to restore it, `"paint"` to fill every step in the range,
or `"erase"` to delete the hits. A shift keeps rolls inside their original step and trims gates at the pattern end.
Pitch moves chords together within MIDI bounds. Pitches are MIDI numbers or note names in OpenStudio's octave naming, where **MIDI 60 = C5**. Channels, patterns, clips and automations are
referred to by id (channels and patterns also by unique name).

| Area | Tools |
| --- | --- |
| Producer | `songwriting_guide`, `music_theory`, `setup_song`, `build_song`, `compose`, `arrange`, `analyze_song`, `auto_mix` (see above) |
| Project | `get_project`, `set_project` (name, tempo, time signature, swing, master pitch, pattern/song mode, loop, metronome), `new_project`, `inspect_flp`, `open_project` (also imports FL Studio `.flp` and zipped packages), `save_project`, `import_midi`, `export_midi`, `history` (undo/redo) |
| Transport | `transport` (play, pause, stop, seek by step or bar, status including count-in, wait, punch and whether playback resumes held notes) |
| Discover | `list_catalog` (General MIDI instruments, drum kits and pieces, factory and saved presets of the six built-in generators, synthesized drum voices, effects, channel parameters, automation targets) |
| Channels | `add_channel` (instrument, drum_kit, synth, fm, organ, pluck, sfx, wavetable, drum, sampler, pads), `get_pads`, `set_pads`, `update_channel` (also `role`, and `preset` for the built-in generators), `save_preset`, `manage_channel` (remove, clone, move, select, route to a free mixer track), `preview_note`, `search_samples`, `import_sample`, `detect_tempo`, `edit_sample`, `slice_sample` (Slicex-style slicing, slices → pattern), `set_zones` (multi-sample key / velocity zones) |
| Patterns & notes | `get_pattern`, `add_pattern`, `update_pattern`, `pattern_action`, `set_notes`, `add_notes`, `set_steps` (replace a step grid), `edit_steps` (edit hits and ramp properties), `remove_notes`, `transform_notes` (properties, transpose, shift, rotate, discard_lengths, quantize, legato, glue, flip_vertical, velocity, humanize, duplicate, reverse, mute, arpeggiate, strum, chop, flam, snap to scale, articulate, limit, velocity ramp); notes can carry `pan`, `fine` (cents), `modX` / `modY` (cutoff / resonance) and `slide` |
| Playlist | `get_playlist`, `edit_takes` (stack, choose, unstack), `add_clips` (pattern, audio, automation), `update_clips` (incl. audio gain, fades, reverse), `edit_clips` (remove, group, ungroup, duplicate with fresh group IDs, make unique, fit, split by channel, render to audio, mute), `update_playlist_track`, `markers` (named time markers, jump, loop between them) |
| Mixer | `get_mixer_track`, `update_mixer_track`, `move_mixer_track`, `route_channels`, `route_mixer_tracks`, `set_effect`, `save_effect_preset`, `move_effect`, `set_send`, `reset_mixer` |
| Automation | `create_automation` (any knob, fader, effect or instrument parameter, or the tempo), `get_automation`, `edit_automation` (individual points or segments), `update_automation`, `remove_automation` |
| Hear & see | `render_audio` (optional `audioPreview`, offline render + analysis: peak/RMS/crest, clipping, loudness per bar, spectral balance, warnings; optional WAV, FLAC or MP3 file; optionally one channel soloed; `stems` per-channel breakdown), `export_stems` (one WAV, FLAC or MP3 per mixer track plus the master), `screenshot`, `get_workspace`, `show_window`, `get_selection`, `set_selection` |

### Effect parameters

Use `list_catalog` with `{"kind":"effect_presets","effect":"delay"}` to find factory and saved
settings. Use `source` to request only `factory` or `saved` entries. A `preset` name in `set_effect`
loads that processor's settings and keeps the slot's key input, bypass, blend and automation.

For an A/B comparison in slot 0 of insert 2, first call `set_effect` with
`{"track":2,"slot":0,"compare":"B","preset":"Dotted eighth","params":{"feedback":0.25}}`
on an existing Delay. B starts as a copy of A on first use. The preset loads into B, then the
parameter override applies. Switch back with `{"track":2,"slot":0,"compare":"A"}`.
Use `compare` set to `"copy"` alone to overwrite the inactive bank with the active one.
`get_mixer_track` returns the active settings and the inactive bank's differing values in
`comparison.changes`. Both banks travel with the slot and are saved in the project.

Use `save_effect_preset` with `{"track":2,"slot":0,"name":"Short echo"}` for a new local preset of the
active bank. It never replaces a preset. Library changes are outside project undo and cannot be
batched. Both effect writes accept `expectedRevision`. When batching `set_effect`, put the revision
on the whole `apply_edits` call.

Use `list_catalog` with `{"kind":"effects","query":"peq"}` for parameter names, choices and limits.
Slot numbers start at zero. To put a 75 Hz low cut and a small bell cut on insert 2, use `set_effect`
with these arguments.

```json
{"track":2,"slot":0,"type":"peq","params":{"type1":"highpass","f1":75,"slope1":"24 dB/oct","f4":640,"g4":-2,"q4":1.2}}
```

Band numbers run from 1 to 7. Use `enabled4: false` to bypass just band 4. Frequency (Hz), gain (dB),
Q and output (dB) accept automation. A new EQ starts flat. Cut resonance uses linear Q, with about 0.707
giving a Butterworth response. Original project curves and controller links keep their existing scaling.

For a dotted eighth-note echo use `{"track":2,"slot":1,"type":"delay","params":{"sync":"1/8 dotted","mode":"ping-pong","feedback":0.35}}`.
The return field `delayMsAtProjectTempo` uses the project's base BPM. Sync follows tempo automation during
playback and rendering. The saved `time` in milliseconds takes effect with `sync` set to `"free"`.
The slot's `wet` value blends the whole effect with its input. On a dedicated send use `params.mix` of 1
to omit the effect's internal dry path.

To reduce peaks above 5 kHz independently, use `set_effect` with the following arguments.

```json
{"track":2,"slot":2,"type":"multiband","params":{"highX":5000,"ratio":1,"highLinked":false,"highThreshold":-28,"highRatio":4,"highAttack":0.002,"highRelease":0.09}}
```

The shared `threshold`, `ratio`, `knee`, `attack` and `release` apply to all linked bands. Detaching a
band copies those settings and applies your overrides in the same edit. Use `lowMode`, `midMode` or
`highMode` to choose `compress`, `mute` or `bypass`. Bypass skips both compression and the band gain.
The gains `low`, `mid` and `high` use dB. The crossovers `lowX` and `highX` use Hz. Times are seconds.

On a `limiter` insert, `gain` adjusts the input in dB and `ceiling` caps the processed sample peaks.
`softness` sets how far below the ceiling the soft clip begins, as a fraction of linear amplitude.
A value of 0 uses a hard cutoff. A partially dry slot still passes some of the original signal.

### Instruments

Call `list_catalog` with `{"kind":"synth_presets"}` to find patches for a built-in generator.
Filter by `query` and optionally set `source` to `factory` or `saved`. Use the engine and preset
name in `add_channel` or pass the preset name to `update_channel` on the same generator.

To keep a patch across projects, call `save_preset` with a channel and a new name, for example
`{"channel":7,"name":"Soft tines"}`. Pass `expectedRevision` from `get_project` to check that
the channel has stayed unchanged. The preset stores generator controls in the local Browser.
It omits mixer routing, color and notes. This is a persistent library change outside project undo
and `apply_edits`. Existing names are protected. Projects retain their own parameter values.

Available channel types

| Type | What it is |
| --- | --- |
| `instrument`, `drum_kit` | The bundled General MIDI SoundFont: 128 melodic instruments with variations and 13 real drum kits |
| `synth` | Subtractive synth: two oscillators from 11 waveforms (including pulse widths, vocal, reed, glass), unison, sub oscillator, noise, 12 / 24 dB filter with key tracking, drive, vibrato and filter LFO; ~50 presets (basses, leads, pads, stabs, arps, plucks, bells) |
| `wavetable` | Eight frames per table with a continuous position, an envelope, an LFO, detuned voices and a resonant filter |
| `fm` | Three-operator FM with a decaying modulation index and tremolo: electric pianos, mallets, bells, bass, pads, brass |
| `organ` | Tonewheel organ: nine drawbars, percussion, key click and a rotary speaker |
| `pluck` | Karplus-Strong plucked strings (nylon and steel guitar, harp, koto, banjo, mandolin, pizzicato, upright bass) |
| `sfx` | Sound effects: risers, downlifters, tonal swells, noise sweeps, whooshes, reverse crashes, impacts, booms, bass drops, lasers, zaps, droplets, sirens, wind, ocean, vinyl crackle, sparkle, tape stop. A riser as long as its note |
| `drum` | 26 synthesized drum voices (808 / punchy / acoustic-style kicks and snares, claps, snaps, rimshots, hats, toms, congas, bongos, cowbell, wood block, triangle, cabasa, shakers, cymbals) |
| `sampler` | Plays an audio file, slices or zones |
| `pads` | Two banks of 16 drum pads, with layered samples or synthesized drums |

### Edit an automation curve

Read `get_automation` with an automation ID from `get_project`. Times are steps from the
start of the source curve. Each clip reports its source `offset`. Pass `at` with a list
of positions to sample the curve. Filter points with `from` and `to` or page through
with `limit` and `offset`. Point indices are zero-based and stay absolute across pages.

With `edit_automation`, insert without a value to keep both sides of a bend intact.
Use `set` to change the value in the target's units or the shape leading to the next
point. This `apply_edits` preview inserts a point at step 12 in curve 37, then starts
a three-peak wave there.

```json
{"dryRun":true,"edits":[
  {"tool":"edit_automation","as":"cut","arguments":{"id":37,"action":"insert","step":12}},
  {"tool":"edit_automation","arguments":{"id":37,"action":"set","indices":[{"$ref":"cut.insertedIndex"}],"curve":"wave","cycles":3}}
]}
```

To commit, pass the preview revision as `expectedRevision` on the batch. For a single
edit use the revision from `get_automation` and optionally check `expectedPoints`.
Re-read after inserting or removing points, as indices may shift. `move` takes
`deltaSteps` and `deltaLevel` (a fraction of the full range). With `slide`, later points
and the end move by the same time interval. `stretch` scales all point times to fit the
new length. Changing length with `update_automation` trims or extends the curve.

Use `tension` from −1 to 1 for `linear`, `smooth` and `sine`. Use `cycles` from 2 to 32 for
`stairs`, `smoothStairs`, `pulse` and `wave`. A `hold` jumps at the next point. Editing
the source changes every placement. Only whole, untrimmed clips follow a length change.
To edit one placement in isolation, first call `edit_clips` with `action` set to
`make_unique`. Use the returned `unique[0].automation` ID for `edit_automation`.
The copy controls the same parameter and keeps its original timing.

### Edit a whole song section

`edit_time` works across every track and marker in `[start, end)`, in steps. Use `insert` to
open that much empty time at the start, `delete` to close the gap or `duplicate` to insert
a second copy immediately after the range. Clips crossing an edit boundary are split at
the source position. The original patterns, recordings and automation curves remain shared.
Copied clip groups have their own IDs. The response includes the new clip IDs in `copies`.

For example, preview a repeat of bars 5–8 in 4/4 with `apply_edits`. Commit the same edits
with the returned `revision` as `expectedRevision`.

```json
{"dryRun":true,"edits":[{"tool":"edit_time","arguments":{"action":"duplicate","start":64,"end":128}}]}
```

### Position audio across tempo changes

Loop recordings expose `take.group` and `take.pass` on each clip in `get_playlist`.
A sliced recording can have several clip IDs in the same pass. Use `edit_takes`
to audition a pass or replace one phrase. The following `apply_edits` preview
uses clip 83's pass for the second bar of a 4/4 song.

```json
{"dryRun":true,"edits":[
  {"tool":"edit_takes","arguments":{"action":"choose","ids":[83],"range":{"start":16,"end":32}}}
]}
```

Omit `range` to use that whole pass. A partial choice requires audio across the
selected range. It splits only the clips whose mute states change and keeps
the other passages intact. Original sample files stay unchanged. To compare
existing recordings, `stack` takes a list of overlapping audio clip IDs in
pass order and plays the first. Use `unstack` with one member ID to unlink
all passes without changing the current mix. All positions are absolute steps.
Use the preview revision in `expectedRevision` when applying the batch.

`edit_clips` move and duplicate keep the same section of a recording, including its
trim and fades. For natural playback the number of steps can change at the destination.
Tempo-locked loops keep their length in steps. For `update_clips`, add `preserveSource` when
changing a start or playback mode to recalculate the offset and length from the same
recorded interval. Omit `offset` and `length` in this case. Leave `preserveSource` out
to keep working in steps.

```json
{"clips":[{"id":24,"start":32,"stretch":{"mode":"stretch","bpm":92.5},"preserveSource":true}]}
```

### Measure the tempo of a recording

Use `detect_tempo` with a project sample ID or Playlist audio clip ID. For example, `{"clip":24,"near":125}`
measures the first 90 seconds of the trimmed source, before stretching or reversing the audio.
`near` favors a nearby tempo if several readings are close. The default is the project tempo.
`from` and `to` mark the analyzed interval in source seconds. `truncated` reports a partial scan.
The result includes the onset count, candidate strengths and the estimated duration in bars at the
detected tempo. Half and double time can both fit. If there is no clear beat, `bpm` and `bars` are null.

To fit a loop to an exact number of bars, compute its source tempo as
`bars × barSteps × 15 / seconds` using the returned `seconds` and the project's meter. Apply
`update_clips` with `stretch` and `preserveSource` as above. Pass the detection `revision` as
`expectedRevision` to ensure that the source and its trims still match. Detection works in Inspect mode.

### Route audio clips

For audio in `add_clips` or `update_clips`, set `mixer` to an insert number (1–500) or 0
for a direct connection to the master. A clip with its own output keeps that route if
moved to another lane. The lane mute and solo still apply. Use `null` to return to the
default output set by `update_playlist_track`. Pan runs from −1 (left) to 1 (right).
`get_playlist` omits `mixer` for clips that follow their track. Stem measurements
distinguish multiple outputs on the same lane by `playlistTrack` and `mixer`.

```json
{"clips":[{"id":24,"mixer":9,"pan":-0.25},{"id":27,"mixer":null,"pan":0}]}
```

### Normalize audio clips

Use `edit_clips` with `action: "normalize"` and a list of clip IDs. The sample peak is measured
across all channels of the trimmed source, before fades, pitch processing and effects.
Gain is capped at +36 dB. The default target is −1 dBFS per recording. Set `together` to
preserve the balance between recordings and target the loudest one. A mix of overlapping
recordings may peak higher. The result includes each source peak, new gain and scaled peak.
The operation works in `apply_edits` previews.

```json
{"action":"normalize","ids":[24,27],"peakDb":-3,"together":true}
```

### Control clip fades

`add_clips` and `update_clips` accept `gain` (linear, 0 through +36 dB), `pitch` (semitones), `reverse`, `stretch`
and fades on audio. Use `fadeIn` or `fadeOut` for lengths in steps, including fractional steps.
Set the length to zero to remove that fade. The corresponding `fadeInCurve` or `fadeOutCurve` is
`linear`, `smooth` or `equalPower`. For each side, tension runs from −1 to 1 with zero at the
default shape. A positive `fadeInTension` gives a faster attack. A positive `fadeOutTension`
holds a higher level until closer to the end.

`set_project` accepts `autoCrossfades` (off by default). When enabled, two overlapping recordings on
one track get complementary smooth fades. Both clips must be unmuted. A third recording in the
overlap, a manual fade on either shared edge or `manualFades: true` on either clip prevents the
automatic transition. `get_playlist` reports the effective lengths and marks derived edges in
`automaticFades`. Moving clips apart removes these derived fades. Slicing through a transition
keeps the audible curve on both clips.

Crossfade two overlapping audio clips using `edit_clips`. The earlier clip has to end first.
The shared duration sets both fades, with mirrored tension. The curve defaults to equal power.
The clips can sit on different tracks. The outer fades stay intact.

```json
{"action":"crossfade","ids":[24,27],"curve":"smooth","tension":0.3}
```

When slicing through a fade, the result may include a read-only `fadeInRange` or `fadeOutRange`.
These are the fractions of the original curve played by this piece, measured from the quiet edge.
Setting a new fade replaces that partial shape.

### Inspect and import an FL Studio project

Call `inspect_flp` with an absolute `path` to a loose `.flp` or a zipped project. Inspection leaves
the current session and history alone. If the archive contains several projects, choose one of
`entries` and call again with that exact `archiveEntry`. Check the zero-based `arrangements`,
`samplePaths` and, for ZIPs, the `matched` count, `missing` paths and `ambiguous` matches.

Pass the same choices to `open_project` to import. For example,
`{"path":"/music/Set.zip","archiveEntry":"Versions/Short.flp","arrangement":1}`
opens the second arrangement. The default is the first populated one.
ZIP imports default to packaged samples. They support stored or deflated members,
up to 10,000 entries, 1 GiB of ZIP data, 128 MiB per selected FLP and 512 MiB of
referenced audio. For larger projects open an uncompressed FLP.

Use `search_samples` with `scope` set to `folders` to locate missing audio. Pass
`sampleFiles` to `open_project` to link specific files. For example,
`{"path":"/music/Set.zip","sampleFiles":[{"reference":"D:\\Kits\\Kick.wav","path":"/sounds/New Kick.wav"}]}`
uses the exact `reference` from `samplePaths`. Only missing or ambiguous ZIP matches can
be replaced. On loose projects, explicit paths take precedence over automatic lookup.
A replacement that cannot be read or decoded leaves the current session intact.
Check `imported.relinked` for the number of references resolved this way.

Check `imported` for substitutions and missed effects. Later time signatures become
ruler markers, and the initial meter applies throughout. Plugin settings and automation
clips are omitted. Use `save_project` with a new `.osp` path to keep the result.

### Audition and edit a sample

Find existing sounds with `search_samples`. It matches names across project samples and the
folders added in the Browser. Use `scope` set to `project` or `folders` to narrow the search.
For example, `{"query":"808 kick NOT wet","limit":20}` includes files in an 808 folder even if
the filename only says Kick. Use double quotes for phrases, `*` inside a term or uppercase `OR`
to combine alternatives. Each project result has an `id`. Use `import_sample` on a folder
result's `path` before editing. No audio needs to be decoded for the search. If files changed on
disk, set `refresh` to `true` on the first page. Send the same query with `page.nextOffset` as
`offset` and the returned `revision` and `folderRevision` as `expectedRevision` and
`expectedFolderRevision` to continue with the same project and directory snapshot.

Use `import_sample` or `get_project` to find the source id. `edit_sample` uses frames in the
decoded buffer at its reported sample rate. Start is inclusive and end is exclusive.
To measure a 12,000-frame selection with a short fade, send the following arguments.

```json
{"sample":4,"start":1000,"end":13000,"fadeIn":48,"fadeOut":240,"normalizeDb":-1,"destination":"newSampler","dryRun":true}
```

The result includes frame count, linear peak and RMS, a clipping indicator and revision.
Omit `dryRun` and pass the returned token as `expectedRevision` to commit. This creates
a separate 32-bit float WAV in the project. The default `library` destination leaves
every existing reference alone. `newSampler` adds a channel. To replace just one use,
choose `sampler` with a channel, `layer` with a channel, pad and one-based layer number,
or `clip` with an audio clip id. Specify trim and reversal explicitly when replacing an
existing sound, since both are baked into the copy. A sampler containing slices or
zones requires a separate destination. One undo removes the change and the copy.

### Sampler slices

`slice_sample` shares the editor's multi-channel onset detector. The slice positions are
fractions in playback order, including when the sample is reversed. `root` accepts a MIDI
number or note name for the first key. If you omit it, the root moves down as needed
to fit all keys and returns when you clear the slices. An explicit root has to fit.
The result includes the actual root and exact slice starts. Use `toPattern: true` to
replace that channel's notes in the selected pattern in the same undo step. Supply
`bars` (1–256) for an exact length, including loops of three or five bars. Otherwise
the duration and project tempo determine the closest power of two in bars.

Both `slice_sample` and `set_zones` work in a revision-checked `apply_edits` preview
or commit. Import any new files before the batch and refer to their sample IDs.

### Map a sampled instrument

`set_zones` replaces a sampler's map in one undo. Use `sample` for a project sample
or `path` to import a recording. Use MIDI numbers or studio pitch labels for the root
and key limits. Velocity limits run from 0 to 1, inclusive. Overlapping zones sound
together. A gap selects the closest available layer.

```json
{"channel":"Keys","zones":[{"sample":4,"root":"C5","velocityMax":0.49},{"sample":7,"root":"C5","velocityMin":0.5}]}
```

Explicit values take priority over [DirectWave-style filename tags](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/plugins/DirectWave.htm)
and [WAV sampler and instrument fields](https://elm-chan.org/junk/adpcm/RIFF_NEW.pdf#page=16).
For example, `Keys_C5+KG4-E5+V64-127.wav` plays from G4 to E5 at velocities 64–127
with C5 as MIDI 60. Only root, key and velocity tags are used. Set `useMetadata` to
`false` to skip tags and WAV fields. Untagged names like `Keys_C4.wav` follow scientific
octave numbering (C4 is MIDI 60), with pitch detection to disambiguate the octave.
Unspecified key ranges meet halfway between roots. Send `clear: true` to return to one sample.

### Build and edit a drum kit

`add_channel` with `{"type":"pads"}` loads synthesized drums on A1–A16 and leaves B1–B16
empty. Use `emptyPads: true` to start with both banks empty. `get_pads` returns exact settings
for a channel, bank or individual pad. Send the properties to change through `set_pads`.
For example, this edit uses two different snare voices and pairs two hi-hats.

```json
{
  "channel": "Drum pads",
  "pads": [
    { "pad": "A3", "name": "Snare", "mixer": 8, "spread": true,
      "layers": [{ "voice": "snare" }, { "voice": "snarefat" }] },
    { "pad": "A7", "cut": 1, "cutBy": 1 },
    { "pad": "A11", "cut": 1, "cutBy": 1 }
  ]
}
```

- Trigger the returned `key` with `set_notes`. Assigning a key that's already used swaps the mappings.
- Import audio with `import_sample`, then pass a `sample` ID instead of a `voice` in a layer.
  `layers` replaces the sound on that pad. Pass `[]` to clear it. Omit the field to keep it.
- Layer `min` and `max` are inclusive MIDI velocities (1–127). `spread` distributes layers
  across the range. Overlaps can stack, cycle, or play in random order without immediate repeats.
- Set `mixer` to `null` to follow the channel again. A pad with `cut` set to a group number stops
  sounding pads with a matching `cutBy` in the same kit. The group 0 disables this behavior.
- Use `expectedRevision` from `get_pads` to protect an edit, or put it on the outer `apply_edits`
  call to preview or commit a pad setup and its pattern together.

### Reading a large project

`get_project` defaults to full settings. Request `{"detail":"summary"}` to check the current selection,
transport, object counts and undo history, or `{"detail":"index"}` to look up IDs and names.

`get_pattern` and `get_playlist` take an optional step range and page size. For example,
`{"from":32,"to":64,"limit":50}` returns up to 50 notes starting in that range or clips overlapping it.
The end is exclusive. Notes are ordered by rack channel, start and pitch. Clips are ordered by track and start.

For the next page, send the same filters with `offset` set to `page.nextOffset` and `expectedRevision`
set to the returned `revision`. A null next offset means you have reached the end. If the revision changes,
start again. To change only a range, use a filtered `transform_notes` or `remove_notes` followed by
`add_notes` in a batch. **`set_notes` replaces the entire part**, including notes outside the page.

### Work on the highlighted notes or clips

Use `get_selection` when someone asks to change “these notes” or “the selected clips”.
It returns the active window, channel, pattern, mixer track, rack and mixer groups,
plus the highlighted piano roll notes and Playlist clips. Pages include up to 128 items
by default, first notes by source index, then clips by ID. Follow `page.nextOffset` with
`expectedSelection` set to `selectionRevision` to keep the same highlights across pages.

- For `transform_notes` or `remove_notes`, pass the returned `pattern` and `channel` and
  set `filter.selection` to `selectionRevision`. Other filters narrow that selection.
- For `edit_clips`, use the same token as `selection`. **These operations cover every
  highlighted item of the relevant kind, across all pages.** A stale token or empty
  selection stops the operation. Read again after each edit.
- For specific voices, call `get_pattern` with `includeIndices` enabled. Pass the returned
  indices in `filter.indices` and the project `revision` in `expectedRevision`. Indices are
  zero-based within one pattern and channel. They distinguish identical notes and stay
  the same across pages, sorting and time filters at that revision.
- For `apply_edits` previews and batches, pass explicit indices or clip IDs and put
  `expectedRevision` on the batch. Earlier operations in the batch can shift later indices.
- `set_selection` can highlight `noteIndices`, exact `clipIds` (including individual group
  members), `rackChannels` or `mixerTracks`. An empty note or clip list clears that highlight.
  Use `focus` to open and reveal the selection in `piano`, `playlist`, `rack` or `mixer`.
  Omit it to leave the current window in front. Selection changes do not add undo entries.

### Change one voice in a chord

Use `transform_notes` with `op` set to `properties` to change only the fields in `set`. Take `at` and
`pitch` from the note’s `start` and `pitch` in `get_pattern`. Positions are zero-based steps.
This example adjusts pan and fine pitch on a single unmuted note in the selected pattern.

```json
{
  "channel": "Piano",
  "op": "properties",
  "filter": { "at": 4, "pitch": 64, "muted": false },
  "expectedCount": 1,
  "set": { "pan": -0.2, "fine": 2.5 }
}
```

Both `transform_notes` and `remove_notes` accept `expectedCount`. If the filter matches a different
number of notes, the operation fails before writing. Use `slide` and `muted` to distinguish overlapping notes.
To remove the entire part, explicitly send `"all": true` without a filter. Empty deletion filters are rejected.

### Adjust timing without flattening a performance

In `transform_notes`, `op: "quantize"` moves each start toward the closest grid line.
For example, `{"channel":"Piano","op":"quantize","grid":1,"strength":0.5,"startsOnly":true,"swing":0.2}`
moves starts halfway toward a sixteenth-note grid whose odd lines fall 0.2 steps late. Project playback
swing is separate. Omit `startsOnly` to quantize durations to straight multiples of the grid as well.

- `rotate` takes signed `steps`. Starts wrap within their original bars, including in compound time.
- `discard_lengths` shortens long notes to `grid` steps while preserving shorter notes.
- `humanize` accepts a `seed` and a `humanize` object with maximum changes to `timing` (steps),
  `velocity` and `pan` (both 0–1). Reuse the seed and input notes to reproduce a take.

### Preview and commit a group of edits

Use `get_project` to read the current `revision`. A single `apply_edits` request can prepare up to
64 related changes without making intermediate edits visible. For example, these arguments create
a pattern and use its returned ID to place a clip.

```json
{
  "dryRun": true,
  "edits": [
    { "tool": "add_pattern", "as": "fill", "arguments": { "name": "Fill", "bars": 1 } },
    { "tool": "add_clips", "arguments": {
      "clips": [{ "type": "pattern", "pattern": { "$ref": "fill.id" }, "track": 2, "start": 48 }]
    } }
  ]
}
```

Each result has a `value`. Give the step a unique `as` name to reuse an ID or another scalar
from that value. A path such as `part.added.0.id` reads the first ID in a list returned by `add_clips`.

To commit, send the edits again with `dryRun: false` and set `expectedRevision` to the token returned by
the preview. A conflict means the project or selection changed. Read the project again before retrying.
A successful batch adds one undo step. A failed batch reports which edit needs attention and preserves
the project and redo history. The tool schema lists supported edits. Keep playback, recording, files
and renders separate. Import audio first and refer to it by sample ID.

### Set up a bus

This `apply_edits` preview moves insert 3 to 8, sends it and insert 2 through a bus, and lets
insert 1 drive a compressor on the bus. Each step uses the numbers in effect after the previous step.

```json
{
  "dryRun": true,
  "edits": [
    { "tool": "move_mixer_track", "arguments": { "from": 3, "to": 8 } },
    { "tool": "update_mixer_track", "arguments": { "track": 9, "name": "Drums", "volDb": -3 } },
    { "tool": "route_mixer_tracks", "arguments": { "from": [2, 8], "to": 9, "action": "only" } },
    { "tool": "route_mixer_tracks", "arguments": { "from": [1], "to": 9, "action": "sidechain" } }
  ]
}
```

- `move_mixer_track` shifts the intervening inserts and returns the new positions in `moved`.
  Channel, pad, audio, sidechain, MIDI and automation assignments follow the insert.
- `route_channels` assigns a list of channel names or IDs in rack order. Choose `together` and a `track`
  to share one destination, `consecutive` and a starting `track` to split them up, or `free` with no
  track to skip reserved inserts. If the group does not fit, the entire edit is cancelled.
- `route_mixer_tracks` accepts one or more inserts as `from`. Use `add` for a parallel send,
  `remove` for a single destination or `only` to disconnect all other outputs. Track 0 is the master.
  The result lists removed sends. Their automation and MIDI links are removed too.
- `sidechain` enables an existing keyed compressor or uses one free slot per new key.
  It keeps the source's own outputs. `get_mixer_track` lists the incoming keys and receives.
- Set either `levelDb` or `level` in `set_send`. A zero level preserves the connection for automation.
  Set `level` to `null` to disconnect. Mixer `volDb` and send `levelDb` accept −96 through +6.
- Use `update_mixer_track` with `bypass` to hear the dry signal without changing individual switches.
  `set_effect` accepts `wet` from 0 to 1, independent of any internal mix control. Automate it with
  `{"kind":"slotMix","track":9,"slot":0}`. Send automation uses `{"kind":"send","track":2,"to":9}`.

### Preview a mix

Use `auto_mix` to measure levels without moving the live controls. For a project with an existing mix,
use `plan: false` to keep the current routing, pan and effects. This example checks bars 5 through 8 in 4/4.

```json
{ "dryRun": true, "plan": false, "range": { "start": 64, "end": 128 }, "strength": 0.6 }
```

Set `scope` to `song` or `pattern` to listen to a different view without switching playback modes.
Review `changes` for the proposed faders in dB, new routes, pans, sends and effect slots. A null level
means silence. Each `stems` row identifies a `channel` or a zero-based `playlistTrack`. Its `changeDb`
shows calibration after any starting plan, including the effect of fader limits. Compare `master.before`
with `master` to see the entire change, including new effects. Both exclude the final safety limiter.
Repeat the call without `dryRun` and supply the preview's `revision` as `expectedRevision`.
One undo restores the previous mix. A concurrent edit cancels the operation.

- The starting plan assigns available inserts to instruments first. It keeps shared and grouped inserts,
  changed sends and edited or linked effects. Existing effect settings from older projects are preserved.
- Calibration uses channel volume for a shared insert or split kit. A recording needs its own insert for
  adjustment. Linked controls stay in place. The tool reports levels even if it has no independent fader.
- The default is 24 active sources. Raise `maxSources` up to 500 if the report shows `skippedSources`.
  Selecting a shorter section also reduces the number of passes. Use `calibrate: false` to skip rendering.

### Listen to a render in the client

Use `render_audio` with `audioPreview` when the user wants to share a short excerpt with an
[audio-capable MCP client](https://modelcontextprotocol.io/specification/2026-07-28/server/tools#tool-result).
The following request renders four bars in 4/4 starting at bar 5. The attached WAV starts at bar 6.
The request has no file destination and leaves live playback alone.

```json
{
  "scope": "song",
  "range": { "start": 64, "end": 128 },
  "audioPreview": { "startStep": 80, "seconds": 3 }
}
```

`audioPreview: {}` starts at the first rendered frame and requests four seconds. You can request
0.01 to 10 seconds. The start is an absolute step inside the selected range. The preview ends
at the last available frame if the render is shorter, including any retained decay. Use `range`
to keep the render itself short. The analysis interval and optional file stay independent.

The attachment is a separate `audio/wav` content block with 16-bit stereo PCM at the render sample
rate. The JSON results include `audioPreview.startFrame` relative to the render, `frames` and `bytes`.
Set `dryRun` to check the size without producing audio. Omitting `audioPreview` keeps the response
text-only, including for clients that predate MCP audio support.

### Preview a render or export a loop

`render_audio` and `export_stems` accept the same range and quality settings. For example,
preview a 24-bit export of bars 5–8 in 4/4 with the release folded back into the start.

```json
{
  "scope": "song",
  "range": { "start": 64, "end": 128 },
  "tailMode": "wrap",
  "tail": 2,
  "sampleRate": 48000,
  "bits": 24,
  "path": "~/Music/loop.wav",
  "dryRun": true
}
```

Check `frames`, `renderSeconds` and `destination`. To write the file, pass the returned `revision`
as `expectedRevision` and remove `dryRun`. For mixer stems, replace `path` with `dir` and
`format`. A stem preview lists all `destinations` and creates no folders. Check for existing
files before writing to a folder you use for other work.

- `scope` accepts `auto`, `song`, `pattern` and `loop`. Loop reads the playlist ruler selection.
  An explicit `range` starts at the given step and excludes its end. Both endpoints can be fractional.
  `fromStep` and `toStep` narrow the analysis within that region and leave the file length unchanged.
- `tailMode` accepts `leave` (the default, two extra seconds), `cut` and `wrap`. Up to 20
  seconds of decay can be rendered. The 900-second MCP limit counts the chosen region plus decay.
- Choose 16 or 24 bits for WAV or FLAC, or 32 for floating-point WAV. `dither` is optional
  for integer output. For MP3 choose `bitrate` in kbps. Use WAV or FLAC for sample-aligned loops.
- `insertEffects`, `masterEffects` and the final `limiter` can be disabled independently without
  changing the live mix. The master accounts for the final limiter's look-ahead. Its −2 dB ceiling
  applies to sample peaks before encoding, including wrapped tails. A wrap that exceeds the ceiling
  reduces both channels by the same amount. This is not a true-peak measurement.

### Safety rails

- `new_project` and `open_project` refuse to discard unsaved changes unless the agent passes `force: true`.
- Arguments are validated against each tool's JSON Schema; unknown fields and out-of-range values come back as
  clear errors, and a call that fails halfway leaves the project untouched.
- File tools take absolute paths (`~/` works) and read/write only what the user running OpenStudio can.

### Security model

The server binds to `127.0.0.1` only, rejects any request whose `Host` is not a loopback name (DNS rebinding) or
that carries a non-local `Origin` (web pages), and sends no CORS headers, so websites cannot drive it. There is no
authentication beyond that: any program running as you on this machine can connect, and it can open and save
project files and export audio anywhere you can write. Use `--no-mcp` if that is not acceptable.

## How it works

```
 agent ── HTTP /mcp ──▶ mcp/server.rs ──▶ mcp/bridge.rs ──IPC──▶ src/agent (the page) ──▶ Store / Transport / Engine
        (JSON-RPC)      (protocol)        (native side)           (tool definitions)        (the app itself)
```

- `src-tauri/src/mcp/server.rs` handles stateless Streamable HTTP and JSON-RPC.
- `src-tauri/src/mcp/context.rs` resolves resource URIs and builds the review prompts.
- `src-tauri/src/mcp/bridge.rs` forwards requests to the page, records recent activity and adds the
  native screenshot tool. `access.rs` defines which operations each mode allows.
- `src/agent/tools/` groups the page's tools by area. `schema.js` validates arguments, `edits.js`
  previews and applies batches, and `analysis.js` measures rendered audio.

### Roles

Every channel has a role (`kick`, `snare`, `clap`, `hat`, `openhat`, `perc`, `tom`, `crash`, `ride`, `drums` for a whole kit, `bass`, `chords`, `stabs`, `pad`, `arp`, `lead`, `fx`). `setup_song` sets them; otherwise they are guessed from the instrument and name, and `update_channel` can set one. `compose`, `build_song`, `auto_mix` and `analyze_song` use roles to decide what each channel plays and how it is mixed.

### Adding a tool

Add an entry to the `tools` array of the matching file in `src/agent/tools/`:

```js
{
  name: 'my_tool',
  title: 'My tool',
  description: 'What it does, in terms an agent can act on (units, ranges, side effects).',
  inputSchema: obj({ channel: ref('Channel'), amount: num('0-1', { minimum: 0, maximum: 1 }) }, ['channel']),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  run(args, app) { return edit(app.store, () => { /* mutate, emit events */ return { … }; }); },
}
```

Wrap mutations in `edit()` (one undo step, rolled back on error), resolve and validate every reference *before*
changing anything, emit the same store events the UI would, and return compact JSON. Cover it in
`test/agent-tools.test.mjs` with the real Store. New tools require Edit mode by default. To make a
project query available in Inspect, review its data and side effects, add it to `Access::check` in
`access.rs` and cover accepted and rejected requests in native tests. The MCP annotations describe
tool behavior to clients. The native allowlist enforces the access mode. Run `npm run test:e2e:mcp`
to check the complete path with the official client.
