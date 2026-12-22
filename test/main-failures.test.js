// main.js when something around it fails: state.json cannot be saved, the
// page logs errors or its process dies, the GPU process crashes. Runs the real main.js with the
// stand-ins of test/main-harness.js; tests wait for events (until()).
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { startMain } = require('./main-harness');
const Graphics = require('../graphics');
const { unixOnly } = require('./helpers');

if (unixOnly()) return; // pty_helper.py, and the HOME trick of the harness

// A new desk in the active profile: its id.
async function newDesk(office, opts = {}) {
  const r = await office.invoke('session:new', { name: 'Ada', role: 'assistant', cwd: office.dirs.work, workflow: 'none', ...opts });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}

const deskIn = (state, profile, id) => state.profiles[profile].desks.find((d) => d && d.id === id);
const lastDesks = (office) => office.sentOn('desks:changed').at(-1);
// What main.js logged with console.error, one text per call.
const logged = (mock) => mock.mock.calls.map((c) => c.arguments.map(String).join(' '));

group('state.json cannot be saved', () => {
  // A folder where the temp file goes makes every save fail (EISDIR), also
  // for root, and is easy to take away again.
  const breakSaving = (office) => fs.mkdirSync(office.statePath + '.tmp');
  const mendSaving = (office) => fs.rmdirSync(office.statePath + '.tmp');

  test('a start is still answered and the page told; state.json is untouched; the next save writes it all', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    const before = fs.readFileSync(office.statePath, 'utf8');
    breakSaving(office);
    const error = t.mock.method(console, 'error', () => {});

    assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
    await office.started(id);
    assert.equal(lastDesks(office)[0].find((d) => d && d.id === id).running, true, 'the page hears it runs');
    assert.equal(fs.readFileSync(office.statePath, 'utf8'), before, 'state.json as it was');
    assert.ok(logged(error).some((l) => l.includes('[claude-office]') && l.includes('state')), logged(error).join('\n'));

    // A new desk and a freed one are answered too.
    const other = await newDesk(office, { name: 'Bob' });
    assert.equal((await office.invoke('session:dismiss', other)).ok, true);
    assert.equal(fs.readFileSync(office.statePath, 'utf8'), before, 'still as it was');

    // The next save, once it can, has what changed in between.
    mendSaving(office);
    assert.equal((await office.invoke('workflow:saveTemplate', 'T', null)).ok, true);
    const state = office.state();
    assert.equal(typeof deskIn(state, 'personal', id).lastOpenedAt, 'number', 'the start');
    assert.ok(state.profiles.personal.memo[id], 'the memo of the start');
    assert.equal(deskIn(state, 'personal', other), undefined, 'the freed desk');
    assert.deepEqual(state.templates.map((x) => x.name), ['T']);
  });
});

// The stand-in `old` had logged its exit before `next` logged its start.
function startedAfterExit(office, old, next) {
  const log = office.log();
  const exit = log.findIndex((e) => e.pid === old.pid && e.e === 'exit');
  const start = log.findIndex((e) => e.pid === next.pid && e.e === 'start');
  assert.ok(start !== -1 && exit !== -1 && exit < start, `stand-in ${next.pid} started while ${old.pid} still ran`);
}

