// launch.js: new vs resumed conversation and its exact argv, finding a saved
// transcript, and the environment `claude` gets (CLAUDE_* / ELECTRON_*
// removed, CLAUDE_CONFIG_DIR only for work).
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Launch = require('../launch');
const WF = require('../workflows');
const { tmpFor, NEEDS_LINUX_ARG_LIMIT } = require('./helpers');

const ID = '11111111-aaaa-4aaa-8aaa-111111111111';
const RESUME = '22222222-bbbb-4bbb-8bbb-222222222222';
const desk = (extra = {}) => ({ id: ID, name: 'Parser work', role: 'assistant', cwd: '/w', ...extra });
const saved = (...ids) => (id) => ids.includes(id);

group('claudeArgs(): new or resumed conversation', () => {
  test('a desk with no saved conversation starts one under its own id and name', () => {
    const asked = [];
    const r = Launch.claudeArgs(desk(), { rules: '', exists: (id) => { asked.push(id); return false; } });
    assert.deepEqual(r, { args: ['--session-id', ID, '--name', 'Parser work'], fresh: true, sessionId: ID });
    assert.deepEqual(asked, [ID]);
  });

  test('a saved conversation is resumed; the name is not passed again', () => {
    const r = Launch.claudeArgs(desk(), { rules: 'Be brief.', exists: saved(ID) });
    assert.deepEqual(r, { args: ['--resume', ID, '--append-system-prompt', 'Be brief.'], fresh: false, sessionId: ID });
  });

  test('resumeId (sidebar or /clear) is the conversation, not desk.id', () => {
    const asked = [];
    const r = Launch.claudeArgs(desk({ resumeId: RESUME }), { rules: '', exists: (id) => { asked.push(id); return id === RESUME; } });
    assert.deepEqual(r, { args: ['--resume', RESUME], fresh: false, sessionId: RESUME });
    assert.deepEqual(asked, [RESUME]);
  });

  test('a resumeId with nothing saved yet ("new conversation") starts it under that id', () => {
    const r = Launch.claudeArgs(desk({ resumeId: RESUME }), { rules: '', exists: saved(ID) });
    assert.deepEqual(r.args, ['--session-id', RESUME, '--name', 'Parser work']);
  });

  test('plan first: --permission-mode plan on the new conversation only', () => {
    const d = desk({ workflow: { preset: 'plan', model: 'opus', effort: 'medium', planFirst: true, roles: [] } });
    const lead = WF.leadText(WF.normalize(d.workflow));
    assert.deepEqual(Launch.claudeArgs(d, { rules: 'R', exists: saved() }).args, [
      '--session-id', ID, '--name', 'Parser work', '--model', 'opus', '--effort', 'medium',
      '--permission-mode', 'plan', '--append-system-prompt', 'R\n\n' + lead,
    ]);
    assert.deepEqual(Launch.claudeArgs(d, { rules: 'R', exists: saved(ID) }).args, [
      '--resume', ID, '--model', 'opus', '--effort', 'medium', '--append-system-prompt', 'R\n\n' + lead,
    ]);
  });

  test('a saved workflow is normalised before use', () => {
    const d = desk({ workflow: { model: 'gpt-9', effort: 'medium', planFirst: 1, rounds: 9, roles: [{ key: 'reviewer', access: 'root' }], extra: 'x' } });
    const args = Launch.claudeArgs(d, { rules: '', exists: saved(ID) }).args;
    assert.deepEqual(args.slice(0, 4), ['--resume', ID, '--effort', 'medium']);
    assert.equal(args[4], '--agents');
    assert.deepEqual(Object.keys(JSON.parse(args[5])), ['reviewer']);
    assert.deepEqual(JSON.parse(args[5]).reviewer.tools, ['Read', 'Grep', 'Glob']);
  });

  test('no workflow and no rules: only the session flags', () => {
    assert.deepEqual(Launch.claudeArgs(desk({ workflow: null }), { rules: '', exists: saved() }).args,
      ['--session-id', ID, '--name', 'Parser work']);
  });
});

