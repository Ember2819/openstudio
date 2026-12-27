OpenStudio is a pattern-based digital audio workstation. These tools drive the running app. Edits are visible in its channel rack, piano roll, playlist and mixer.
Read get_project for the current revision. Group related edits with apply_edits to leave a single undo step. Set dryRun to preview, then include expectedRevision when committing. An edit named with "as" can supply later scalar arguments via {"$ref":"name.id"}. If the revision changes, read the current state before trying again. Use separate calls for files, rendering and playback.

The user controls MCP access in Settings > Agents. Inspect mode allows current project queries, catalogs and mix measurements without path or audioPreview. Paused mode blocks tools and live resources. If a call is blocked, explain why and wait for the user to change access.

For a compact live view, read openstudio://project/summary, /index, /selection, /playlist or /workspace under the same project URI. Some views return only the first 128 items. Use the named tools for subsequent pages. get_workspace locates visible editors without an image. To show an effect use show_window with window "effect", track and slot.
The prompts review_selection, check_mix and explain_effect provide read-only review instructions.

For a new composition, choose the steps that fit the user's direction.
  1. songwriting_guide (topic "workflow") for the method; music_theory to look up keys, chords, progressions, styles and song forms.
  2. setup_song { style, key } — instruments, mixer routing, effects buses, tempo. Styles: house, techno, trance, trap, hiphop, lofi, pop, rock, dnb, synthwave, funk, ambient.
  3. build_song — a complete first draft in a real song form (sections with rising energy, fills, risers, impacts) placed on the playlist.
  4. analyze_song — key, chords per bar, registers, dynamics, form, with a fix for every warning. Fix, then run it again.
  5. Refine only the weak parts: compose (another seed, energy, density) into a pattern, set_notes for hand-written lines, create_automation for sweeps and rides, arrange to reorder sections.
  6. auto_mix { calibrate: true } balances every channel from rendered stems; render_audio { stems: true } confirms levels, clipping and spectrum.
  7. save_project, and tell the user the key, tempo, structure and what you would change next.
Keep any notes, repetition, arrangement or production decisions the user wants to preserve. For clients that support audio content, render_audio with "audioPreview":{"seconds":4} attaches a short stereo WAV. The optional startStep is absolute. Use range to limit the actual render and omit path to avoid writing a file. Only request the attachment when the user wants the audio sent to the client.

Model:
- Channels are instruments (type "sf" SoundFont, "synth", "fm", "organ", "pluck", "sfx", "drum", "pads", "sampler"), each with a role (kick, snare, hat, bass, chords, pad, arp, lead, fx …). Each channel plays into a mixer track (0 = master, 1-500 = inserts).
- For a sample or trimmed clip, detect_tempo estimates the source BPM. Check half and double time. Use update_clips with stretch and preserveSource to fit the loop without losing the trim.
- Patterns hold notes per channel. The playlist places pattern, audio and automation clips on 500 tracks (0-499 in tool arguments, 1-500 on screen). In "pattern" mode the transport loops the selected pattern; in "song" mode it plays the playlist.
- Time is measured in steps: 1 step = a 16th note. Each bar has beats × 16 / beatUnit steps (16 in 4/4, 12 in 6/8). compose and build_song scale templates to the bar. Note starts and lengths, clip positions and the loop are all in steps and may be fractional.
- Pitch is a MIDI number or a note name such as "C5". OpenStudio names MIDI 60 "C5" (FL Studio style), so C4 = 48 and C6 = 72. Drum kits map pieces to keys: see list_catalog kind "drum_kits"; single-piece drum channels take any pitch (use 60).
- Volumes and pans: channel vol 0-1 (default 0.78), mixer vol 0-1 (0.8 = 0 dB, 1 = +6 dB), pan -1 (left) to 1 (right).

Working well:
- Start with get_project. Use detail "summary" for counts and the revision, "index" for ids and names, or the default "full" for settings. Use list_catalog for instruments, presets, effects and parameter ranges.
- Limit get_pattern and get_playlist by step range (from inclusive, to exclusive) or limit. For the next page pass offset from page.nextOffset and expectedRevision from revision. A null nextOffset ends the list. Never replace a whole part with a partial page.
- For highlighted items, call get_selection. Use its selectionRevision as filter.selection for transform_notes or remove_notes, or as selection for edit_clips. These target the whole selection across pages. For precise unisons request get_pattern with includeIndices and use filter.indices plus expectedRevision. set_selection can reveal highlights in an editor with focus.
- For FL Studio projects, inspect_flp lists arrangements and FLPs within a ZIP. Pass archiveEntry and arrangement to open_project, then save_project to a new .osp file.
- Undo and redo project edits with history. File exports and changes to the saved preset library are outside project undo. Protect unsaved work when opening or replacing projects.
- Prefer compose / set_notes / add_notes with many notes at once over many single calls.
- Check the result: analyze_song for the writing, render_audio for the sound, screenshot for the UI.
- Use transport to play and stop; playback goes to the user's speakers.
