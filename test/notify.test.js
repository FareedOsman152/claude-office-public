// notify.js: which change on a desk makes a desktop notification, and its words.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const Notify = require('../notify');
const { tmpFor, makeTmp, removeTmp } = require('./helpers');

const agent = (status, detail) => ({ status, current: { cat: status, label: '', detail } });

test('a turn that ends tells "finished"; a question tells "needs your input"', () => {
  assert.equal(Notify.turnNote('Ada', 'working', agent('idle'), true)?.kind, 'done');
  assert.equal(Notify.turnNote('Ada', 'working', agent('idle'), true)?.title, 'Ada finished');
  const ask = Notify.turnNote('Ada', 'working', agent('ask', 'Which file?'), true);
  assert.deepEqual(ask, { kind: 'ask', title: 'Ada needs your input', body: 'Which file?' });
});

test('no turn note before Enter, without a change, or while it still works', () => {
  assert.equal(Notify.turnNote('Ada', 'working', agent('idle'), false), null, 'not prompted: the old conversation');
  assert.equal(Notify.turnNote('Ada', undefined, agent('idle'), true), null, 'first snapshot');
  assert.equal(Notify.turnNote('Ada', 'idle', agent('idle'), true), null);
  assert.equal(Notify.turnNote('Ada', 'working', agent('working'), true), null);
  assert.equal(Notify.turnNote('Ada', 'working', undefined, true), null);
});

test('an exit: code 0 ended, another code or a signal failed, a stop by the app nothing', () => {
  assert.equal(Notify.exitNote('Ada', 0, false)?.kind, 'ended');
  assert.equal(Notify.exitNote('Ada', 3, false)?.kind, 'failed');
  assert.match(/** @type {any} */ (Notify.exitNote('Ada', 3, false)).body, /exit code 3/);
  assert.match(/** @type {any} */ (Notify.exitNote('Ada', null, false, 'linux')).body, /signal/);
  assert.match(/** @type {any} */ (Notify.exitNote('Ada', 247, false, 'linux')).body, /signal 9/);
  assert.equal(Notify.exitNote('Ada', 1, true), null);
  assert.equal(Notify.startNote('Ada', 'python3 was not found').kind, 'failed');
});

