// pty.js: the terminal a session runs in. On Linux and macOS it is
// pty_helper.py (its own tests: pty-helper.test.js, pty-input.test.js); on
// Windows node-pty, wrapped by windowsTerminal() to look like the helper's
// child process, so main.js needs no second path. Checked here:
// - which helper startTerminal() spawns, and with what;
// - windowsTerminal() with a stand-in for node-pty: every event and pipe
//   main.js and launch.js use;
// - windowsTerminal() with the real node-pty and a small Node program. On
//   Windows that is the real ConPTY check; on Linux and macOS node-pty has
//   the same API, so it runs there too. It waits for output and exit events,
//   never on timers, and needs no Unix line endings or signals. Only the
//   processes it started are stopped.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Pty = require('../pty');
const Launch = require('../launch');
const { makeTmp, removeTmp } = require('./helpers');

const OPTS = { cols: 80, rows: 24, cwd: '/w', file: '/bin/claude', args: ['--resume', 'x y'], env: { A: '1' } };
const tick = () => new Promise((resolve) => setImmediate(resolve));

// What main.js and launch.js see of a child: the followChild() calls and all
// stdout, plus how stdout ended.
function follow(child) {
  const calls = [];
  Launch.followChild(child, {
    started: () => calls.push('started'),
    failed: (err) => calls.push('failed ' + err.code),
    exited: (code) => calls.push('exited ' + code),
    other: (err) => calls.push('other ' + err.message),
  });
  let out = '';
  let ended = false;
  child.stdout.on('data', (b) => { out += b.toString('utf8'); });
  child.stdout.on('end', () => { ended = true; });
  return { calls, output: () => out, ended: () => ended };
}

group('startTerminal(): Linux and macOS run pty_helper.py', () => {
  for (const platform of /** @type {const} */ (['linux', 'darwin'])) {
    test(`${platform}: python3 with the helper, the size, folder, program and its arguments; four pipes`, () => {
      const spawned = [];
      const child = {};
      const got = Pty.startTerminal({
        spawn: /** @type {any} */ ((file, args, opts) => { spawned.push({ file, args, opts }); return child; }),
        platform,
        loadPty: () => { throw new Error('node-pty is for Windows only'); },
      }, OPTS);
      assert.equal(got, child);
      assert.deepEqual(spawned, [{
        file: 'python3',
        args: [Pty.HELPER, '80', '24', '/w', '/bin/claude', '--resume', 'x y'],
        opts: { cwd: '/w', env: { A: '1' }, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] },
      }]);
      assert.equal(path.basename(Pty.HELPER), 'pty_helper.py');
      assert.ok(fs.existsSync(Pty.HELPER));
    });
  }
});

// A stand-in for node-pty: records spawn(), write(), resize() and kill(),
// and lets the test send output and the exit.
function fakeNodePty({ spawnThrows = null } = {}) {
  const calls = { spawn: [], write: [], resize: [], kill: [] };
  let onData = (_d) => {};
  let onExit = (_e) => {};
  const pty = {
    pid: 4242,
    write: (d) => { calls.write.push(d); },
    resize: (c, r) => { calls.resize.push([c, r]); },
    kill: (...a) => { calls.kill.push(a); },
    onData: (fn) => { onData = fn; },
    onExit: (fn) => { onExit = fn; },
  };
  const mod = {
    spawn: (file, args, opts) => {
      calls.spawn.push({ file, args, opts });
      if (spawnThrows) throw spawnThrows;
      return pty;
    },
  };
  return { mod, calls, data: (d) => onData(d), exit: (e) => onExit(e) };
}
const winStart = (fake, o = OPTS) => Pty.startTerminal({ spawn: /** @type {any} */ (null), platform: 'win32', loadPty: () => fake.mod }, o);

