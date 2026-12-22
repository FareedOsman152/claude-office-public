// How a desk's `claude` is started: a new or a resumed conversation, its
// flags, and its environment. No Electron here, so it can be tested.
const fs = require('fs');
const path = require('path');
const WF = require('./workflows');
const Platform = require('./platform');
const { conversationOf } = require('./state');

// Has Claude already saved a conversation with this id? (then we resume it)
// projectsDir: ~/.claude/projects or ~/.claude-work/projects. Only reads.
/** @param {string} projectsDir @param {string} id */
function transcriptExists(projectsDir, id) {
  try {
    return fs.readdirSync(projectsDir).some((p) => fs.existsSync(path.join(projectsDir, p, id + '.jsonl')));
  } catch { return false; }
}

// The `claude` arguments for a desk, on its conversation (conversationOf()
// in state.js); exists(id) says whether Claude already saved it. `rules` is the
// desk's role text.
/**
 * @param {import('./types.js').Desk} desk
 * @param {{ exists: (id: string) => boolean, rules: string }} opts
 */
function claudeArgs(desk, { exists, rules }) {
  /** @type {string[]} */
  const args = [];
  const sessionId = conversationOf(desk);
  const fresh = !exists(sessionId);
  if (fresh) args.push('--session-id', sessionId, '--name', desk.name);
  else args.push('--resume', sessionId);
  // Model, effort, roles and the rules go on every launch: --resume restores
  // none of them (from research into Claude Code's launch flags). A desk with no
  // workflow keeps the old behaviour: only its role text.
  const workflow = desk.workflow ? WF.normalize(desk.workflow) : null;
  args.push(...WF.launchArgs(workflow, { rules, fresh }));
  return { args, fresh, sessionId };
}

// The environment for `claude`: env is the app's own environment, configDir
// the profile's CLAUDE_CONFIG_DIR (null for personal). `platform` is for tests.
/**
 * @param {{ env: NodeJS.ProcessEnv, claudeBin: string | null, home: string, configDir: string | null, platform?: NodeJS.Platform }} opts
 * claudeBin: main.js starts claude only once it has found it.
 */
function claudeEnv({ env: base, claudeBin, home, configDir, platform = process.platform }) {
  const env = { ...base };
  const win = Platform.isWindows(platform);
  const p = Platform.pathFor(platform);
  // No inherited CLAUDE_CONFIG_DIR (the profile decides it), and no Electron /
  // parent-Claude internals either. Windows does not care about the case of
  // a variable's name, so there every spelling goes.
  for (const key of Object.keys(env)) {
    const k = win ? key.toUpperCase() : key;
    if (k.startsWith('ELECTRON_') || k === 'CLAUDECODE' || k.startsWith('CLAUDE_') ||
        k === 'CHROME_DESKTOP' || k === 'GDK_BACKEND' || k === 'NO_AT_BRIDGE') delete env[key];
  }
  // TERM is a Unix thing: a Windows terminal sets none, so none is set there.
  if (!win) env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  const pathKey = Platform.pathKey(env, platform);
  env[pathKey] = [p.dirname(/** @type {string} */ (claudeBin)), p.join(home, '.local', 'bin'), env[pathKey]].filter(Boolean).join(p.delimiter);
  if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
  return env;
}

// Follows the terminal helper started with spawn(). Node reports a start that
// failed (python3 missing, a folder that may not be entered) as 'error' with
// no pid, maybe followed by 'exit': then only failed(err) is called. A process
// that started calls started(), then exited(code) once; its own errors (e.g.
// a kill that failed) go to other(err).
/**
 * @param {import('events').EventEmitter & { pid?: number }} child
 * @param {{ started: () => void, failed: (err: NodeJS.ErrnoException) => void,
 *   exited: (code: number | null) => void, other: (err: Error) => void }} on
 */
function followChild(child, { started, failed, exited, other }) {
  let ended = false;
  child.once('spawn', started);
  child.on('error', (/** @type {NodeJS.ErrnoException} */ err) => {
    if (child.pid !== undefined) { other(err); return; }
    if (ended) return;
    ended = true;
    failed(err);
  });
  child.on('exit', (/** @type {number | null} */ code) => {
    if (ended) return;
    ended = true;
    exited(code);
  });
}

// With too many open files (EMFILE, ENFILE) Node returns from spawn() before
// it makes the pipes, and emits 'error' on the next tick: such a child has no
// stdin, stdout, stderr or fd 3, and no process. Returns a promise of that
// error (its listener is set at once, so nothing is uncaught), or null when
// the pipes are there.
/**
 * @param {import('events').EventEmitter & { stdin?: unknown, stdout?: unknown, stderr?: unknown, stdio?: unknown[] }} child
 * @returns {Promise<NodeJS.ErrnoException> | null}
 */
function missingPipes(child) {
  if (child.stdin && child.stdout && child.stderr && child.stdio?.[3]) return null;
  return new Promise((resolve) => child.once('error', resolve));
}

// Why the terminal helper could not be started, in plain words.
// folderExists: whether cwd (the folder it was started in) exists. On
// Windows there is no helper: node-pty starts claude itself (pty.js), so a
// missing program there is claude. `platform` is for tests.
/** @param {NodeJS.ErrnoException} err @param {{ cwd: string, folderExists: boolean, platform?: NodeJS.Platform }} opts */
function startError(err, { cwd, folderExists, platform = process.platform }) {
  const safe = 'Nothing was lost.';
  switch (err.code) {
    case 'ENOENT':
      if (!folderExists) return `Could not start the session: the folder ${cwd} was not found. ${safe} Press Enter to try again.`;
      return Platform.isWindows(platform)
        ? `Could not start the session: the claude program was not found. ${safe} Check that Claude Code is installed, then press Enter to try again.`
        : `Could not start the session: python3 was not found. ${safe} Install Python 3, then press Enter to try again.`;
    case 'EACCES':
      return `Could not start the session: no permission to open the folder ${cwd}. ${safe} Check its permissions, then press Enter to try again.`;
    case 'MODULE_NOT_FOUND': // Windows: node-pty or its program for this system (pty.js)
      return `Could not start the session: the terminal module is not installed. ${safe} Run "npm install" in the app's folder, then press Enter to try again.`;
    case 'ERR_INVALID_ARG_VALUE': // spawn() and pty.js: a NUL in an argument
      if (/null bytes/.test(err.message)) {
        return `Could not start the session: its name, folder or role text has a NUL character, which no program can be given. ${safe} Remove it, then press Enter to try again.`;
      }
      return `Could not start the session (${err.message}). ${safe} Press Enter to try again.`;
    case 'E2BIG':
      return `Could not start the session: its role text is too long. ${safe} Shorten it in the Workflow tab, then press Enter to try again.`;
    default:
      return `Could not start the session (${err.code || err.message}). ${safe} Press Enter to try again.`;
  }
}

// A terminal width or height (columns or rows) from the page: a whole number
// from 1 to 65535 (a fraction is cut), else `fallback`. pty_helper.py stops
// with an error on a size outside 0 to 65535, and 0 is no size at all.
/** @template F @param {unknown} n @param {F} fallback @returns {number | F} */
function termSize(n, fallback) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  const t = Math.trunc(n);
  return t >= 1 && t <= 65535 ? t : fallback;
}

module.exports = { transcriptExists, claudeArgs, claudeEnv, followChild, missingPipes, startError, termSize };