group('the page fails', () => {
  // As Electron 45 emits it: the event carries the details, then the old
  // (deprecated) arguments follow.
  const LEVELS = { debug: 0, info: 1, warning: 2, error: 3 };
  const consoleMessage = (office, level, message, lineNumber = 7, sourceId = 'app://office/renderer/app.js') =>
    office.win.webContents.emit('console-message', { message, level, lineNumber, sourceId }, LEVELS[level], message, lineNumber, sourceId);
  const gone = (office, reason, exitCode = 0) => office.win.webContents.emit('render-process-gone', {}, { reason, exitCode });

  test('its errors go to the log, warnings only the first few of each page load, info not at all', async (t) => {
    const office = await startMain(t);
    const error = t.mock.method(console, 'error', () => {});
    office.win.webContents.emit('did-start-loading');
    consoleMessage(office, 'error', 'Uncaught TypeError: boom', 12);
    assert.equal(logged(error).length, 1);
    assert.match(logged(error)[0], /^\[claude-office\] .*Uncaught TypeError: boom.*renderer\/app\.js:12/);

    consoleMessage(office, 'info', 'hello');
    consoleMessage(office, 'debug', 'details');
    assert.equal(logged(error).length, 1, 'info and debug are not logged');

    consoleMessage(office, 'warning', 'careful 0');
    assert.match(logged(error).at(-1), /careful 0/, 'a warning is logged');
    for (let i = 1; i < 100; i++) consoleMessage(office, 'warning', `careful ${i}`);
    const warnings = logged(error).filter((l) => l.includes('careful')).length;
    assert.ok(warnings < 20, `${warnings} of 100 warnings logged`);

    // An error on every frame does not fill the log either.
    for (let i = 0; i < 1000; i++) consoleMessage(office, 'error', `again ${i}`);
    const errors = logged(error).filter((l) => l.includes('again')).length;
    assert.ok(errors >= warnings && errors < 200, `${errors} of 1000 errors logged`);

    // A new page load may log again.
    office.win.webContents.emit('did-start-loading');
    consoleMessage(office, 'warning', 'careful again');
    consoleMessage(office, 'error', 'boom again');
    assert.match(logged(error).at(-2), /careful again/);
    assert.match(logged(error).at(-1), /boom again/);
  });

  test('when its process dies the page is loaded again, sessions keep running; not on a clean exit, not forever', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
    const start = await office.started(id);
    const error = t.mock.method(console, 'error', () => {});

    gone(office, 'clean-exit');
    assert.equal(office.win.webContents.reloads, 0, 'a clean exit is not a failure');

    gone(office, 'crashed', 139);
    assert.equal(office.win.webContents.reloads, 1);
    assert.ok(logged(error).some((l) => l.startsWith('[claude-office]') && l.includes('crashed') && l.includes('139')), logged(error).join('\n'));
    assert.ok(office.alive(start.pid), 'claude still runs');
    assert.equal((await office.invoke('office:init')).desks.find((d) => d && d.id === id).running, true);

    // A page that dies again at once is not reloaded forever.
    for (let i = 0; i < 10; i++) gone(office, i % 2 ? 'oom' : 'killed', 1);
    const reloads = office.win.webContents.reloads;
    assert.ok(reloads >= 2 && reloads <= 5, `${reloads} reloads after 11 deaths`);
    assert.ok(logged(error).some((l) => /not .*reload/i.test(l)), 'it says why it stopped reloading');
    assert.ok(office.alive(start.pid), 'claude still runs');
  });

  // Logout, or a signal to the whole process group, ends the page process
  // too while the app quits: loading the page again then is of no use.
  test('a page process that dies while the app quits is not loaded again', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
    await office.started(id);
    const error = t.mock.method(console, 'error', () => {});
    office.app.emit('before-quit');
    gone(office, 'killed', 1);
    assert.equal(office.win.webContents.reloads, 0);
    assert.deepEqual(logged(error).filter((l) => l.includes('page')), [], 'not logged as a failure');
    await office.quit();
  });

  // What main.js writes to the control pipe (fd 3) of the n-th terminal
  // helper: the size lines, and when. Main takes the pipe at each resize, so
  // the spy sees every write.
  function controlWrites(office, n) {
    const pipe = office.helpers[n].child.stdio[3];
    const write = pipe.write.bind(pipe);
    const writes = [];
    pipe.write = (chunk, ...rest) => { writes.push({ line: String(chunk), t: Date.now() }); return write(chunk, ...rest); };
    return writes;
  }
  const lines = (writes) => writes.map((w) => w.line);
  // The sizes the stand-in read after each SIGWINCH.
  const sizes = (office, pid) => office.log().filter((e) => e.e === 'size' && e.pid === pid).map((e) => String(e.size));

  test('after a page load the first resize of a running session makes claude draw again; other resizes are as before', async (t) => {
    const office = await startMain(t);
    office.win.webContents.emit('did-start-loading'); // the first page load
    const id = await newDesk(office);
    assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
    const start = await office.started(id);
    await office.until(() => office.output(id).includes('READY'), 'the stand-in\'s first output');
    const writes = controlWrites(office, 0);

    // A session the page started: each size as it comes, as before.
    office.send('pty:resize', id, 100, 30);
    office.send('pty:resize', id, 90, 33);
    assert.deepEqual(lines(writes), ['30 100\n', '33 90\n']);
    await office.until(() => sizes(office, start.pid).at(-1) === '33,90', 'the new size');

    // The page loads again (reload, crash): its terminal is empty. The first
    // resize, even to the same size, goes one column less, then after a gap
    // to the size the page asked for. Opening the desk sends the size twice
    // in a row (fit, then openDesk()): the second waits for the way back.
    const signals = sizes(office, start.pid).length;
    office.win.webContents.emit('did-start-loading');
    office.send('pty:resize', id, 90, 33);
    office.send('pty:resize', id, 90, 33);
    assert.deepEqual(lines(writes).slice(2), ['33 89\n']);
    await office.until(() => writes.length === 4, 'the way back');
    assert.deepEqual(lines(writes).slice(3), ['33 90\n']);
    assert.ok(writes[3].t - writes[2].t >= 100, `a gap: ${writes[3].t - writes[2].t} ms`);
    // claude got SIGWINCH at the same size, and ends at it.
    await office.until(() => sizes(office, start.pid).length > signals && sizes(office, start.pid).at(-1) === '33,90', 'claude to see it');

    // The next resizes are plain ones again.
    office.send('pty:resize', id, 90, 33);
    office.send('pty:resize', id, 80, 24);
    assert.deepEqual(lines(writes).slice(4), ['33 90\n', '24 80\n']);

    // A session that was not running when the page loaded is not touched.
    const other = await newDesk(office, { name: 'Bob' });
    assert.deepEqual(await office.invoke('session:start', other, 100, 30), { ok: true });
    await office.started(other);
    const otherWrites = controlWrites(office, 1);
    office.send('pty:resize', other, 100, 30);
    office.send('pty:resize', other, 90, 33);
    assert.deepEqual(lines(otherWrites), ['30 100\n', '33 90\n']);
  });

  // A start the old page asked for may wait up to ~5 s for the old claude
  // (startSession()); its claude starts after the page load began, and
  // draws its screen before the new page has a terminal for it.
  test('a restart that waited across a page load makes its claude draw again at the first resize; one without a load does not', async (t) => {
    const office = await startMain(t, { env: { STANDIN_EXIT_MS: '400' } }); // slow to leave
    const id = await newDesk(office);
    assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
    const first = await office.started(id);

    // The page asks for a restart, then loads again while the old claude leaves.
    const restart = office.invoke('session:restart', id, 100, 30);
    await office.until(() => office.log().some((e) => e.e === 'signal' && e.pid === first.pid), 'the old claude asked to leave');
    office.win.webContents.emit('did-start-loading');
    assert.deepEqual(await restart, { ok: true });
    const second = await office.started(id, 2);
    startedAfterExit(office, first, second);
    const writes = controlWrites(office, 1);
    office.send('pty:resize', id, 100, 30);
    office.send('pty:resize', id, 100, 30);
    await office.until(() => writes.length === 2, 'the way back');
    assert.deepEqual(lines(writes), ['30 99\n', '30 100\n']);
    await office.until(() => sizes(office, second.pid).at(-1) === '30,100', 'claude to see it');

    // The same restart without a page load: plain resizes, as before.
    const again = office.invoke('session:restart', id, 100, 30);
    assert.deepEqual(await again, { ok: true });
    const third = await office.started(id, 3);
    const plain = controlWrites(office, 2);
    office.send('pty:resize', id, 100, 30);
    office.send('pty:resize', id, 90, 33);
    assert.deepEqual(lines(plain), ['30 100\n', '33 90\n']);

    // A start that waits by itself: the desk freed, its conversation opened
    // on a new desk and started while the old claude leaves; then a load.
    office.writeTranscript('personal', office.dirs.work, id, [{ type: 'user', message: { role: 'user', content: 'hi' } }]);
    assert.equal((await office.invoke('session:dismiss', id)).ok, true);
    const opened = await office.invoke('session:openExisting', { id, cwd: office.dirs.work, title: 'again' });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const start = office.invoke('session:start', opened.id, 100, 30);
    office.win.webContents.emit('did-start-loading');
    assert.deepEqual(await start, { ok: true });
    const fourth = await office.started(id, 4);
    startedAfterExit(office, third, fourth);
    const redraw = controlWrites(office, 3);
    office.send('pty:resize', opened.id, 100, 30);
    assert.deepEqual(lines(redraw), ['30 99\n']);
    await office.until(() => redraw.length === 2, 'the way back');
  });

  test('a resize right after the redraw one sets the size the way back goes to', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
    const start = await office.started(id);
    const writes = controlWrites(office, 0);

    office.win.webContents.emit('did-start-loading');
    office.send('pty:resize', id, 100, 30);
    office.send('pty:resize', id, 90, 33); // the page fits the terminal at once
    await office.until(() => writes.length === 2, 'the way back');
    assert.deepEqual(lines(writes), ['30 99\n', '33 90\n']);
    assert.ok(writes[1].t - writes[0].t >= 100, `the new size comes as the way back: ${writes[1].t - writes[0].t} ms`);
    await office.until(() => sizes(office, start.pid).at(-1) === '33,90', 'claude at the new size');
  });
});