group('windowsTerminal(): node-pty made to look like the helper', () => {
  test('Windows starts node-pty: the program itself, its size, folder and environment; then "spawn" and its output', async () => {
    const fake = fakeNodePty();
    const child = winStart(fake);
    const f = follow(child);
    assert.deepEqual(fake.calls.spawn, [{
      file: '/bin/claude', args: '--resume "x y"', // one command line (see quoteWindowsArg())
      opts: { name: 'xterm-256color', cols: 80, rows: 24, cwd: '/w', env: { A: '1' } },
    }]);
    assert.equal(child.pid, 4242);
    assert.equal(Launch.missingPipes(child), null, 'main.js finds all four pipes');
    assert.deepEqual(f.calls, [], '"spawn" comes after main.js has listened');
    await tick();
    assert.deepEqual(f.calls, ['started']);
    fake.data('hello ✓ مرحبا');
    await tick();
    assert.equal(f.output(), 'hello ✓ مرحبا');
  });

  test('input goes to the program as text; a character split between two writes stays whole', async () => {
    const fake = fakeNodePty();
    const child = winStart(fake);
    child.stdin.write('hi\r');
    const e = Buffer.from('é');
    child.stdin.write(e.subarray(0, 1));
    child.stdin.write(e.subarray(1));
    await tick();
    assert.deepEqual(fake.calls.write, ['hi\r', 'é']);
  });

  test('"ROWS COLS" lines on fd 3 resize it (cols first for node-pty), also when split; bad lines are ignored', async () => {
    const fake = fakeNodePty();
    const child = winStart(fake);
    const control = child.stdio[3];
    control.write('30 100\n');
    control.write('4');
    control.write('0 12');
    control.write('0\n');
    control.write('oops\nx 10\n0 10\n10 0\n10\n1 2 3\n\n-5 10\n2.5 10\n');
    control.write('50 60\n'); // still works after them
    await tick();
    assert.deepEqual(fake.calls.resize, [[100, 30], [120, 40], [60, 50]]);
  });

  test('a size beyond what ConPTY can hold is cut to 32767', async () => {
    const fake = fakeNodePty();
    const child = winStart(fake, { ...OPTS, cols: 65535, rows: 40000 });
    assert.deepEqual([fake.calls.spawn[0].opts.cols, fake.calls.spawn[0].opts.rows], [32767, 32767]);
    child.stdio[3].write('65535 100\n');
    await tick();
    assert.deepEqual(fake.calls.resize, [[100, 32767]]);
  });

  test('ending stdin (stopSession) ends the program once, with no signal: node-pty refuses one on Windows', async () => {
    const fake = fakeNodePty();
    const child = winStart(fake);
    const f = follow(child);
    child.stdin.end();
    await tick();
    assert.deepEqual(fake.calls.kill, [[]]);
    assert.equal(child.kill('SIGKILL'), true); // stopSession()'s kill 4 s later
    assert.deepEqual(fake.calls.kill, [[]], 'not a second time');
    fake.exit({ exitCode: 1 });
    await tick();
    assert.deepEqual(f.calls, ['started', 'exited 1']);
  });

  test('"exit" with the program\'s code; its output has ended; nothing goes to it after that', async () => {
    const fake = fakeNodePty();
    const child = winStart(fake);
    const f = follow(child);
    let exitArgs = null;
    child.on('exit', (...a) => { exitArgs = a; });
    fake.data('bye');
    fake.exit({ exitCode: 3 });
    await tick();
    assert.deepEqual(exitArgs, [3, null]);
    assert.equal(child.exitCode, 3);
    assert.deepEqual(f.calls, ['started', 'exited 3']);
    assert.equal(f.output(), 'bye');
    assert.equal(f.ended(), true);
    fake.data('late');
    child.stdin.write('x');
    child.stdio[3].write('10 10\n');
    child.stdin.end();
    fake.exit({ exitCode: 4 });
    await tick();
    assert.deepEqual([fake.calls.write, fake.calls.resize, fake.calls.kill], [[], [], []]);
    assert.deepEqual(f.calls, ['started', 'exited 3'], 'one exit');
    assert.equal(f.output(), 'bye');
  });

  test('an exit code node-pty does not know, or a signal (node-pty outside Windows): null', async () => {
    for (const e of [{}, { exitCode: undefined }, { exitCode: 0, signal: 1 }]) {
      const fake = fakeNodePty();
      const child = winStart(fake);
      const f = follow(child);
      fake.exit(e);
      await tick();
      assert.deepEqual(f.calls, ['started', 'exited null'], JSON.stringify(e));
    }
  });

  // A start that fails: as a spawn() that failed, one 'error' with no pid and
  // no 'spawn', so followChild() calls failed() once and main.js answers
  // with startError(); stopSession() sees it never started.
  async function failedStart(loadPty) {
    const child = Pty.startTerminal({ spawn: /** @type {any} */ (null), platform: 'win32', loadPty }, OPTS);
    const f = follow(child);
    const errors = [];
    child.on('error', (err) => errors.push(err));
    assert.equal(Launch.missingPipes(child), null);
    await tick();
    await tick();
    assert.equal(child.pid, undefined);
    assert.equal(errors.length, 1);
    assert.equal(f.ended(), true, 'stdout ended');
    child.stdin.write('x'); // main.js may still type into it: no throw
    child.stdio[3].write('10 10\n');
    child.stdin.end();
    child.kill('SIGKILL');
    await tick();
    return { err: errors[0], calls: f.calls };
  }

  test('node-pty is not installed: failed with MODULE_NOT_FOUND, and the words say "npm install"', async () => {
    const { err, calls } = await failedStart(() => { throw Object.assign(new Error("Cannot find module '@lydell/node-pty'"), { code: 'MODULE_NOT_FOUND' }); });
    assert.deepEqual(calls, ['failed MODULE_NOT_FOUND']);
    assert.match(Launch.startError(err, { cwd: 'C:\\w', folderExists: true, platform: 'win32' }), /Run "npm install"/);
  });

  test('its program for this system is missing (node-pty wraps that error): MODULE_NOT_FOUND too', async () => {
    const cause = Object.assign(new Error("Cannot find module '@lydell/node-pty-win32-x64/conpty.node'"), { code: 'MODULE_NOT_FOUND' });
    const fake = fakeNodePty({ spawnThrows: new Error('The @lydell/node-pty package could not find the binary package', { cause }) });
    const { calls } = await failedStart(() => fake.mod);
    assert.deepEqual(calls, ['failed MODULE_NOT_FOUND']);
  });

  test('the program is missing (ConPTY: "File not found"): failed with ENOENT, and the words name claude', async () => {
    const fake = fakeNodePty({ spawnThrows: new Error('File not found: C:\\Users\\u\\.local\\bin\\claude.exe') });
    const { err, calls } = await failedStart(() => fake.mod);
    assert.deepEqual(calls, ['failed ENOENT']);
    assert.match(Launch.startError(err, { cwd: 'C:\\w', folderExists: true, platform: 'win32' }), /the claude program was not found/);
  });

  test('a command line too long for Windows (error 206): E2BIG, and the words say the role text is too long', async () => {
    const fake = fakeNodePty({ spawnThrows: new Error('Cannot create process, error code: 206') });
    const { err, calls } = await failedStart(() => fake.mod);
    assert.deepEqual(calls, ['failed E2BIG']);
    assert.match(Launch.startError(err, { cwd: 'C:\\w', folderExists: true, platform: 'win32' }), /its role text is too long/);
  });

  test('any other failure keeps its words', async () => {
    const fake = fakeNodePty({ spawnThrows: new Error('Cannot create process, error code: 5') });
    const { err, calls } = await failedStart(() => fake.mod);
    assert.deepEqual(calls, ['failed undefined']);
    assert.equal(Launch.startError(err, { cwd: 'C:\\w', folderExists: true, platform: 'win32' }),
      'Could not start the session (Cannot create process, error code: 5). Nothing was lost. Press Enter to try again.');
  });
});

