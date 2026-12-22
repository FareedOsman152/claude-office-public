// platform.js: what differs between Linux, macOS and Windows. Every function
// takes the system as an argument, so all three are checked on any system.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const Platform = require('../platform');

group('claudeCandidates(): where `claude` may be, best guess first', () => {
  test('Linux: each PATH folder in order, then ~/.local/bin, then nvm newest first', () => {
    const c = Platform.claudeCandidates({
      platform: 'linux', env: { PATH: '/usr/local/bin::/usr/bin' }, home: '/home/u', nvmVersions: ['v22.1.0', 'v20.0.0'],
    });
    assert.deepEqual(c, [
      '/usr/local/bin/claude', '/usr/bin/claude', '/home/u/.local/bin/claude',
      '/home/u/.nvm/versions/node/v22.1.0/bin/claude', '/home/u/.nvm/versions/node/v20.0.0/bin/claude',
    ]);
  });

  test('Linux: no PATH and no nvm is fine', () => {
    assert.deepEqual(Platform.claudeCandidates({ platform: 'linux', env: {}, home: '/home/u' }), ['/home/u/.local/bin/claude']);
  });

  test('macOS: Homebrew\'s folders after ~/.local/bin (a short PATH lacks them)', () => {
    const c = Platform.claudeCandidates({ platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, home: '/Users/u', nvmVersions: ['v22.1.0'] });
    assert.deepEqual(c, [
      '/usr/bin/claude', '/bin/claude', '/Users/u/.local/bin/claude',
      '/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/Users/u/.nvm/versions/node/v22.1.0/bin/claude',
    ]);
  });

  test('Homebrew\'s folders only on macOS', () => {
    const c = Platform.claudeCandidates({ platform: 'linux', env: {}, home: '/home/u' });
    assert.ok(!c.some((f) => f.startsWith('/opt/homebrew')));
  });

  test('Windows: claude.exe and the npm package\'s claude.exe in each PATH folder, then ~\\.local\\bin, then %APPDATA%\\npm', () => {
    const c = Platform.claudeCandidates({
      platform: 'win32',
      env: { Path: 'C:\\Windows\\system32;C:\\Program Files\\nodejs\\', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
      home: 'C:\\Users\\u',
    });
    const pkg = '\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe';
    assert.deepEqual(c, [
      'C:\\Windows\\system32\\claude.exe', 'C:\\Windows\\system32' + pkg,
      'C:\\Program Files\\nodejs\\claude.exe', 'C:\\Program Files\\nodejs' + pkg,
      'C:\\Users\\u\\.local\\bin\\claude.exe',
      'C:\\Users\\u\\AppData\\Roaming\\npm' + pkg,
    ]);
  });

  test('Windows: never the npm claude.cmd or a claude without .exe (cmd.exe would read the role text)', () => {
    const c = Platform.claudeCandidates({ platform: 'win32', env: { PATH: 'C:\\npm' }, home: 'C:\\Users\\u' });
    assert.ok(c.every((f) => f.endsWith('claude.exe')), c.join('\n'));
  });

  test('Windows: a quoted PATH folder loses its quotes; empty ones are skipped', () => {
    const c = Platform.claudeCandidates({ platform: 'win32', env: { PATH: '"C:\\My Tools";;C:\\bin' }, home: 'C:\\Users\\u' });
    assert.equal(c[0], 'C:\\My Tools\\claude.exe');
    assert.equal(c[2], 'C:\\bin\\claude.exe');
  });

  test('Windows: PATH is found in any spelling; nvm is not looked at, nor ~/.nvm', () => {
    for (const key of ['Path', 'PATH', 'path', 'pAtH']) {
      const c = Platform.claudeCandidates({ platform: 'win32', env: { [key]: 'D:\\tools' }, home: 'C:\\Users\\u', nvmVersions: ['v22.1.0'] });
      assert.equal(c[0], 'D:\\tools\\claude.exe', key);
      assert.ok(!c.some((f) => f.includes('.nvm')), key);
    }
  });

  test('a ";" is no divider outside Windows, nor ":" on Windows', () => {
    assert.deepEqual(Platform.claudeCandidates({ platform: 'linux', env: { PATH: '/a;b' }, home: '/h' })[0], '/a;b/claude');
    assert.deepEqual(Platform.claudeCandidates({ platform: 'win32', env: { PATH: 'C:\\a' }, home: 'C:\\h' })[0], 'C:\\a\\claude.exe');
  });
});

group('pathKey() and pathDirs()', () => {
  test('outside Windows the name is PATH, in that case only', () => {
    assert.equal(Platform.pathKey({ Path: '/x' }, 'linux'), 'PATH');
    assert.equal(Platform.pathKey({}, 'darwin'), 'PATH');
  });

  test('Windows: the spelling the environment has; PATH when it has none', () => {
    assert.equal(Platform.pathKey({ Path: 'C:\\x' }, 'win32'), 'Path');
    assert.equal(Platform.pathKey({ path: 'C:\\x', HOME: 'h' }, 'win32'), 'path');
    assert.equal(Platform.pathKey({}, 'win32'), 'PATH');
  });

  test('the folders, in order', () => {
    assert.deepEqual(Platform.pathDirs({ PATH: '/a::/b' }, 'linux'), ['/a', '/b']);
    assert.deepEqual(Platform.pathDirs({ Path: 'C:\\a;"C:\\b c";' }, 'win32'), ['C:\\a', 'C:\\b c']);
    assert.deepEqual(Platform.pathDirs({ PATH: '"/a"' }, 'linux'), ['"/a"'], 'quotes are part of the name outside Windows');
  });
});

group('loginShell(): the shell asked as a last resort', () => {
  test('$SHELL wins', () => {
    assert.equal(Platform.loginShell('linux', { SHELL: '/usr/bin/fish' }), '/usr/bin/fish');
    assert.equal(Platform.loginShell('darwin', { SHELL: '/bin/bash' }), '/bin/bash');
  });

  test('without $SHELL: bash on Linux, zsh on macOS (its default since 10.15)', () => {
    assert.equal(Platform.loginShell('linux', {}), '/bin/bash');
    assert.equal(Platform.loginShell('darwin', {}), '/bin/zsh');
  });

  test('Windows has none, whatever $SHELL says (Git Bash sets it)', () => {
    assert.equal(Platform.loginShell('win32', {}), null);
    assert.equal(Platform.loginShell('win32', { SHELL: '/usr/bin/bash' }), null);
  });
});

group('workCommand(): what the user types to run `claude` with the Work account', () => {
  test('a shell command on Linux and macOS, PowerShell on Windows', () => {
    assert.equal(Platform.workCommand('linux'), 'CLAUDE_CONFIG_DIR=~/.claude-work claude');
    assert.equal(Platform.workCommand('darwin'), 'CLAUDE_CONFIG_DIR=~/.claude-work claude');
    assert.equal(Platform.workCommand('win32'), '$env:CLAUDE_CONFIG_DIR = "$HOME\\.claude-work"; claude');
  });

  test('it ends with `claude`: the page puts --resume after it', () => {
    for (const p of /** @type {const} */ (['linux', 'darwin', 'win32'])) assert.match(Platform.workCommand(p), / claude$/, p);
  });
});

group('startFlags(): Electron\'s flags for the system', () => {
  test('--no-sandbox on Linux only', () => {
    assert.deepEqual(Platform.startFlags('linux'), ['--no-sandbox']);
    assert.deepEqual(Platform.startFlags('darwin'), []);
    assert.deepEqual(Platform.startFlags('win32'), []);
  });
});

group('isWindows() and pathFor()', () => {
  test('Windows paths on Windows, POSIX paths elsewhere', () => {
    assert.equal(Platform.isWindows('win32'), true);
    assert.equal(Platform.isWindows('linux'), false);
    assert.equal(Platform.pathFor('win32').join('C:\\a', 'b'), 'C:\\a\\b');
    assert.equal(Platform.pathFor('darwin').join('/a', 'b'), '/a/b');
  });
});

group('windowsPty(): what xterm.js must know on Windows', () => {
  test('Windows: ConPTY and the build from os.release()', () => {
    assert.deepEqual(Platform.windowsPty('win32', '10.0.22631'), { backend: 'conpty', buildNumber: 22631 });
    assert.deepEqual(Platform.windowsPty('win32', '10.0.19045'), { backend: 'conpty', buildNumber: 19045 });
  });

  test('Windows with a release it cannot read: ConPTY, no build', () => {
    for (const r of ['', '10.0', 'odd', '10.0.x']) assert.deepEqual(Platform.windowsPty('win32', r), { backend: 'conpty' }, r);
  });

  test('Linux and macOS: null, so the terminal\'s options stay as they are', () => {
    assert.equal(Platform.windowsPty('linux', '6.8.0-45-generic'), null);
    assert.equal(Platform.windowsPty('darwin', '24.1.0'), null);
  });
});
