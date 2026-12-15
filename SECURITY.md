# Security policy

## Supported versions

Only the latest release and the `main` branch receive fixes while the project is pre-1.0.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's
"Report a vulnerability" button (Security → Advisories) on this repository to report privately.
Include steps to reproduce and, if possible, a minimal project file. You can expect an acknowledgement within
a few days.

## Scope

OpenStudio is a local desktop app. The areas most relevant to security are:
- parsing untrusted files (`.osp` projects, audio files, SoundFonts);
- the native side in `src-tauri/` and its bridge `src/native.js` (file access, dialogs, updates);
- the local MCP server (`src-tauri/src/mcp/`, `docs/AGENTS.md`): it listens on loopback only, rejects foreign `Host`/`Origin`
  headers, and its file tools act with the user's permissions;
- the asset downloader (`scripts/fetch-assets.mjs`), which verifies a pinned SHA-256 checksum.

The page can only call OpenStudio's own commands (no Tauri plugin permissions, see `src-tauri/capabilities/`), cannot
navigate away from the app, and has a restrictive Content-Security-Policy.
Please keep it that way in contributions.