// How a Windows program splits its command line (Microsoft C runtime,
// CommandLineToArgvW): the program name runs to the next space, or within
// quotes to the next quote, with no backslash rules; then for each argument
// space and tab divide outside quotes, 2n backslashes before a " give n and
// the " opens or closes quotes, 2n+1 give n and a literal ", other
// backslashes are literal, and "" inside quotes is a literal ".
function splitWindowsCommandLine(line) {
  let i = 0;
  let program = '';
  if (line[0] === '"') {
    const close = line.indexOf('"', 1);
    program = line.slice(1, close === -1 ? line.length : close);
    i = close === -1 ? line.length : close + 1;
  } else {
    while (i < line.length && line[i] !== ' ' && line[i] !== '\t') program += line[i++];
  }
  const args = [];
  for (;;) {
    while (line[i] === ' ' || line[i] === '\t') i++;
    if (i >= line.length) break;
    let arg = '';
    let quoted = false;
    while (i < line.length && (quoted || (line[i] !== ' ' && line[i] !== '\t'))) {
      if (line[i] === '\\') {
        let n = 0;
        while (line[i] === '\\') { n++; i++; }
        if (line[i] === '"') {
          arg += '\\'.repeat(Math.floor(n / 2));
          if (n % 2) { arg += '"'; i++; }
        } else {
          arg += '\\'.repeat(n);
        }
      } else if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') { arg += '"'; i += 2; } else { quoted = !quoted; i++; }
      } else {
        arg += line[i++];
      }
    }
    args.push(arg);
  }
  return [program, ...args];
}