group('the GPU process crashes (graphics.js gpuCrashCounter)', () => {
  const SWITCH = 'disable-gpu-process-crash-limit';
  const S = 1000;
  const H = 3600 * S;
  // The app's child-process-gone event at time `at` (ms after the first),
  // as Electron 45 emits it.
  const T0 = Date.now();
  function goneAt(t, office, at, details = { type: 'GPU', reason: 'crashed', exitCode: 139 }) {
    const now = t.mock.method(Date, 'now', () => T0 + at);
    try { office.app.emit('child-process-gone', {}, details); } finally { now.mock.restore(); }
  }
  const removals = (office) => office.app.commandLine.changes.filter((c) => c.op === 'remove');

  test('Chromium\'s crash limit is off from the start, set before the app is ready', async (t) => {
    const office = await startMain(t);
    assert.equal(office.app.commandLine.hasSwitch(SWITCH), true);
    assert.deepEqual(office.app.commandLine.changes, [{ op: 'append', name: SWITCH, ready: false }]);
  });

  test('already drawing in software: the limit stays as it is, and crashes change nothing', async (t) => {
    const office = await startMain(t, { argv: Graphics.SOFTWARE_GL });
    assert.deepEqual(office.app.commandLine.changes, []);
    for (let i = 0; i < 10; i++) goneAt(t, office, i * 5);
    assert.deepEqual(office.app.commandLine.changes, []);
  });

  test('driver resets as they really came (3 in 33 s), and many spread over hours, keep it off', async (t) => {
    const office = await startMain(t);
    const error = t.mock.method(console, 'error', () => {});
    for (const at of [0, 16 * S, 33 * S]) goneAt(t, office, at);
    for (let i = 0; i < 100; i++) goneAt(t, office, H + i * 10 * S + Math.floor(i / 3) * H);
    assert.equal(office.app.commandLine.hasSwitch(SWITCH), true);
    assert.deepEqual(removals(office), []);
    assert.deepEqual(logged(error), []);
  });

  test('a fast loop of crashes brings the limit back, once, and says so', async (t) => {
    const office = await startMain(t);
    const error = t.mock.method(console, 'error', () => {});
    for (let i = 0; i < 4; i++) goneAt(t, office, i * 5);
    assert.deepEqual(removals(office), [], '4 crashes are not a loop yet');
    goneAt(t, office, 20);
    assert.equal(office.app.commandLine.hasSwitch(SWITCH), false);
    assert.deepEqual(removals(office), [{ op: 'remove', name: SWITCH, ready: true }]);
    assert.equal(logged(error).length, 1);
    assert.match(logged(error)[0], /^\[claude-office\] .*GPU/);
    // The loop goes on until Chromium gives up on the card: no more changes.
    for (let i = 5; i < 200; i++) goneAt(t, office, i * 5);
    for (let i = 0; i < 10; i++) goneAt(t, office, 5 * H + i * 5);
    assert.equal(removals(office).length, 1);
    assert.equal(logged(error).length, 1);
  });

  test('other processes and clean exits do not count', async (t) => {
    const office = await startMain(t);
    const others = [
      { type: 'GPU', reason: 'clean-exit', exitCode: 0 },
      { type: 'Utility', reason: 'crashed', exitCode: 139, name: 'Network Service' },
      { type: 'Zygote', reason: 'killed', exitCode: 9 },
    ];
    for (const d of others) for (let i = 0; i < 10; i++) goneAt(t, office, i * 5, d);
    assert.deepEqual(removals(office), []);
    assert.equal(office.app.commandLine.hasSwitch(SWITCH), true);
  });

  // Logout, or a signal to the whole process group, ends the GPU process
  // with the app: not a crash.
  test('GPU processes that end while the app quits do not count', async (t) => {
    const office = await startMain(t);
    office.app.emit('before-quit');
    for (let i = 0; i < 10; i++) goneAt(t, office, i * 5);
    assert.deepEqual(removals(office), []);
    assert.equal(office.app.commandLine.hasSwitch(SWITCH), true);
  });
});
