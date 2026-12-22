// renderer/ui-state.js: the yellow "done" badge from terminal output.
// outputSeen() records output, finishedWork() is the 250 ms check of
// scene.js. Both take the time as an argument, so these tests use made-up
// times. Loading the module runs nothing of the page.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/ui-state.js');

// A desk as the page sees it: output at the times in `outputAt` (ms), the
// 250 ms check from 0 to `until`. Returns the times at which the check said
// "finished work" (the desk would get the badge).
// `startAt`: times the page starts the session (office.start / restart);
// `input`: [time, data] the page sends to the session (keys, terminal replies).
async function run({ outputAt, startAt = [], input = [], until = 5000, running = true, viewing = false }) {
  const { outputSeen, finishedWork, sessionStarted, inputSent } = await load();
  /** @type {any} */
  let a;
  const done = [];
  const ORDER = ['start', 'input', 'output', 'tick']; // at equal times
  const events = [
    ...startAt.map((t) => ({ t, kind: 'start', data: '' })),
    ...input.map(([t, data]) => ({ t, kind: 'input', data })),
    ...outputAt.map((t) => ({ t, kind: 'output', data: '' })),
    ...Array.from({ length: Math.floor(until / 250) + 1 }, (_, i) => ({ t: i * 250, kind: 'tick', data: '' })),
  ].sort((x, y) => x.t - y.t || ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind));
  for (const e of events) {
    if (e.kind === 'start') a = sessionStarted(a, e.t);
    else if (e.kind === 'input') inputSent(a, e.data);
    else if (e.kind === 'output') a = outputSeen(a, e.t);
    else if (a && finishedWork(a, running, viewing, e.t)) done.push(e.t);
  }
  return done;
}

const every = (step, from, to) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

group('done badge from terminal output', () => {
  test('long output, then a pause, while not viewed: the badge, once', async () => {
    // 0..4500: one burst longer than 4 s; at 5000 + 1400 it is over.
    const done = await run({ outputAt: every(500, 0, 4500), until: 8000 });
    assert.deepEqual(done, [6000]);
  });

  test('a short burst (under 4 s) never gives the badge', async () => {
    assert.deepEqual(await run({ outputAt: every(500, 0, 2000), until: 8000 }), []);
  });

  test('not while the terminal is open', async () => {
    assert.deepEqual(await run({ outputAt: every(500, 0, 4500), until: 8000, viewing: true }), []);
  });

  test('not when the session does not run', async () => {
    assert.deepEqual(await run({ outputAt: every(500, 0, 4500), until: 8000, running: false }), []);
  });

  test('a pause over 1.4 s starts a new burst', async () => {
    const { outputSeen } = await load();
    let a = outputSeen(undefined, 100);
    assert.deepEqual({ last: a.last, burstStart: a.burstStart }, { last: 100, burstStart: 100 });
    a = outputSeen(a, 1500);
    assert.equal(a.burstStart, 100, '1.4 s exactly: same burst');
    a = outputSeen(a, 3000);
    assert.equal(a.burstStart, 3000, 'more than 1.4 s: a new burst');
  });
});

