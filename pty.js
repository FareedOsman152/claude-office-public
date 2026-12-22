// Starts a program in a real terminal (a pseudo-terminal, PTY). Electron has
// none built in, and the systems differ:
//
// - Linux, macOS: pty_helper.py, a small Python program run as a child
//   process. Keystrokes go to its stdin, the screen comes from its stdout,
//   and "ROWS COLS" lines on fd 3 resize it.
// - Windows has no such PTY: there the node-pty module (ConPTY) is used. It
//   comes with ready-made programs, so nothing is compiled at `npm install`.
//   windowsTerminal() below wraps it so that it looks like the helper's
//   child process: the same stdin, stdout, fd 3 and events.
//
// So main.js handles one kind of object on every system. No Electron here.
const { EventEmitter } = require('events');
const { PassThrough, Writable } = require('stream');
const { StringDecoder } = require('string_decoder');
const path = require('path');
const { isWindows } = require('./platform');

const HELPER = path.join(__dirname, 'pty_helper.py');
// ConPTY keeps a size in a 16-bit signed number.
const MAX_CONPTY_SIZE = 32767;
// Windows starts a program with at most 32,767 characters of command line,
// the closing null included.
const MAX_WINDOWS_COMMAND_LINE = 32766;

/**
 * @typedef {object} TerminalOptions
 * @property {number} cols
 * @property {number} rows
 * @property {string} cwd The folder the program starts in.
 * @property {string} file The program.
 * @property {string[]} args
 * @property {NodeJS.ProcessEnv} env
 */
/** @typedef {import('child_process').ChildProcessWithoutNullStreams} Child */
/** @typedef {{ spawn(file: string, args: string[] | string, opts: object): NodePty }} NodePtyModule */
/**
 * @typedef {object} NodePty The part of a node-pty terminal that is used.
 * @property {number} pid
 * @property {(data: string) => void} write
 * @property {(cols: number, rows: number) => void} resize
 * @property {() => void} kill With no signal: Windows refuses any.
 * @property {(fn: (data: string) => void) => unknown} onData
 * @property {(fn: (e: { exitCode?: number, signal?: number }) => void) => unknown} onExit
 */

/** @returns {NodePtyModule} */
const loadNodePty = () => require('@lydell/node-pty');

// `spawn` is child_process.spawn, given by the caller (the tests of main.js
// replace it to follow the helpers). loadPty and platform are for tests.
/**
 * @param {{ spawn: typeof import('child_process').spawn, platform?: NodeJS.Platform, loadPty?: () => NodePtyModule }} sys
 * @param {TerminalOptions} o
 * @returns {Child}
 */
