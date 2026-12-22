// bin/start.js, the launcher `npm start` runs, with a stand-in for Electron
// (ELECTRON_OVERRIDE_DIST_PATH makes the electron package name it): which
// flags it passes, the one retry without the graphics card after a crash at
// the start, and the exit code it ends with. No Electron is started.
// The stand-in is a script, which Windows cannot start as a program.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const Graphics = require('../graphics');
const Platform = require('../platform');
const { tmpFor } = require('./helpers');

const START = path.join(__dirname, '..', 'bin', 'start.js');
const APP = path.join(__dirname, '..');
// Where node_modules/electron/index.js looks under ELECTRON_OVERRIDE_DIST_PATH:
// the name in its path.txt once Electron was downloaded (macOS:
// Electron.app/Contents/MacOS/Electron), else "electron".
const PATH_TXT = path.join(APP, 'node_modules', 'electron', 'path.txt');
const fakeName = () => (fs.existsSync(PATH_TXT) ? fs.readFileSync(PATH_TXT, 'utf8') : 'electron');

// The stand-in logs its arguments, then ends as $FAKE_ENDS says for this
// run (one word per run: a number is an exit code, else a signal). A crash
// is SIGKILL here: SIGSEGV would make the system save a core dump.
function fakeElectron(dir) {
  const file = path.join(dir, fakeName());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('fs');
const log = ${JSON.stringify(path.join(dir, 'runs.jsonl'))};
const n = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\\n').filter(Boolean).length : 0;
fs.appendFileSync(log, JSON.stringify(process.argv.slice(2)) + '\\n');
const end = (process.env.FAKE_ENDS || '0').split(' ')[n] || '0';
if (end === 'wait') {
  // Each signal is written down; it leaves 300 ms after the first, so a
  // second one (passed on by the launcher) would be counted too.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      fs.appendFileSync(log + '.signals', sig + '\\n');
      setTimeout(() => process.exit(0), 300);
    });
  }
  fs.writeFileSync(log + '.waiting', String(process.pid));
  setInterval(() => {}, 1000);
  return;
}
if (/^\\d+$/.test(end)) process.exit(Number(end));
process.kill(process.pid, end);
setTimeout(() => {}, 10000);
`, { mode: 0o755 });
  return () => fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

// Runs bin/start.js; resolves with its exit code and stderr. Every wait in
// this file ends: the test's own timeout guards the rest.
function launch(dir, ends, env = {}, args = []) {
  return start(dir, ends, env, args).done;
}

// The same, and the launcher's process while it runs. ownGroup: in a process
// group of its own, as a terminal starts a program, so a signal can go to the
// group (launcher and stand-in both) as Ctrl+C does.
function start(dir, ends, env = {}, args = [], { ownGroup = false } = {}) {
  const e = { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: dir, FAKE_ENDS: ends, ...env };
  if (!('OFFICE_SOFTWARE_GL' in env)) delete e.OFFICE_SOFTWARE_GL;
  const child = spawn(process.execPath, [START, ...args], { env: e, stdio: ['ignore', 'ignore', 'pipe'], detached: ownGroup });
  let err = '';
  let closed = false;
  child.stderr.on('data', (b) => { err += b; });
  const done = new Promise((resolve) => child.on('close', (code) => { closed = true; resolve({ code, stderr: err }); }));
  // A launcher that hangs is stopped (only it, by its pid), so the file ends.
  setTimeout(() => { if (!closed) { try { process.kill(/** @type {number} */ (child.pid), 'SIGKILL'); } catch { /* gone */ } } }, 15000).unref();
  return { child, done, closed: () => closed, stderr: () => err };
}

// Waits until fn() gives something truthy and returns it. Fails at once when
// the launcher has closed first, else after ms, with what it waited for.
async function waitFor(run, fn, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (run.closed()) throw new Error(`the launcher ended before ${what}; its stderr: ${run.stderr()}`);
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const FLAGS = Platform.startFlags(process.platform);
const skip = process.platform === 'win32' && 'the stand-in for Electron is a script';

test('the app folder, this system\'s flags, then the arguments after `npm start --`; its exit code', { skip, timeout: 20000 }, async (t) => {
  const dir = tmpFor(t);
  const runs = fakeElectron(dir);
  const r = await launch(dir, '3', {}, ['--x', 'y']);
  assert.equal(r.code, 3);
  assert.deepEqual(runs(), [[APP, ...FLAGS, '--x', 'y']], 'once: exit code 3 is no crash');
});

test('dead at its start: once more without the graphics card, and that run\'s exit code', { skip, timeout: 20000 }, async (t) => {
  const dir = tmpFor(t);
  const runs = fakeElectron(dir);
  const r = await launch(dir, 'SIGKILL 0');
  assert.equal(r.code, 0);
  assert.deepEqual(runs(), [[APP, ...FLAGS], [APP, ...FLAGS, ...Graphics.SOFTWARE_GL]]);
  assert.match(r.stderr, /GPU start failed \(SIGKILL\), retrying with software rendering/);
});

test('only one retry: a second crash ends it', { skip, timeout: 20000 }, async (t) => {
  const dir = tmpFor(t);
  const runs = fakeElectron(dir);
  const r = await launch(dir, 'SIGKILL SIGKILL 0');
  assert.equal(r.code, 1);
  assert.equal(runs().length, 2);
});

test('OFFICE_SOFTWARE_GL=1: without the graphics card from the start, so no retry', { skip, timeout: 20000 }, async (t) => {
  const dir = tmpFor(t);
  const runs = fakeElectron(dir);
  const r = await launch(dir, 'SIGKILL 0', { OFFICE_SOFTWARE_GL: '1' });
  assert.equal(r.code, 1);
  assert.deepEqual(runs(), [[APP, ...FLAGS, ...Graphics.SOFTWARE_GL]]);
});

test('a stop someone asked for (SIGTERM) is no crash: no retry', { skip, timeout: 20000 }, async (t) => {
  const dir = tmpFor(t);
  const runs = fakeElectron(dir);
  const r = await launch(dir, 'SIGTERM 0');
  assert.equal(r.code, 1);
  assert.equal(runs().length, 1);
});

// Signals: the stand-in waits until one comes and counts each one. Only the
// processes this test started are stopped afterwards (by pid, or their own
// process group).
async function signalTest(t, sig, { toGroup }) {
  const dir = tmpFor(t);
  fakeElectron(dir);
  const read = (name) => { try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return ''; } };
  const run = start(dir, 'wait', {}, [], { ownGroup: toGroup });
  const pids = [/** @type {number} */ (run.child.pid)];
  t.after(async () => {
    if (!run.closed()) {
      try { process.kill(toGroup ? -pids[0] : pids[0], 'SIGKILL'); } catch { /* gone */ }
    }
    for (const pid of pids.slice(1)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  });
  pids.push(Number(await waitFor(run, () => read('runs.jsonl.waiting'), 'the stand-in for Electron to start')));
  // A terminal signals the whole group; `kill` only the launcher.
  process.kill(toGroup ? -pids[0] : pids[0], sig);
  const ended = await Promise.race([run.done, new Promise((resolve) => setTimeout(() => resolve(null), 5000))]);
  assert.ok(ended, `the launcher did not end within 5 s of ${sig}`);
  assert.equal(read('runs.jsonl.signals'), sig + '\n', `Electron got ${sig} exactly once`);
  assert.equal(ended.code, 0, 'the launcher ends with Electron\'s exit code');
}

test('SIGTERM sent to the launcher alone (a kill) is passed on to Electron, once', { skip, timeout: 20000 }, async (t) => {
  await signalTest(t, 'SIGTERM', { toGroup: false });
});

for (const sig of /** @type {const} */ (['SIGINT', 'SIGHUP'])) {
  test(`${sig} from the terminal (to the process group) reaches Electron once, not again from the launcher`, { skip, timeout: 20000 }, async (t) => {
    await signalTest(t, sig, { toGroup: true });
  });
}
