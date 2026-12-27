# Roadmap

Rough priorities, not promises. Pick something and open an issue before starting large work.

## Next
- More built-in instruments (a sampled piano / strings bank beyond the General MIDI set).
- A psychoacoustic model for the MP3 encoder, so 128-160 kbps sound as good as 256-320 do now.

## Long term
- Plugin hosting (VST3/CLAP) via a native companion process.
- Broader project interchange, including automation and meter changes in FL Studio imports.
  The current importer opens loose and zipped FLP projects with a choice of arrangement.
- Collaboration / cloud project sharing.

## Done recently
- Live resources, review prompts, selection edits, batch previews and local MCP access controls.
- Session recovery, optional project history and relinking missing samples during FLP import.
- Searchable routing across 500 inserts, delay compensation, A/B effect settings and mix previews.
- Record count-ins, punch and loop takes, phrase comping and recovery of played notes.
- Playlist and Piano roll navigation, direct automation editing, note tools and keyboard access.
- Two-bank drum pads, a sampler zone map and non-destructive waveform editing.

Packaged installers (Tauri, `release.yml`), loop takes, per-note Mod X / Y and slide notes, sampler zones,
pitch shifter / correction and vocoder, mixer groups, MP3 export, theming, a keyboard-shortcut editor and an
accessibility pass — see the [changelog](../CHANGELOG.md).