function startTerminal({ spawn, platform = process.platform, loadPty = loadNodePty }, o) {
  if (isWindows(platform)) return windowsTerminal(loadPty, o, platform);
  return spawn('python3', [HELPER, String(o.cols), String(o.rows), o.cwd, o.file, ...o.args], {
    cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
}

// Windows gives a program one command line, not a list of arguments; the
// program splits it again by the rules of the Microsoft C runtime (as
// CommandLineToArgvW does). So each argument is quoted by those rules:
// - quoted when it is empty or has a space, tab, line break or ";
// - a " inside gets a backslash, and the backslashes just before it are
//   doubled; so are the backslashes at the end of a quoted argument;
// - other backslashes stay as they are.
// node-pty's own quoting leaves an argument that starts and ends with "
// unquoted: a role text `"x" --dangerously-skip-permissions "y"` would reach
// claude as three arguments, one of them a real flag.
/** @param {string} arg */
function quoteWindowsArg(arg) {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const ch of arg) {
    if (ch === '\\') { slashes++; continue; }
    out += '\\'.repeat(ch === '"' ? slashes * 2 + 1 : slashes) + ch;
    slashes = 0;
  }
  return out + '\\'.repeat(slashes * 2) + '"';
}

// The arguments as one command line, for node-pty: it puts the program
// (quoted when it has a space) and a space in front of a string as it is.
/** @param {string[]} args */
const windowsArgs = (args) => args.map(quoteWindowsArg).join(' ');

// node-pty throws plain errors. The ones that main.js can explain get the
// code a failed spawn() would have (launch.js startError()).
/** @param {unknown} thrown @returns {NodeJS.ErrnoException} */
function startFailure(thrown) {
  /** @type {NodeJS.ErrnoException & { cause?: any }} */
  const err = thrown instanceof Error ? thrown : new Error(String(thrown));
  if (!err.code) {
    // The ready-made program for this system was not installed.
    if (err.cause?.code === 'MODULE_NOT_FOUND') err.code = 'MODULE_NOT_FOUND';
    // ConPTY looks for the program before it starts anything.
    else if (err.message.startsWith('File not found: ')) err.code = 'ENOENT';
    // Windows error 206: the command line is over 32,767 characters (a long
    // role text, which goes on it). Checked before the start too; kept in
    // case Windows counts otherwise.
    else if (/error code: 206\b/.test(err.message)) err.code = 'E2BIG';
  }
  return err;
}

// A node-pty terminal that looks like the helper's child process:
// - stdin: what is written goes to the program; ending it stops the program
//   (the helper sends SIGHUP then; Windows has no signals, so node-pty ends
//   the program and the console it runs in).
// - stdout: what the program prints. stderr stays empty.
// - stdio[3]: "ROWS COLS" lines resize the terminal.
// - 'spawn', then 'exit' with the exit code (null when the code is not
//   known, or a signal ended it). If it cannot start (the module is not
//   installed, the program is missing) there is no pid and one 'error',
//   like a spawn() that failed.
// - kill() ignores the signal: node-pty on Windows takes none.
// On Windows the arguments go to node-pty as one command line (see
// quoteWindowsArg()); one that is too long fails with E2BIG before node-pty
// starts anything (a ConPTY it made for a process that could not start would
// stay open). Elsewhere (the tests on Linux and macOS) they go as a list.
/**
 * @param {() => NodePtyModule} loadPty @param {TerminalOptions} o
 * @param {NodeJS.Platform} [platform] @returns {Child}
 */
function windowsTerminal(loadPty, { cols, rows, cwd, file, args, env }, platform = process.platform) {
  /** @type {NodePty | null} */
  let pty = null;
  let over = false;
  let killed = false;
  // Once is enough: a second kill() would start node-pty's whole stop again.
  const close = () => {
    if (killed || over || !pty) return;
    killed = true;
    try { pty.kill(); } catch { /* gone */ }
  };
  const size = (/** @type {number} */ n) => Math.min(n, MAX_CONPTY_SIZE);
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  // Keeps a character whose bytes come in two writes whole.
  const decoder = new StringDecoder('utf8');
  const stdin = new Writable({
    decodeStrings: false,
    write(chunk, _enc, done) {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      try { if (!over && !killed && text) pty?.write(text); } catch { /* gone */ }
      done();
    },
    final(done) { close(); done(); },
  });
  let lines = '';
  const control = new Writable({
    write(chunk, _enc, done) {
      lines += chunk.toString('utf8');
      for (let end = lines.indexOf('\n'); end !== -1; end = lines.indexOf('\n')) {
        const [r, c, extra] = lines.slice(0, end).trim().split(/\s+/);
        lines = lines.slice(end + 1);
        const [h, w] = [Number(r), Number(c)];
        if (!over && extra === undefined && Number.isInteger(h) && Number.isInteger(w) && h > 0 && w > 0) {
          try { pty?.resize(size(w), size(h)); } catch { /* gone, or a size it refuses */ }
        }
      }
      done();
    },
  });
  const child = /** @type {any} */ (Object.assign(new EventEmitter(), {
    pid: undefined, exitCode: null, signalCode: null,
    stdin, stdout, stderr, stdio: [stdin, stdout, stderr, control],
    kill() { close(); return true; },
  }));
  const end = () => { over = true; stdout.end(); stderr.end(); };
  try {
    /** @type {string[] | string} */
    let ptyArgs = args;
    if (isWindows(platform)) {
      // Windows ends a command line at a NUL: what follows (the --settings
      // hook too) would be dropped without a word. Refused as spawn() refuses
      // it elsewhere.
      const nul = [file, ...args].findIndex((a) => a.includes('\0'));
      if (nul !== -1) {
        throw Object.assign(new TypeError(`The argument '${nul ? `args[${nul - 1}]` : 'file'}' must be a string without null bytes`), { code: 'ERR_INVALID_ARG_VALUE' });
      }
      const line = windowsArgs(args);
      if (quoteWindowsArg(file).length + 1 + line.length > MAX_WINDOWS_COMMAND_LINE) {
        throw Object.assign(new Error('The command line is longer than Windows allows (32,767 characters)'), { code: 'E2BIG' });
      }
      // No arguments: an empty list, as node-pty puts the program alone in
      // front of an empty string without its quotes.
      ptyArgs = args.length ? line : [];
    }
    pty = loadPty().spawn(file, ptyArgs, { name: 'xterm-256color', cols: size(cols), rows: size(rows), cwd, env });
  } catch (err) {
    end();
    process.nextTick(() => child.emit('error', startFailure(err)));
    return child;
  }
  child.pid = pty.pid;
  pty.onData((data) => { if (!over) stdout.write(data); });
  process.nextTick(() => child.emit('spawn'));
  // node-pty sends this once its output is read to the end. On the next tick,
  // as 'spawn' is: so 'spawn' always comes first.
  pty.onExit(({ exitCode, signal }) => {
    if (over) return;
    end();
    const code = typeof exitCode === 'number' && !signal ? exitCode : null;
    child.exitCode = code;
    process.nextTick(() => child.emit('exit', code, null));
  });
  return child;
}

module.exports = { startTerminal, windowsTerminal, quoteWindowsArg, windowsArgs, HELPER, MAX_CONPTY_SIZE, MAX_WINDOWS_COMMAND_LINE };