test('hook lines: a permission prompt tells, the idle reminder and junk do not', () => {
  const line = (o) => JSON.stringify(o);
  const perm = line({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  assert.deepEqual(Notify.hookNote('Ada', perm + '\n'),
    { kind: 'ask', title: 'Ada needs your input', body: 'Claude needs your permission to use Bash' });
  assert.equal(Notify.hookNote('Ada', line({ notification_type: 'idle_prompt', message: 'Claude is waiting for your input' })), null);
  assert.equal(Notify.hookNote('Ada', 'not json\n[1]\nnull\n'), null);
  // Older versions send no type: the idle reminder is known by its words.
  assert.equal(Notify.hookNote('Ada', line({ message: 'Claude is waiting for your input' })), null);
  assert.equal(Notify.hookNote('Ada', line({ message: 'Claude needs your permission to use Edit' }))?.kind, 'ask');
  // The newest one counts.
  const two = line({ notification_type: 'permission_prompt', message: 'first' }) + '\n' + line({ notification_type: 'elicitation_dialog', message: 'second' });
  assert.equal(Notify.hookNote('Ada', two)?.body, 'second');
});

test('Enter ends a prompt; a line break inside a paste does not', () => {
  assert.equal(Notify.typedEnter('hi\r'), true);
  assert.equal(Notify.typedEnter('\x1b[200~a\rb\x1b[201~'), false);
  assert.equal(Notify.typedEnter('x'), false);
  assert.equal(Notify.typedEnter(5), false);
});

test('a desk you look at in the focused window tells nothing', () => {
  assert.equal(Notify.shouldShow({ focused: true, viewing: 'a', deskId: 'a' }), false);
  assert.equal(Notify.shouldShow({ focused: false, viewing: 'a', deskId: 'a' }), true);
  assert.equal(Notify.shouldShow({ focused: true, viewing: 'b', deskId: 'a' }), true);
  assert.equal(Notify.shouldShow({ focused: true, viewing: null, deskId: 'a' }), true);
});

test('Windows has no signals: a large exit code is only a code', () => {
  const crash = 3221225477; // 0xC0000005, an access violation
  assert.equal(Notify.exitNote('Ada', crash, false, 'win32')?.body,
    'It stopped with exit code 3221225477. Open the desk and press Enter to resume it.');
  assert.match(/** @type {any} */ (Notify.exitNote('Ada', 247, false, 'win32')).body, /exit code 247/);
  assert.match(/** @type {any} */ (Notify.exitNote('Ada', 247, false, 'darwin')).body, /signal 9/);
  assert.equal(Notify.exitNote('Ada', null, false, 'win32')?.body, 'Its exit code is not known. Open the desk and press Enter to resume it.');
  assert.match(/** @type {any} */ (Notify.exitNote('Ada', null, false, 'linux')).body, /stopped by a signal/);
});

test('the hook settings are one Notification hook for prompts that wait for you', () => {
  const s = JSON.parse(Notify.hookSettings('linux'));
  assert.deepEqual(Object.keys(s), ['hooks']);
  assert.deepEqual(Object.keys(s.hooks), ['Notification']);
  assert.equal(s.hooks.Notification[0].matcher, 'permission_prompt|elicitation_dialog');
  assert.equal(s.hooks.Notification[0].hooks[0].command, Notify.HOOK_COMMAND);
});

test('Linux and macOS: an sh hook without a shell named; Windows: PowerShell, named', () => {
  for (const platform of /** @type {const} */ (['linux', 'darwin'])) {
    assert.deepEqual(JSON.parse(Notify.hookSettings(platform)).hooks.Notification[0].hooks, [{ type: 'command', command: Notify.HOOK_COMMAND }]);
  }
  const win = JSON.parse(Notify.hookSettings('win32'));
  assert.equal(win.hooks.Notification[0].matcher, 'permission_prompt|elicitation_dialog');
  assert.deepEqual(win.hooks.Notification[0].hooks, [{ type: 'command', shell: 'powershell', command: Notify.HOOK_COMMAND_WINDOWS }]);
});

// The hook commands, run for real as Claude Code runs them: its JSON on
// stdin, OFFICE_NOTIFY_FILE in the environment. What they write must be
// what hookNote() reads.
const PERM = JSON.stringify({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash — ünï 日本 مرحبا' });
const ELICIT = JSON.stringify({ notification_type: 'elicitation_dialog', message: 'second' });
/**
 * @param {string[]} cmd The shell and its arguments, the command last.
 * @param {{ quiet?: boolean }} [opts] quiet: says nothing on stderr either.
 */
function hookChecks(cmd, { quiet = false } = {}) {
  // stdin is a file, not a pipe: a hook that leaves without reading it
  // (nothing to write) would make writing to a pipe fail with EPIPE now and then.
  /** @param {string} input @param {string | undefined} file */
  const run = (input, file) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.toUpperCase() === 'OFFICE_NOTIFY_FILE') delete env[k];
    if (file !== undefined) env.OFFICE_NOTIFY_FILE = file;
    const dir = makeTmp();
    const inputFile = path.join(dir, 'input.json');
    fs.writeFileSync(inputFile, input);
    const fd = fs.openSync(inputFile, 'r');
    try {
      const r = spawnSync(cmd[0], cmd.slice(1), { stdio: [fd, 'pipe', 'pipe'], env, encoding: 'utf8' });
      assert.equal(r.error, undefined);
      return r;
    } finally {
      fs.closeSync(fd);
      removeTmp(dir);
    }
  };

  test('two runs append two lines, UTF-8 kept; hookNote() reads them; exit code 0', (t) => {
    const file = path.join(tmpFor(t), 'hook.jsonl');
    assert.equal(run(PERM, file).status, 0);
    assert.equal(run(ELICIT, file).status, 0);
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text, PERM + '\n' + ELICIT + '\n');
    assert.deepEqual(Notify.hookNote('Ada', text.split('\n')[0]),
      { kind: 'ask', title: 'Ada needs your input', body: 'Claude needs your permission to use Bash — ünï 日本 مرحبا' });
    assert.equal(Notify.hookNote('Ada', text)?.body, 'second');
  });

  test('OFFICE_NOTIFY_FILE not set or empty (a claude outside the app): nothing written, exit code 0', (t) => {
    const dir = tmpFor(t);
    assert.equal(run(PERM, undefined).status, 0);
    assert.equal(run(PERM, '').status, 0);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test('a file it cannot open (its folder is gone): exit code 0 all the same', (t) => {
    const r = run(PERM, path.join(tmpFor(t), 'gone', 'hook.jsonl'));
    assert.equal(r.status, 0);
    if (quiet) assert.equal(r.stderr, '');
  });
}

group('HOOK_COMMAND in sh', { skip: process.platform === 'win32' && 'Windows uses the PowerShell hook' }, () => {
  hookChecks(['sh', '-c', Notify.HOOK_COMMAND]);
});

// Windows PowerShell 5.1 is `powershell`, PowerShell 7 is `pwsh`: the command
// must work in both. Each one that is installed here is checked.
for (const shell of ['powershell', 'pwsh']) {
  const missing = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0']).error && `${shell} is not installed`;
  group(`HOOK_COMMAND_WINDOWS in ${shell}`, { skip: missing }, () => {
    hookChecks([shell, '-NoProfile', '-NonInteractive', '-Command', Notify.HOOK_COMMAND_WINDOWS], { quiet: true });
  });
}