group('transcriptExists()', () => {
  test('looks for <id>.jsonl in every project folder, read-only', (t) => {
    const projects = path.join(tmpFor(t), 'projects');
    fs.mkdirSync(path.join(projects, '-work-a'), { recursive: true });
    fs.mkdirSync(path.join(projects, 'renamed'), { recursive: true });
    fs.writeFileSync(path.join(projects, 'renamed', ID + '.jsonl'), '{}\n');
    fs.writeFileSync(path.join(projects, RESUME + '.jsonl'), '{}\n'); // not in a folder
    fs.mkdirSync(path.join(projects, '-work-a', RESUME), { recursive: true }); // a session folder, no file
    const before = fs.readdirSync(projects, { recursive: true }).sort();
    assert.equal(Launch.transcriptExists(projects, ID), true);
    assert.equal(Launch.transcriptExists(projects, RESUME), false);
    assert.equal(Launch.transcriptExists(projects, 'nope'), false);
    assert.deepEqual(fs.readdirSync(projects, { recursive: true }).sort(), before, 'nothing written');
  });

  test('a missing projects folder means not saved', (t) => {
    assert.equal(Launch.transcriptExists(path.join(tmpFor(t), 'none'), ID), false);
  });
});

group('claudeEnv()', () => {
  const base = {
    HOME: '/home/u', LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin', TERM: 'dumb', ANTHROPIC_API_KEY: 'k',
    CLAUDE_CONFIG_DIR: '/inherited/config', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDECODE: '1', CLAUDE: 'kept', CLAUDEX: 'kept', claude_lower: 'kept',
    ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', CHROME_DESKTOP: 'x.desktop', GDK_BACKEND: 'x11', NO_AT_BRIDGE: '1',
  };
  const KEPT = { HOME: '/home/u', LANG: 'en_US.UTF-8', ANTHROPIC_API_KEY: 'k', CLAUDE: 'kept', CLAUDEX: 'kept', claude_lower: 'kept' };

  test('personal: every CLAUDE_* / ELECTRON_* removed, no CLAUDE_CONFIG_DIR', () => {
    const env = Launch.claudeEnv({ env: base, claudeBin: '/opt/claude/bin/claude', home: '/home/u', configDir: null, platform: 'linux' });
    assert.deepEqual(env, {
      ...KEPT, TERM: 'xterm-256color', COLORTERM: 'truecolor', PATH: '/opt/claude/bin:/home/u/.local/bin:/usr/bin:/bin',
    });
  });

  test('work: CLAUDE_CONFIG_DIR is the profile folder, not the inherited one', () => {
    const env = Launch.claudeEnv({ env: base, claudeBin: '/opt/claude/bin/claude', home: '/home/u', configDir: '/home/u/.claude-work', platform: 'linux' });
    assert.deepEqual(env, {
      ...KEPT, TERM: 'xterm-256color', COLORTERM: 'truecolor', PATH: '/opt/claude/bin:/home/u/.local/bin:/usr/bin:/bin',
      CLAUDE_CONFIG_DIR: '/home/u/.claude-work',
    });
  });

  test('the given env is not changed; no PATH is fine', () => {
    const copy = { ...base };
    Launch.claudeEnv({ env: base, claudeBin: '/b/claude', home: '/h', configDir: '/h/.w', platform: 'linux' });
    assert.deepEqual(base, copy);
    assert.equal(Launch.claudeEnv({ env: {}, claudeBin: '/b/claude', home: '/h', configDir: null, platform: 'linux' }).PATH, '/b:/h/.local/bin');
  });

  test('macOS: the same as Linux', () => {
    const env = Launch.claudeEnv({ env: base, claudeBin: '/opt/claude/bin/claude', home: '/home/u', configDir: null, platform: 'darwin' });
    assert.deepEqual(env, Launch.claudeEnv({ env: base, claudeBin: '/opt/claude/bin/claude', home: '/home/u', configDir: null, platform: 'linux' }));
  });

  group('Windows', () => {
    const winBase = {
      USERPROFILE: 'C:\\Users\\u', Path: 'C:\\Windows;C:\\Tools', ANTHROPIC_API_KEY: 'k', TERM: 'xterm',
      claude_config_dir: 'C:\\old', Claude_Code_Entrypoint: 'cli', ClaudeCode: '1', electron_run_as_node: '1', CLAUDE: 'kept',
    };
    const win = (configDir) => Launch.claudeEnv({
      env: winBase, claudeBin: 'D:\\claude\\claude.exe', home: 'C:\\Users\\u', configDir, platform: 'win32',
    });

    test('one PATH, in its own spelling, joined with ";"', () => {
      const env = win(null);
      assert.deepEqual(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH'), ['Path']);
      assert.equal(env.Path, 'D:\\claude;C:\\Users\\u\\.local\\bin;C:\\Windows;C:\\Tools');
    });

    test('CLAUDE_* and ELECTRON_* go in any case of their name (Windows ignores it); no TERM is set', () => {
      assert.deepEqual(win(null), {
        USERPROFILE: 'C:\\Users\\u', Path: 'D:\\claude;C:\\Users\\u\\.local\\bin;C:\\Windows;C:\\Tools',
        ANTHROPIC_API_KEY: 'k', TERM: 'xterm', CLAUDE: 'kept', COLORTERM: 'truecolor',
      });
      assert.equal(Launch.claudeEnv({ env: {}, claudeBin: 'C:\\c\\claude.exe', home: 'C:\\h', configDir: null, platform: 'win32' }).TERM, undefined);
    });

    test('work: CLAUDE_CONFIG_DIR is the profile folder, and the only spelling of it', () => {
      const env = win('C:\\Users\\u\\.claude-work');
      assert.equal(env.CLAUDE_CONFIG_DIR, 'C:\\Users\\u\\.claude-work');
      assert.deepEqual(Object.keys(env).filter((k) => k.toUpperCase() === 'CLAUDE_CONFIG_DIR'), ['CLAUDE_CONFIG_DIR']);
    });

    test('no PATH at all: PATH', () => {
      assert.equal(Launch.claudeEnv({ env: {}, claudeBin: 'C:\\c\\claude.exe', home: 'C:\\h', configDir: null, platform: 'win32' }).PATH,
        'C:\\c;C:\\h\\.local\\bin');
    });
  });
});

// BUGS.md 1: a terminal helper that cannot be started.
group('followChild(): a start that fails, and exit and error together', () => {
  const { spawn } = require('child_process');
  const { EventEmitter } = require('events');
  const follow = (child) => {
    const calls = [];
    Launch.followChild(child, {
      started: () => calls.push('started'),
      failed: (err) => calls.push('failed ' + err.code),
      exited: (code) => calls.push('exited ' + code),
      other: (err) => calls.push('other ' + err.code),
    });
    return calls;
  };
  // 'close' is the last event of a child, also of one that failed to start.
  const closed = (child) => new Promise((r) => child.on('close', r));

  test('a missing program: failed once with ENOENT, never exited, no uncaught error', async () => {
    const child = spawn('claude-office-no-such-program', [], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    const calls = follow(child);
    await closed(child);
    assert.equal(child.pid, undefined);
    assert.deepEqual(calls, ['failed ENOENT']);
  });

  // Windows has no such folder mode: chmod only sets read-only there.
  const noLock = process.platform === 'win32' ? 'Windows ignores the folder mode' : process.getuid?.() === 0 && 'root may enter any folder';
  test('a folder that may not be entered: failed once with EACCES', { skip: noLock }, async (t) => {
    const dir = path.join(tmpFor(t), 'locked');
    fs.mkdirSync(dir, { mode: 0o000 });
    let calls;
    try {
      const child = spawn(process.execPath, ['-e', ''], { cwd: dir });
      calls = follow(child);
      await closed(child);
    } finally { fs.chmodSync(dir, 0o700); } // so the temp folder can be removed
    assert.deepEqual(calls, ['failed EACCES']);
  });

  test('a program that starts: started, then exited with its code', async () => {
    const child = spawn(process.execPath, ['-e', 'process.exit(3)']);
    const calls = follow(child);
    await closed(child);
    assert.deepEqual(calls, ['started', 'exited 3']);
  });

  test('error, then exit (Node may send both): only failed', () => {
    const child = Object.assign(new EventEmitter(), { pid: undefined });
    const calls = follow(child);
    child.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' }));
    child.emit('exit', -2);
    assert.deepEqual(calls, ['failed ENOENT']);
  });

  test('an error of a process that did start (a failed kill) is not a failed start', () => {
    const child = Object.assign(new EventEmitter(), { pid: 42 });
    const calls = follow(child);
    child.emit('spawn');
    child.emit('error', Object.assign(new Error('x'), { code: 'EPERM' }));
    child.emit('exit', 0);
    assert.deepEqual(calls, ['started', 'other EPERM', 'exited 0']);
  });

  test('too long an argument list: spawn() throws E2BIG at once (why main.js catches it)', { skip: NEEDS_LINUX_ARG_LIMIT }, () => {
    assert.throws(() => spawn(process.execPath, ['-e', '', 'x'.repeat(140000)]), { code: 'E2BIG' });
  });
});

// BUGS.md 1: with too many open files, spawn() returns a child without pipes.
group('missingPipes(): a child that Node started without pipes', () => {
  const { spawn, execFileSync } = require('child_process');

  test('a normal start has its pipes: null, so main.js goes on', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    assert.equal(Launch.missingPipes(child), null);
    await new Promise((r) => child.on('close', r));
  });

  test('EMFILE: no pipes, the promise gives the error, nothing uncaught', { skip: process.platform === 'win32' && 'needs sh and ulimit' }, () => {
    // In a separate node with a low open-file limit: use up the files, then spawn().
    const script = `
      const fs = require('fs'); const { spawn } = require('child_process');
      const Launch = require(${JSON.stringify(path.join(__dirname, '..', 'launch.js'))});
      let uncaught = null;
      process.on('uncaughtException', (e) => { uncaught = e.code || e.message; });
      const fds = []; try { for (;;) fds.push(fs.openSync('/dev/null', 'r')); } catch {}
      const child = spawn(process.execPath, ['-e', ''], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
      const pipes = [child.stdin, child.stdout, child.stderr, child.stdio && child.stdio[3]].map((p) => !!p);
      const waiting = Launch.missingPipes(child);
      for (const fd of fds) fs.closeSync(fd);
      let code = null;
      Promise.resolve(waiting).then((err) => { code = err && err.code; });
      process.on('exit', () => console.log(JSON.stringify({ pipes, pid: child.pid, code, uncaught }))); // when nothing is left to come`;
    const out = execFileSync('sh', ['-c', 'ulimit -n 64 && exec "$0" -e "$1"', process.execPath, script], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(out), { pipes: [false, false, false, false], code: 'EMFILE', uncaught: null });
  });
});

group('startError(): the reason in plain words', () => {
  const err = (code) => Object.assign(new Error('spawn python3 ' + code), { code });
  test('python3 missing', () => {
    assert.equal(Launch.startError(err('ENOENT'), { cwd: '/w', folderExists: true, platform: 'linux' }),
      'Could not start the session: python3 was not found. Nothing was lost. Install Python 3, then press Enter to try again.');
  });
  test('the folder vanished', () => {
    assert.equal(Launch.startError(err('ENOENT'), { cwd: '/w', folderExists: false }),
      'Could not start the session: the folder /w was not found. Nothing was lost. Press Enter to try again.');
  });
  test('a folder that may not be entered', () => {
    assert.equal(Launch.startError(err('EACCES'), { cwd: '/w', folderExists: true }),
      'Could not start the session: no permission to open the folder /w. Nothing was lost. Check its permissions, then press Enter to try again.');
  });
  test('too long a role text', () => {
    assert.equal(Launch.startError(err('E2BIG'), { cwd: '/w', folderExists: true }),
      'Could not start the session: its role text is too long. Nothing was lost. Shorten it in the Workflow tab, then press Enter to try again.');
  });
  test('Windows: a program that is missing is claude (no python3 there)', () => {
    assert.equal(Launch.startError(err('ENOENT'), { cwd: 'C:\\w', folderExists: true, platform: 'win32' }),
      'Could not start the session: the claude program was not found. Nothing was lost. Check that Claude Code is installed, then press Enter to try again.');
    assert.equal(Launch.startError(err('ENOENT'), { cwd: 'C:\\w', folderExists: false, platform: 'win32' }),
      'Could not start the session: the folder C:\\w was not found. Nothing was lost. Press Enter to try again.');
  });
  test('the terminal module is not installed (Windows: node-pty)', () => {
    assert.equal(Launch.startError(err('MODULE_NOT_FOUND'), { cwd: 'C:\\w', folderExists: true }),
      'Could not start the session: the terminal module is not installed. Nothing was lost. Run "npm install" in the app\'s folder, then press Enter to try again.');
  });
  test('a NUL in an argument (spawn() refuses it; so does pty.js on Windows)', () => {
    const { spawn } = require('child_process');
    let thrown;
    try { spawn(process.execPath, ['-e', '', 'role\0text']); } catch (e) { thrown = e; }
    assert.equal(thrown?.code, 'ERR_INVALID_ARG_VALUE');
    assert.equal(Launch.startError(thrown, { cwd: '/w', folderExists: true }),
      'Could not start the session: its name, folder or role text has a NUL character, which no program can be given. Nothing was lost. Remove it, then press Enter to try again.');
    assert.equal(Launch.startError(Object.assign(new TypeError('bad'), { code: 'ERR_INVALID_ARG_VALUE' }), { cwd: '/w', folderExists: true }),
      'Could not start the session (bad). Nothing was lost. Press Enter to try again.', 'another bad value: its own words');
  });
  test('anything else: the code', () => {
    assert.equal(Launch.startError(err('EMFILE'), { cwd: '/w', folderExists: true }),
      'Could not start the session (EMFILE). Nothing was lost. Press Enter to try again.');
    assert.equal(Launch.startError(new Error('odd'), { cwd: '/w', folderExists: true }),
      'Could not start the session (odd). Nothing was lost. Press Enter to try again.');
  });
});

group('termSize(): a terminal width or height from the page', () => {
  test('a whole number from 1 to 65535 is used; a fraction is cut', () => {
    assert.equal(Launch.termSize(1, 100), 1);
    assert.equal(Launch.termSize(80, 100), 80);
    assert.equal(Launch.termSize(65535, 100), 65535);
    assert.equal(Launch.termSize(80.9, 100), 80);
  });

  test('BUGS.md: outside what pty_helper.py can set (0 to 65535, and 0 is no size): the fallback', () => {
    for (const v of [0, -1, 0.5, 65536, 1e9, 2 ** 32 + 80, -(2 ** 32) + 80]) assert.equal(Launch.termSize(v, 100), 100, String(v));
    assert.equal(Launch.termSize(70000, null), null);
  });

  test('not a number: the fallback (the page always sends numbers)', () => {
    for (const v of [undefined, null, NaN, Infinity, -Infinity, '80', [80], { cols: 80 }, true]) {
      assert.equal(Launch.termSize(v, 30), 30, String(v));
    }
  });
});
