#!/usr/bin/env node
// Copies the files the app is made of into dist/, which Tauri serves in development and embeds into the binary in a
// build (tauri.conf.json: frontendDist). Nothing is transformed: the frontend is plain ES modules. A folder of its own
// keeps unrelated packages, tests and docs out of the binary. Only what changed is written, or every build would embed it all
// again.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

if (!existsSync(join(root, 'assets/soundfonts/GeneralUser-GS.sf2'))) {
  console.error('Missing instrument bank — run `npm run assets` first.');
  process.exit(1);
}

const filesIn = (dir, rel) => (statSync(join(dir, rel)).isDirectory() ? readdirSync(join(dir, rel)).flatMap((f) => filesIn(dir, join(rel, f))) : [rel]);
const sources = ['index.html', 'src', 'styles', 'assets'].flatMap((name) => filesIn(root, name));
const wanted = new Map(sources.map((name) => [name, name]));
// Load just the native-streams ESM build for ZIP imports. No worker, WASM
// binary or bundler is needed. Keep its license alongside the module.
for (const name of ['index-native.min.js', 'LICENSE']) {
  const path = join('node_modules', '@zip.js', 'zip.js', name);
  if (!existsSync(join(root, path))) throw new Error('Missing zip.js. Run npm install before building OpenStudio.');
  wanted.set(join('vendor', 'zip.js', name), path);
}

mkdirSync(dist, { recursive: true });
const present = new Set(readdirSync(dist).flatMap((name) => filesIn(dist, name)));
for (const [file, source] of wanted) {
  if (present.delete(file) && readFileSync(join(dist, file)).equals(readFileSync(join(root, source)))) continue;
  cpSync(join(root, source), join(dist, file), { recursive: true });
}
for (const file of present) rmSync(join(dist, file)); // gone from the sources
