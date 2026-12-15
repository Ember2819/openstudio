// Finds and starts the built app, for the scripts that drive it.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.env.CARGO_TARGET_DIR || join(root, 'src-tauri', 'target');
const exe = process.platform === 'win32' ? 'openstudio.exe' : 'openstudio';

/** The binary of a build ('debug' or 'release'), or null. */
export const builtApp = (profile) => [join(target, profile, exe)].find(existsSync) ?? null;

/** Build the debug app (which has the test harness, src-tauri/src/harness.rs); a no-op when it is up to date. */
export function buildDebugApp() {
  if (process.env.OPENSTUDIO_APP) return process.env.OPENSTUDIO_APP;
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const res = spawnSync(npm, ['run', 'build:debug'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' });
  if (res.status !== 0) { console.error('The app could not be built.'); process.exit(2); }
  return builtApp('debug');
}

/** [command, args] that runs the app, on a virtual screen when there is no display. */
export function launcher(app, args) {
  const headless = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  // GTK would still find a Wayland compositor by its default socket, so it is told to use the virtual screen
  return headless ? ['xvfb-run', ['-a', '-s', '-screen 0 1600x940x24', 'env', 'GDK_BACKEND=x11', app, ...args]] : [app, args];
}