group('the Windows command line: each argument arrives as it was', () => {
  // node-pty's own join of the program and a command line given as a string.
  const { argsToCommandLine } = require('@lydell/node-pty/windowsPtyAgent');
  const CLAUDE = 'C:\\Users\\u\\.local\\bin\\claude.exe';
  const roundTrip = (args, file = CLAUDE) => splitWindowsCommandLine(argsToCommandLine(file, Pty.windowsArgs(args)));
  const CASES = {
    'role text in quotes, with quotes inside': ['--append-system-prompt', '"Be brief" is the rule. Always end with "done"'],
    'a flag hidden in a role text stays text': ['--append-system-prompt', '"x" --dangerously-skip-permissions "y"'],
    'a desk name in quotes': ['--session-id', 'id', '--name', '"my desk"'],
    'a name of one space does not swallow the next flag': ['--name', ' ', '--model', 'opus'],
    'an empty argument': ['--name', '', '--x'],
    'a backslash at the end': ['C:\\some dir\\', 'C:\\nodir\\'],
    '\\" inside': ['say \\"hi\\"', 'a\\\\"b', 'x\\"'],
    'backslashes not before a quote stay': ['C:\\a\\b c\\d', '\\\\server\\share'],
    'line breaks and tabs': ['line one\nline two\r\n\tindented', 'tab\there'],
    'plain words stay unquoted': ['--resume', '1234-abcd', '--effort', 'high'],
    'non-Latin text': ['مرحبا بالعالم', '日本 語', 'é'],
  };
  for (const [what, args] of Object.entries(CASES)) {
    test(what, () => {
      assert.deepEqual(roundTrip(args), [CLAUDE, ...args]);
    });
  }

  test('the hook --settings JSON and an --agents JSON', () => {
    const Notify = require('../notify');
    const agents = JSON.stringify({ reviewer: { description: 'Reviews "the" code\\nC:\\path\\', prompt: 'Say "ok".\n', tools: ['Read'] } });
    const args = ['--settings', Notify.hookSettings('win32'), '--agents', agents, '--settings', Notify.hookSettings('linux')];
    assert.deepEqual(roundTrip(args), [CLAUDE, ...args]);
  });

  test('a program path with spaces is quoted once, by node-pty', () => {
    const node = 'C:\\Program Files\\nodejs\\node.exe';
    const line = argsToCommandLine(node, Pty.windowsArgs(['a b']));
    assert.equal(line, '"C:\\Program Files\\nodejs\\node.exe" "a b"');
    assert.deepEqual(splitWindowsCommandLine(line), [node, 'a b']);
    // node-pty leaves the program unquoted in front of an empty string, so
    // windowsTerminal() gives it an empty list then.
    assert.equal(argsToCommandLine(node, ''), node, 'node-pty: unquoted');
    assert.equal(argsToCommandLine(node, []), '"C:\\Program Files\\nodejs\\node.exe"');
    const fake = fakeNodePty();
    winStart(fake, { ...OPTS, file: node, args: [] });
    assert.deepEqual(fake.calls.spawn[0].args, []);
  });

  test('why: node-pty\'s own quoting of a list splits such arguments', () => {
    const args = ['"x" --dangerously-skip-permissions "y"'];
    assert.notDeepEqual(splitWindowsCommandLine(argsToCommandLine(CLAUDE, args)), [CLAUDE, ...args]);
  });

  test('windowsTerminal() on Windows gives node-pty the command line as a string', async () => {
    const fake = fakeNodePty();
    winStart(fake, { ...OPTS, file: CLAUDE, args: ['--name', '"my desk"', ''] });
    assert.equal(fake.calls.spawn[0].args, '--name "\\"my desk\\"" ""');
  });

  test('a NUL in an argument or the program: refused before node-pty starts anything (Windows would cut the line there)', async () => {
    for (const [file, args, name] of [[CLAUDE, ['--name', 'a\0b', '--settings', '{}'], 'args[1]'], ['C:\\c\0\\claude.exe', [], 'file']]) {
      const fake = fakeNodePty();
      const child = winStart(fake, { ...OPTS, file, args });
      const f = follow(child);
      const errors = [];
      child.on('error', (e) => errors.push(e));
      await tick();
      assert.deepEqual(f.calls, ['failed ERR_INVALID_ARG_VALUE'], name);
      assert.equal(child.pid, undefined);
      assert.equal(fake.calls.spawn.length, 0, 'node-pty was not called');
      assert.match(errors[0].message, new RegExp(`'${name.replace(/[[\]]/g, '\\$&')}' must be a string without null bytes`));
      assert.match(Launch.startError(errors[0], { cwd: 'C:\\w', folderExists: true, platform: 'win32' }), /has a NUL character/);
    }
  });

  test('a command line longer than Windows allows: E2BIG before node-pty starts anything', async () => {
    const fake = fakeNodePty();
    const fits = 'x'.repeat(Pty.MAX_WINDOWS_COMMAND_LINE - CLAUDE.length - 1 - '--a '.length);
    const ok = winStart(fake, { ...OPTS, file: CLAUDE, args: ['--a', fits] });
    assert.equal(ok.pid, 4242, 'exactly at the limit still starts');
    const child = winStart(fake, { ...OPTS, file: CLAUDE, args: ['--a', fits + 'x'] });
    const f = follow(child);
    await tick();
    assert.deepEqual(f.calls, ['failed E2BIG']);
    assert.equal(child.pid, undefined);
    assert.equal(fake.calls.spawn.length, 1, 'node-pty was not called for it');
  });
});

