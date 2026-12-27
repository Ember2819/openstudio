#!/usr/bin/env node
// Builds and launches the real app (headless via xvfb when there is no display), runs test/e2e/smoke.js inside it
// (through the harness in src-tauri/src/harness.rs) and fails on any "FAIL" line or renderer error.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDebugApp, launcher, root } from './app.mjs';

// every test/e2e/*.js script is run in its own app launch; a script is one IIFE that resolves to "ok …"/"FAIL …" lines
// `npm run test:e2e -- voices` runs only the scripts whose names contain one of the arguments
const only = process.argv.slice(2);
const scripts = readdirSync(join(root, 'test/e2e')).filter((f) => f.endsWith('.js') && (!only.length || only.some((o) => f.includes(o)))).sort();
if (!scripts.length) throw new Error(`No desktop tests matched ${only.join(', ')}`);

const app = buildDebugApp();

function runScript(name) {
  const script = readFileSync(join(root, 'test/e2e', name), 'utf8');
  const work = mkdtempSync(join(tmpdir(), 'openstudio-e2e-'));
  let res;
  try {
    const [cmd, args] = launcher(app, [`--user-data-dir=${join(work, 'profile')}`,
      '--no-mcp', `--screenshot=${join(work, 'screenshot.png')}`, '--wait=2500', `--eval=${script}`, '--after=300',
      '--fake-audio-input']); // a test tone instead of a microphone, for the audio-recording test
    res = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 600000 });
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  if (res.error) {
    console.error(`E2E: ${name}: ${res.error.message}`);
    return false;
  }
  const out = `${res.stdout}\n${res.stderr}`;
  const evalLine = out.split('\n').find((l) => l.startsWith('[eval] '));
  const errors = out.split('\n').filter((l) => l.startsWith('[renderer]') && !/ResizeObserver loop/.test(l));
  if (!evalLine) {
    console.error(out.slice(-3000));
    console.error(`E2E: ${name}: the app did not report results`);
    return false;
  }
  const lines = JSON.parse(evalLine.slice(7)).split('\n');
  console.log(`# ${name}`);
  for (const l of lines) console.log(l);
  for (const e of errors) console.log(`FAIL renderer error: ${e}`);
  return !lines.some((l) => l.startsWith('FAIL')) && errors.length === 0;
}

const results = scripts.map(runScript);
const failed = results.some((r) => !r);
console.log(failed ? '\nE2E FAILED' : '\nE2E passed');
process.exit(failed ? 1 : 0);
