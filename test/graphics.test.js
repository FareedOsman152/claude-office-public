// graphics.js: what the app does when the page cannot get WebGL (BUGS.md 11).
// With sessions running it never restarts by itself: it asks first.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const Graphics = require('../graphics');

group('glFailedAction(): restart, ask, or nothing', () => {
  test('no session running: restart with software rendering, as before', () => {
    assert.equal(Graphics.glFailedAction({ soft: false, running: 0 }), 'relaunch');
  });

  test('BUGS.md 11: sessions running (either profile): ask, never restart by itself', () => {
    assert.equal(Graphics.glFailedAction({ soft: false, running: 1 }), 'ask');
    assert.equal(Graphics.glFailedAction({ soft: false, running: 7 }), 'ask');
  });

  test('already without the graphics card: nothing more to try', () => {
    assert.equal(Graphics.glFailedAction({ soft: true, running: 0 }), 'ignore');
    assert.equal(Graphics.glFailedAction({ soft: true, running: 3 }), 'ignore');
  });

  test('the software flags: the first one is the one main.js and the window look for', () => {
    assert.deepEqual(Graphics.SOFTWARE_GL, ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-compositing']);
  });
});

group('glFailedQuestion() and glFailedAnswer()', () => {
  test('"Try again" is the default; Escape is no button', () => {
    const q = Graphics.glFailedQuestion(2);
    assert.deepEqual(q.buttons, ['Try again', 'Restart without the graphics card (stops 2 sessions)']);
    assert.equal(q.defaultId, 0);
    assert.equal(q.cancelId, -1);
    assert.equal(q.noLink, true);
  });

  test('the text says what happened, what is safe, and what each button does', () => {
    const q = Graphics.glFailedQuestion(2);
    assert.equal(q.message, 'The 3D office cannot be drawn.');
    assert.match(q.detail, /2 sessions are still running/);
    assert.match(q.detail, /conversations are saved/);
    assert.match(q.detail, /resume/);
  });

  test('one session: singular words', () => {
    const q = Graphics.glFailedQuestion(1);
    assert.match(q.detail, /1 session is still running/);
    assert.equal(q.buttons[1], 'Restart without the graphics card (stops 1 session)');
  });

  test('only the two buttons do something; Escape or closing the dialog does nothing', () => {
    assert.equal(Graphics.glFailedAnswer(0), 'reload');
    assert.equal(Graphics.glFailedAnswer(1), 'restart');
    for (const r of [-1, 2, NaN, undefined]) assert.equal(Graphics.glFailedAnswer(r), null);
  });
});

group('gpuCrashCounter(): when the GPU crash limit must come back', () => {
  const S = 1000;
  const H = 3600 * S;
  const gpu = { type: 'GPU', reason: 'crashed' };
  // Feeds GPU crashes at these times (ms); the answers of gone(), in order.
  const feed = (counter, times, details = gpu) => times.map((t) => counter.gone(details, t));

  test('the switch and the loop: 5 crashes within 30 s', () => {
    assert.equal(Graphics.GPU_CRASH_LIMIT_SWITCH, 'disable-gpu-process-crash-limit');
    assert.deepEqual(Graphics.GPU_CRASH_LOOP, { count: 5, withinMs: 30_000 });
  });

  test('driver resets as they really came (3 in 33 s) keep the switch', () => {
    const c = Graphics.gpuCrashCounter();
    assert.deepEqual(feed(c, [0, 16 * S, 33 * S]), [false, false, false]);
  });

  test('many crashes spread over hours keep it', () => {
    const c = Graphics.gpuCrashCounter();
    const times = Array.from({ length: 200 }, (_, i) => i * 7 * S + Math.floor(i / 4) * H);
    assert.ok(feed(c, times).every((r) => r === false));
  });

  test('4 within 30 s, then a 5th just after the first is 30 s old: no loop', () => {
    const c = Graphics.gpuCrashCounter();
    assert.deepEqual(feed(c, [0, 1 * S, 2 * S, 3 * S, 30 * S]), [false, false, false, false, false]);
  });

  test('a fast loop answers true exactly once, at its 5th crash', () => {
    const c = Graphics.gpuCrashCounter();
    const times = Array.from({ length: 50 }, (_, i) => 1000 + i * 5); // about 185 a second
    const answers = feed(c, times);
    assert.equal(answers.indexOf(true), 4);
    assert.equal(answers.filter(Boolean).length, 1);
    assert.deepEqual(feed(c, [10 * H, 10 * H + 1, 10 * H + 2, 10 * H + 3, 10 * H + 4]), [false, false, false, false, false]);
  });

  test('slow crashes first, a loop later: found when it comes', () => {
    const c = Graphics.gpuCrashCounter();
    assert.deepEqual(feed(c, [0, 16 * S, 33 * S, 2 * H]), [false, false, false, false]);
    assert.deepEqual(feed(c, [3 * H, 3 * H + 5, 3 * H + 10, 3 * H + 15, 3 * H + 20]), [false, false, false, false, true]);
  });

  test('other process types and clean exits do not count', () => {
    const c = Graphics.gpuCrashCounter();
    const others = [
      { type: 'GPU', reason: 'clean-exit' },
      { type: 'Utility', reason: 'crashed' },
      { type: 'Zygote', reason: 'killed' },
      { type: 'Unknown', reason: 'abnormal-exit' },
    ];
    for (const d of others) assert.deepEqual(feed(c, [0, 1, 2, 3, 4, 5, 6], d), Array(7).fill(false), JSON.stringify(d));
    // None of them counted: 4 GPU crashes are still not a loop, the 5th is.
    assert.deepEqual(feed(c, [7, 8, 9, 10, 11]), [false, false, false, false, true]);
  });

  test('every way a GPU process can die counts, launch failures too', () => {
    for (const reason of ['abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed']) {
      const c = Graphics.gpuCrashCounter();
      assert.deepEqual(feed(c, [0, 1, 2, 3, 4], { type: 'GPU', reason }), [false, false, false, false, true], reason);
    }
  });
});

group('startCrashed(): bin/start.js starts the app once more without the graphics card', () => {
  const S = 1000;
  test('dead at its start: a signal, a shell\'s signal code (128 and up), a Windows crash code', () => {
    assert.equal(Graphics.startCrashed({ code: null, signal: 'SIGSEGV', ms: 2 * S }), true);
    assert.equal(Graphics.startCrashed({ code: null, signal: 'SIGTRAP', ms: 0 }), true);
    assert.equal(Graphics.startCrashed({ code: 133, signal: null, ms: 2 * S }), true);
    assert.equal(Graphics.startCrashed({ code: 128, signal: null, ms: 2 * S }), true);
    assert.equal(Graphics.startCrashed({ code: 0xC0000005, signal: null, ms: 2 * S }), true);
  });

  test('a stop that someone asked for is not a crash: Ctrl+C, kill, a closed terminal', () => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      assert.equal(Graphics.startCrashed({ code: null, signal, ms: 2 * S }), false, signal);
    }
  });

  test('a normal end or an ordinary error code is not one', () => {
    assert.equal(Graphics.startCrashed({ code: 0, signal: null, ms: 2 * S }), false);
    assert.equal(Graphics.startCrashed({ code: 1, signal: null, ms: 2 * S }), false);
    assert.equal(Graphics.startCrashed({ code: 127, signal: null, ms: 2 * S }), false);
    assert.equal(Graphics.startCrashed({ code: null, signal: null, ms: 2 * S }), false);
  });

  test('only within START_CRASH_MS (15 s) of the start', () => {
    assert.equal(Graphics.START_CRASH_MS, 15 * S);
    assert.equal(Graphics.startCrashed({ code: null, signal: 'SIGSEGV', ms: 15 * S - 1 }), true);
    assert.equal(Graphics.startCrashed({ code: null, signal: 'SIGSEGV', ms: 15 * S }), false);
    assert.equal(Graphics.startCrashed({ code: 139, signal: null, ms: 60 * S }), false);
    assert.equal(Graphics.startCrashed({ code: 139, signal: null, ms: Infinity }), false, 'Electron never started');
  });
});
