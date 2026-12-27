#!/usr/bin/env node
// Builds and launches the real app (headless via xvfb when there is no display), runs the selected tests inside it
// (through the harness in src-tauri/src/harness.rs) and fails on any "FAIL" line or renderer error.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDebugApp, launcher, root } from './app.mjs';

// Each script has a private profile. Every launch is one IIFE returning
// "ok …"/"FAIL …" lines. A // @relaunch line restarts with the same profile.
// `npm run test:e2e -- voices` runs only the scripts whose names contain one of the arguments
const only = process.argv.slice(2);
const scripts = readdirSync(join(root, 'test/e2e')).filter((f) => f.endsWith('.js') && (!only.length || only.some((o) => f.includes(o)))).sort();
if (!scripts.length) throw new Error(`No desktop tests matched ${only.join(', ')}`);

const app = buildDebugApp();

function runScript(name) {
  const parts = readFileSync(join(root, 'test/e2e', name), 'utf8').split(/^\/\/ @relaunch[ \t]*\r?$/m);
  const work = mkdtempSync(join(tmpdir(), 'openstudio-e2e-'));
  try {
    for (const [i, source] of parts.entries()) {
      const label = parts.length === 1 ? name : name + ' (launch ' + (i + 1) + ')';
      const errors = launch(label, source.trimEnd().replace(/;$/, ''), work);
      if (errors.length) return errors;
    }
    return [];
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function launch(name, source, work) {
  // Instrument loading and the first layout can outlast the fixed start-up
  // delay, particularly on software-rendered WebKit in a hosted runner.
  const script = `(async () => {
    const until = performance.now() + 40000;
    while (!window.openstudio || document.getElementById('splash')) {
      if (performance.now() > until) throw new Error('Timed out waiting for the studio to open');
      await new Promise((done) => setTimeout(done, 50));
    }
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return (\n${source}\n);
  })()`;
  const [cmd, args] = launcher(app, [`--user-data-dir=${join(work, 'profile')}`,
    name.startsWith('agentpanel.js') ? '--mcp-port=0' : '--no-mcp', `--screenshot=${join(work, 'screenshot.png')}`, '--wait=2500', `--eval=${script}`, '--after=300',
    '--fake-audio-input']); // a test tone instead of a microphone, for the audio-recording test
  const res = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 600000 });
  if (res.error) return [res.error.message];
  const out = `${res.stdout}\n${res.stderr}`;
  const output = out.split('\n');
  const evalLine = output.find((l) => l.startsWith('[eval] '));
  const failures = output.filter((l) => l.startsWith('[renderer]') && !/ResizeObserver loop/.test(l));
  if (res.status !== 0) failures.push(`App exited with ${res.signal || res.status}`);
  if (!evalLine) {
    console.error(out.slice(-3000));
    failures.push(output.find((l) => l.startsWith('[eval error]')) || 'The app did not report results');
    return failures;
  }
  let lines;
  try { lines = JSON.parse(evalLine.slice(7)).split('\n'); }
  catch (err) { return [...failures, 'Invalid test result: ' + err.message]; }
  console.log(`# ${name}`);
  for (const line of lines) {
    console.log(line);
    if (line.startsWith('FAIL')) failures.push(line);
  }
  if (lines.some((l) => /\\n(?:ok |FAIL)/.test(l))) failures.push('Assertions must be separated with line breaks');
  if (!lines.some((l) => l.startsWith('ok ') || l.startsWith('FAIL'))) failures.push('The script did not report any assertions');
  return failures;
}

// A long suite can run beyond the CI log tail. Repeat the failed assertions
// together with their script names after the last process has finished.
const failures = scripts.flatMap((name) => runScript(name).map((error) => `${name}: ${error}`));
const failed = failures.length > 0;
for (const failure of failures) console.error(`FAIL ${failure}`);
console.log(failed ? '\nE2E FAILED' : '\nE2E passed');
process.exit(failed ? 1 : 0);
