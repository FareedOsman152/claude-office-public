// Shared test helpers: temp folders, JSONL files, fixtures, fake time.
// Nothing here reads or writes the real home folder.
const { test } = require('node:test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures');
// The real path: on macOS the temp folder is a link (/var -> /private/var),
// and a program started in it reports the real one.
const TMP_PREFIX = path.join(fs.realpathSync(os.tmpdir()), 'claude-office-test-');

// A fresh temp folder. Call removeTmp(dir) with the returned path when done.
function makeTmp() {
  return fs.mkdtempSync(TMP_PREFIX);
}

// Removes only a folder made by makeTmp(): the exact path, never anything else.
function removeTmp(dir) {
  if (typeof dir !== 'string' || !dir || !dir.startsWith(TMP_PREFIX) || dir.length <= TMP_PREFIX.length) {
    throw new Error(`refusing to remove ${JSON.stringify(dir)}: not a test temp folder`);
  }
  // Windows refuses for a moment to remove what a program that just ended
  // still held open (EBUSY, EPERM): Node tries again then.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

// A temp folder that is removed when the test ends.
function tmpFor(t) {
  const dir = makeTmp();
  t.after(() => removeTmp(dir));
  return dir;
}

const line = (rec) => JSON.stringify(rec) + '\n';
const writeJsonl = (file, recs) => fs.writeFileSync(file, recs.map(line).join(''));
const appendJsonl = (file, recs) => fs.appendFileSync(file, recs.map(line).join(''));

// Every line of a fixture, parsed. Fails loudly on a broken fixture line.
function readFixture(name) {
  const text = fs.readFileSync(path.join(FIXTURES, name), 'utf8');
  return text.split('\n').filter(Boolean).map((l, i) => {
    try { return JSON.parse(l); } catch { throw new Error(`${name}:${i + 1} is not JSON`); }
  });
}
const fixturePath = (name) => path.join(FIXTURES, name);

// Fixture timestamps are 2026-12-01T10:00:00Z + n seconds.
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const T = (sec) => T0 + Math.round(sec * 1000);

// Advance mocked timers in 500 ms steps: one big tick() runs every due
// interval with Date.now() already at the end time.
function advance(t, ms, step = 500) {
  for (let done = 0; done < ms; done += step) t.mock.timers.tick(Math.min(step, ms - done));
}

// Set a file's mtime (ms since epoch).
function setMtime(file, ms) {
  const s = ms / 1000;
  fs.utimesSync(file, s, s);
}

// Is this process still running? A zombie (exited, not yet reaped) counts as
// gone. Linux answers from /proc; macOS has none, so `ps` is asked there.
const HAS_PROC = fs.existsSync('/proc/self/stat');
function alive(pid) {
  if (HAS_PROC) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
    } catch { return false; }
  }
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return state !== '' && !state.startsWith('Z');
  } catch { return false; } // ps found no such process
}

// For { skip } of a test that counts a process's CPU time or read() calls.
const NEEDS_PROC = !fs.existsSync('/proc/self/io') && 'needs /proc (Linux)';

// For { skip } of a test that needs E2BIG: Linux refuses one argument or
// variable over 128 KiB; macOS allows 1 MiB in all, Windows has other limits.
const NEEDS_LINUX_ARG_LIMIT = process.platform !== 'linux' && 'the 128 KiB limit of one argument is Linux\'s';

// Call first in a test file that runs pty_helper.py (a Unix PTY):
//   if (unixOnly()) return;
// On Windows it reports one skipped test for the file and answers true.
function unixOnly() {
  if (process.platform !== 'win32') return false;
  test('needs pty_helper.py, which Windows cannot run (pty.js uses node-pty there)', { skip: true }, () => {});
  return true;
}

module.exports = {
  alive, NEEDS_PROC, NEEDS_LINUX_ARG_LIMIT, unixOnly,
  FIXTURES, makeTmp, removeTmp, tmpFor, line, writeJsonl, appendJsonl,
  readFixture, fixturePath, T0, T, advance, setMtime,
};
