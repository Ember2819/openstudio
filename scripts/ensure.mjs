#!/usr/bin/env node
// Pre-flight check run automatically before `npm start`: what is missing is installed where that is safe, or named with
// the command that installs it.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shell = process.platform === 'win32'; // npm is a .cmd there
const npmStatus = (args) => spawnSync('npm', args, { cwd: root, stdio: 'inherit', shell }).status ?? 1;
const works = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const fail = (text) => { console.error(text); process.exit(1); };

// 1. dependencies present (and not those of the Electron version)?
if (!existsSync(join(root, 'node_modules', '@tauri-apps', 'cli', 'package.json')) ||
    !existsSync(join(root, 'node_modules', '@zip.js', 'zip.js', 'index-native.min.js'))) {
  console.log('Dependencies missing — running npm install…');
  if (npmStatus(['install']) !== 0) process.exit(1);
}

// 2. Rust
if (!works('cargo', ['--version'])) {
  fail('Rust was not found. Install it from https://rustup.rs, open a new terminal and try again.');
}

// 3. the libraries the native side is built against (macOS and Windows bring their own)
if (process.platform === 'linux' && works('pkg-config', ['--version'])) {
  const missing = ['webkit2gtk-4.1', 'alsa'].filter((lib) => !works('pkg-config', ['--exists', lib]));
  if (missing.length) {
    const os = existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : '';
    const is = (name) => new RegExp(`^ID(_LIKE)?=.*\\b${name}\\b`, 'm').test(os);
    const install = is('arch') ? 'sudo pacman -S --needed base-devel webkit2gtk-4.1 alsa-lib gst-plugins-good'
      : is('fedora') ? 'sudo dnf install gcc webkit2gtk4.1-devel alsa-lib-devel gstreamer1-plugins-good'
        : 'sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libasound2-dev gstreamer1.0-plugins-good';
    fail(`These development libraries are missing: ${missing.join(', ')}. Install them with:\n  ${install}`);
  }
} else if (process.platform === 'linux') {
  fail('pkg-config was not found. Install it with your package manager (see CONTRIBUTING.md for all that is needed).');
}

// 4. audio assets (downloads only what is missing)
if (spawnSync(process.execPath, [join(root, 'scripts', 'fetch-assets.mjs')], { cwd: root, stdio: 'inherit' }).status !== 0) {
  console.warn('Warning: could not fetch audio assets — playback may stay silent until `npm run assets` succeeds.');
}

console.log('Ready — starting OpenStudio (the first start compiles the native side, which takes some minutes)…\n');
