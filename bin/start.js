#!/usr/bin/env node
// Starts Claude Office on Linux, macOS and Windows: `npm start` runs this.
// (bin/claude-office is the older launcher for Linux; it also keeps a log file.)
//
// - Electron's flags for this system (platform.js).
// - OFFICE_SOFTWARE_GL=1 draws without the graphics card.
// - If the app dies within a few seconds of its start (a broken graphics
//   driver does that), it is started once more without the graphics card.
// Arguments after `npm start --` go on to Electron.
const { spawn } = require('child_process');
const path = require('path');
const { startFlags } = require('../platform');
const { SOFTWARE_GL, startCrashed } = require('../graphics');

const APP = path.join(__dirname, '..');
// In plain Node the electron package is the path of the Electron program; it
// downloads the program first when it is not there yet.
const electron = /** @type {string} */ (/** @type {unknown} */ (require('electron')));

/** @type {import('child_process').ChildProcess | null} */
let child = null;
// Signals. Ctrl+C (SIGINT) and a closed terminal (SIGHUP) go to the whole
// process group, so Electron gets them by itself. Passing them on as well
// would make a second one: Electron takes back the default action at the
// first, so the second would kill it in the middle of its quit (before-quit
// may not run, and a /clear made just before is then not saved). So this
// launcher only ignores them: it must stay to hand on Electron's exit code.
// The cost: SIGINT or SIGHUP sent to the launcher's pid alone does nothing.
// SIGTERM (a `kill`) reaches only the launcher: that one is passed on.
// (Windows sends neither SIGINT nor SIGHUP to one process: Ctrl+C and a
// closed console reach Electron by itself there too.)
process.on('SIGINT', () => {});
process.on('SIGHUP', () => {});
process.on('SIGTERM', () => { if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); });

/** @param {string[]} extra @returns {Promise<{ code: number | null, signal: NodeJS.Signals | null, ms: number }>} */
function run(extra) {
  const started = Date.now();
  return new Promise((resolve) => {
    child = spawn(electron, [APP, ...startFlags(process.platform), ...extra, ...process.argv.slice(2)], { stdio: 'inherit' });
    child.on('error', (err) => {
      console.error('[claude-office] could not start Electron:', err.message);
      resolve({ code: 1, signal: null, ms: Infinity });
    });
    child.on('exit', (code, signal) => resolve({ code, signal, ms: Date.now() - started }));
  });
}

(async () => {
  const soft = !!process.env.OFFICE_SOFTWARE_GL;
  let end = await run(soft ? SOFTWARE_GL : []);
  if (!soft && startCrashed(end)) {
    console.error(`[claude-office] GPU start failed (${end.signal || 'exit ' + end.code}), retrying with software rendering`);
    end = await run(SOFTWARE_GL);
  }
  process.exit(end.code ?? 1);
})();