// BUGS.md: after a restart a desk showed the badge although nobody gave it a
// prompt. Its start screen and old conversation looked like finished work.
group('done badge: a session the page started counts only after Enter', () => {
  const START_SCREEN = every(500, 0, 3000); // output 0..3000 ms

  test('start screen, no input, not viewed: no badge (the bug: badge at 4500)', async () => {
    assert.deepEqual(await run({ startAt: [0], outputAt: START_SCREEN }), []);
  });

  test('Enter pressed in that session: the badge as before', async () => {
    assert.deepEqual(await run({ startAt: [0], input: [[1000, 'fix the tests\r']], outputAt: START_SCREEN }), [4500]);
    assert.deepEqual(await run({ startAt: [0], input: [[1000, '\r']], outputAt: START_SCREEN }), [4500]);
  });

  test('a session the page did not start (running before a reload): as before', async () => {
    assert.deepEqual(await run({ outputAt: START_SCREEN }), [4500]);
    assert.deepEqual(await run({ outputAt: START_SCREEN, input: [[1000, 'x']] }), [4500]);
  });

  test('terminal replies and typing without Enter do not count', async () => {
    const input = [
      [100, '\x1b[?1;2c'],          // device attributes
      [200, '\x1b[12;40R'],         // cursor position
      [300, '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'], // background colour
      [400, '\x1b[I'],              // focus
      [500, 'hello\n'],             // no \r
    ];
    assert.deepEqual(await run({ startAt: [0], input, outputAt: START_SCREEN }), []);
  });

  test('a line break inside a paste is not Enter; Enter after it is', async () => {
    const paste = '\x1b[200~line one\rline two\x1b[201~';
    assert.deepEqual(await run({ startAt: [0], input: [[1000, paste]], outputAt: START_SCREEN }), []);
    assert.deepEqual(await run({ startAt: [0], input: [[1000, paste + '\r']], outputAt: START_SCREEN }), [4500]);
  });

  test('a restart sets the mark again', async () => {
    // Prompted work 0..3000 (badge at 4500), then a restart at 6000 with a
    // start screen 6000..9000 and no Enter: no second badge.
    const outputAt = [...START_SCREEN, ...every(500, 6000, 9000)];
    assert.deepEqual(await run({ startAt: [0, 6000], input: [[500, '\r']], outputAt, until: 12000 }), [4500]);
    // Enter after the restart: the second badge too.
    assert.deepEqual(await run({ startAt: [0, 6000], input: [[500, '\r'], [7000, '\r']], outputAt, until: 12000 }), [4500, 10500]);
  });

  test('output from before a restart does not make the new start look long', async () => {
    // Prompted output 0..4500 runs into a restart at 4600 (no pause), the new
    // start screen prints until 5000, Enter at 5100, quiet after that. The
    // burst of the new session began at 4600: under 4 s, no badge.
    const outputAt = [...every(500, 0, 4500), 4700, 5000];
    assert.deepEqual(await run({ startAt: [0, 4600], input: [[100, '\r'], [5100, '\r']], outputAt, until: 9000 }), []);
  });

  test('the mark and the first output do not overwrite each other', async () => {
    const { sessionStarted, outputSeen, finishedWork } = await load();
    const a = sessionStarted(undefined, 0);   // before any output: a new entry
    assert.equal(finishedWork(a, true, false, 0), false, 'no output yet: not working');
    assert.equal(a.wasWorking, false);
    const b = outputSeen(a, 10);
    assert.equal(b, a, 'output keeps the entry and its mark');
    assert.equal(b.noPrompt, true);
    assert.equal(b.burstStart, 10);
    const c = outputSeen(undefined, 0);       // output first, then the start
    assert.equal(sessionStarted(c, 50), c, 'the start keeps the entry of the output');
    assert.equal(c.last, 0);
    assert.equal(c.noPrompt, true);
  });
});

// deskStatus() and isWorking(): what the office shows for a desk, from the
// main process (running) and the terminal's last output (ui.activity).
// performance.now() is set by the test; "working" means output less than
// 1.4 s ago.
group('deskStatus() and isWorking()', () => {
  const NOW = 100000;
  async function withActivity(t, entries) {
    const mod = await load();
    t.mock.method(performance, 'now', () => NOW);
    mod.ui.activity.clear();
    for (const [id, last] of entries) mod.ui.activity.set(id, { last, burstStart: last });
    t.after(() => mod.ui.activity.clear());
    return mod;
  }
  const desk = (id, running) => ({ id, running });

  test('no desk: empty', async (t) => {
    const { deskStatus } = await withActivity(t, []);
    assert.equal(deskStatus(null), 'empty');
    assert.equal(deskStatus(undefined), 'empty');
  });

  test('running with output in the last 1.4 s: working; older output or none: running', async (t) => {
    const { deskStatus } = await withActivity(t, [['fresh', NOW - 1399], ['edge', NOW - 1400], ['old', NOW - 60000]]);
    assert.equal(deskStatus(desk('fresh', true)), 'working');
    assert.equal(deskStatus(desk('edge', true)), 'running', '1.4 s exactly is not working');
    assert.equal(deskStatus(desk('old', true)), 'running');
    assert.equal(deskStatus(desk('silent', true)), 'running', 'no output yet');
  });

  test('not running: sleeping, even with fresh output', async (t) => {
    const { deskStatus } = await withActivity(t, [['fresh', NOW - 10]]);
    assert.equal(deskStatus(desk('fresh', false)), 'sleeping');
    assert.equal(deskStatus(desk('none', false)), 'sleeping');
  });

  test('isWorking(): output in the last 1.4 s, by desk id', async (t) => {
    const { isWorking } = await withActivity(t, [['fresh', NOW - 1399], ['edge', NOW - 1400]]);
    assert.equal(isWorking('fresh'), true);
    assert.equal(isWorking('edge'), false);
    assert.equal(isWorking('unknown'), false);
  });
});