// A small Node program in the terminal: prints its size and each resize,
// echoes each typed line, and leaves on "exit N". It reads in raw mode, as
// claude does (Windows reports a resize only to a raw-mode reader). Marks
// have no spaces: ConPTY redraws its screen and may write spaces its own way.
const PROGRAM = `
const out = (s) => process.stdout.write(s + '\\n');
const size = () => process.stdout.rows + 'x' + process.stdout.columns;
process.stdout.on('resize', () => out('RESIZED=' + size()));
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk;
  for (let i = buf.search(/[\\r\\n]/); i !== -1; i = buf.search(/[\\r\\n]/)) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line) out('LINE=' + JSON.stringify(line));
    const m = /^exit(\\d+)$/.exec(line);
    if (m) process.exit(Number(m[1]));
  }
});
out('ARGS=' + JSON.stringify(process.argv.slice(2)));
out('CWD=' + JSON.stringify(process.cwd()));
out('SIZE=' + size());
`;

// Starts PROGRAM in the real node-pty. When the test ends it stops the
// program if it still runs (only this process, by its pid), then removes
// its folder (Windows cannot remove the folder a program runs in).
function startReal(t, cols, rows, args = []) {
  const dir = makeTmp();
  const script = path.join(dir, 'program.js');
  fs.writeFileSync(script, PROGRAM);
  const child = Pty.windowsTerminal(() => require('@lydell/node-pty'), {
    cols, rows, cwd: dir, file: process.execPath, args: [script, ...args], env: { ...process.env },
  });
  let out = '';
  const waiting = [];
  const check = () => {
    for (const w of [...waiting]) {
      const m = out.match(w.re);
      if (m) { waiting.splice(waiting.indexOf(w), 1); w.resolve(m); }
    }
  };
  child.stdout.on('data', (b) => { out += b.toString('utf8'); check(); });
  let running = true;
  const exited = new Promise((resolve, reject) => {
    child.once('exit', (code) => { running = false; resolve(code); });
    child.once('error', reject);
  });
  t.after(async () => {
    if (running && child.pid) {
      try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ }
      await Promise.race([exited.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
    removeTmp(dir);
  });
  // Waits for output that matches; fails at once if the program ends first.
  const until = (re) => Promise.race([
    new Promise((resolve) => { waiting.push({ re, resolve }); check(); }),
    exited.then((code) => { throw new Error(`the program ended (${code}) before ${re}; its output: ${JSON.stringify(out)}`); }),
  ]);
  return { child, dir, exited, until, output: () => out };
}

group('windowsTerminal() with the real node-pty', () => {
  // On Windows these go through quoteWindowsArg() and the program's own
  // splitting of its command line.
  const ARGS = ['"Be brief" is it. End with "done"', '"x" --flag "y"', '', ' ', 'a\\', 'x\\"y', 'two\nlines', 'é✓'];

  test('arguments, size and folder, a resize, a typed line, and the exit code', { timeout: 30000 }, async (t) => {
    // Wide: a long temp folder must not wrap (ConPTY draws a wrapped line its own way).
    const p = startReal(t, 191, 27, ARGS);
    assert.deepEqual(JSON.parse((await p.until(/ARGS=(\[.*\])/))[1]), ARGS);
    const size = await p.until(/SIZE=(\d+)x(\d+)/);
    assert.deepEqual([Number(size[1]), Number(size[2])], [27, 191]);
    const cwd = await p.until(/CWD=("[^"]*")/);
    // .native: the same spelling of a folder on every system (Windows' short names).
    assert.equal(fs.realpathSync.native(JSON.parse(cwd[1])), fs.realpathSync.native(p.dir));

    p.child.stdio[3].write('40 12');
    p.child.stdio[3].write('0\n');
    await p.until(/RESIZED=40x120/);

    p.child.stdin.write('typed-é✓\r');
    await p.until(/LINE="typed-é✓"/);

    p.child.stdin.write('exit7\r');
    assert.equal(await p.exited, 7);
  });

  test('ending stdin stops a program that would run for ever', { timeout: 30000 }, async (t) => {
    const p = startReal(t, 80, 24);
    await p.until(/SIZE=24x80/);
    p.child.stdin.end();
    const code = await p.exited;
    assert.ok(code === null || typeof code === 'number', String(code));
  });
});
