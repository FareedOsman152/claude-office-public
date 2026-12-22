// What differs between Linux, macOS and Windows, in one place. No Electron
// here, and every function takes the platform as an argument, so the Windows
// and macOS answers are tested on any system (test/platform.test.js).
// The other modules of the main process ask here too; they take the platform
// as an argument as well (process.platform by default, for their tests).
// Checks of their own: main.js has two that only Electron can do (the Dock
// icon on macOS, the notification id on Windows), and bin/start.js one, for
// the signals it passes on. The page has no process.platform: it goes by the
// shape of a path ("C:\…" is a Windows path: shared.js, office-layout.js),
// and gets windowsPty() in the office:init reply.
const path = require('path');

/** @typedef {NodeJS.Platform} Platform */

/** @param {Platform} platform */
const isWindows = (platform) => platform === 'win32';

// Node's path functions for that system: "\" and "C:\" on Windows, "/" elsewhere.
/** @param {Platform} platform */
const pathFor = (platform) => (isWindows(platform) ? path.win32 : path.posix);

// The name PATH has in `env`. Windows does not care about its case (it is
// usually "Path"), but a JavaScript object does: setting env.PATH next to
// env.Path would give the program two of them.
/** @param {NodeJS.ProcessEnv} env @param {Platform} platform */
function pathKey(env, platform) {
  if (!isWindows(platform)) return 'PATH';
  return Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
}

// The folders of PATH, in order. Windows allows quotes around one.
/** @param {NodeJS.ProcessEnv} env @param {Platform} platform */
function pathDirs(env, platform) {
  const p = pathFor(platform);
  return (env[pathKey(env, platform)] || '').split(p.delimiter)
    .map((d) => (isWindows(platform) ? d.replace(/^"(.*)"$/, '$1') : d)).filter(Boolean);
}

// Where the `claude` program may be, best guess first. main.js takes the
// first one that exists.
// - Linux, macOS: each PATH folder, ~/.local/bin (the native installer), on
//   macOS Homebrew's folders too, then nvm's Node versions (`nvmVersions`:
//   the names in ~/.nvm/versions/node, newest first).
// - Windows: claude.exe in each PATH folder and in %USERPROFILE%\.local\bin.
//   npm puts only a claude.cmd on PATH; that needs cmd.exe, which would read
//   the signs & | % ^ of a role text as its own. So the claude.exe that the
//   .cmd starts is taken instead: the npm package's `bin` is bin/claude.exe.
/**
 * @param {{ platform: Platform, env: NodeJS.ProcessEnv, home: string, nvmVersions?: string[] }} o
 * @returns {string[]}
 */
function claudeCandidates({ platform, env, home, nvmVersions = [] }) {
  const p = pathFor(platform);
  const dirs = pathDirs(env, platform);
  if (isWindows(platform)) {
    const npm = (/** @type {string} */ dir) => p.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    const out = [];
    for (const d of dirs) out.push(p.join(d, 'claude.exe'), npm(d));
    out.push(p.join(home, '.local', 'bin', 'claude.exe'));
    if (env.APPDATA) out.push(npm(p.join(env.APPDATA, 'npm')));
    return out;
  }
  const out = dirs.map((d) => p.join(d, 'claude'));
  out.push(p.join(home, '.local/bin/claude'));
  // Started from the Dock or Finder, a macOS app gets a short PATH without these.
  if (platform === 'darwin') out.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude');
  for (const v of nvmVersions) out.push(p.join(home, '.nvm/versions/node', v, 'bin/claude'));
  return out;
}

// The login shell to ask for `claude` as a last resort (it knows about nvm
// and the like), or null on Windows, which has none.
/** @param {Platform} platform @param {NodeJS.ProcessEnv} env @returns {string | null} */
function loginShell(platform, env) {
  if (isWindows(platform)) return null;
  return env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
}

// What the user types in a terminal to run `claude` with the Work account, for
// the texts that name the command: PowerShell on Windows, a shell elsewhere.
// It ends with `claude`, so arguments can follow (`… claude --resume`).
/** @param {Platform} platform @returns {string} */
function workCommand(platform) {
  return isWindows(platform)
    ? '$env:CLAUDE_CONFIG_DIR = "$HOME\\.claude-work"; claude'
    : 'CLAUDE_CONFIG_DIR=~/.claude-work claude';
}

// Electron's flags that depend on the system (bin/start.js). Linux: without
// --no-sandbox Electron from node_modules does not start (its sandbox helper
// would have to belong to root). macOS and Windows keep their sandbox.
/** @param {Platform} platform @returns {string[]} */
function startFlags(platform) {
  return platform === 'linux' ? ['--no-sandbox'] : [];
}

// What the page's terminal (xterm.js, its windowsPty option) must know when
// the program runs on Windows' ConPTY: ConPTY redraws the screen its own way
// when the terminal grows, and reflows wrapped lines itself before build
// 21376. `release` is os.release(): "10.0.22631" is build 22631. null
// elsewhere, so the terminal's options stay as they are there.
/** @param {Platform} platform @param {string} release @returns {import('./types.js').WindowsPty | null} */
function windowsPty(platform, release) {
  if (!isWindows(platform)) return null;
  const build = Number(String(release).split('.')[2]);
  return Number.isInteger(build) && build > 0 ? { backend: 'conpty', buildNumber: build } : { backend: 'conpty' };
}

module.exports = { isWindows, pathFor, pathKey, pathDirs, claudeCandidates, loginShell, workCommand, startFlags, windowsPty };
