// Claude Office — Electron main process.
// Owns the 15 desks (saved to disk) and the real terminals running `claude`.
// ipcMain is typed as OfficeIpcMain (types.js): each handler's arguments and
// reply come from its channel name.
const { app, BrowserWindow, Menu, Notification, ipcMain, dialog, protocol, net, shell } = /** @type {Omit<typeof import('electron'), 'ipcMain'> & { ipcMain: import('./types.js').OfficeIpcMain }} */ (require('electron'));
const { spawn, execFileSync } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { pathToFileURL } = require('url');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { SessionWatch } = require('./agents');
const { listProjects } = require('./sessions');
const WF = require('./workflows');
const State = require('./state');
const { conversationOf } = State;
const Launch = require('./launch');
const Desks = require('./desks');
const Graphics = require('./graphics');
const Notify = require('./notify');
const Platform = require('./platform');
const Pty = require('./pty');
const { tildify, untildify } = require('./shared');

/** @typedef {import('./types.js').Desk} Desk */
/** @typedef {import('./types.js').ProfileKey} ProfileKey */

const HOME = os.homedir();
const ROOT = __dirname;

// The desk's rules: the role chips of the New session window and the
// Workflow tab (a label, and a text added to Claude's system prompt). Saved
// as desk.role / roleLabel / customPrompt. Not the team roles of a workflow,
// which are LIBRARY in workflows.js.
/** @type {Record<string, { label: string, prompt: string }>} */
const DESK_RULES = {
  assistant: { label: 'General Assistant', prompt: '' },
  planner: {
    label: 'Planner',
    prompt: 'In this session your role is PLANNER. Help the user turn goals into clear, ordered plans: ask about anything unclear, break work into steps with priorities and estimates, point out risks. Prefer plans and outlines over writing code unless the user asks for code.',
  },
  programmer: {
    label: 'Programmer',
    prompt: 'In this session your role is PROGRAMMER. Focus on writing, running, debugging and testing code in the current project. Keep changes focused and verify them.',
  },
  reviewer: {
    label: 'Code Reviewer',
    prompt: 'In this session your role is CODE REVIEWER. Read code carefully and report real bugs, edge cases, and design problems, most severe first. Do not rewrite code unless the user asks.',
  },
  mentor: {
    label: 'Mentor',
    prompt: 'In this session your role is MENTOR. Teach rather than just do: explain concepts step by step with small examples, check understanding, and let the user write the code when it helps them learn.',
  },
  researcher: {
    label: 'Researcher',
    prompt: 'In this session your role is RESEARCHER. Investigate questions thoroughly, compare options, cite sources and summarize findings clearly.',
  },
};
// Own keys only: "constructor" is on every object (BUGS.md 7).
/** @param {unknown} k @returns {k is string} */
const isDeskRule = (k) => typeof k === 'string' && Object.hasOwn(DESK_RULES, k);

// ------------------------------------------------------------- profiles ----
// Two Claude Code accounts live on this machine:
//   personal → `claude`   (config in ~/.claude, no CLAUDE_CONFIG_DIR)
//   work     → the same `claude` with CLAUDE_CONFIG_DIR=~/.claude-work
// Each profile has its own desks, employees, recent folders and session list.
/** @type {Record<ProfileKey, import('./types.js').ProfileInfo>} */
const PROFILES = {
  personal: { label: 'Personal', cmd: 'claude', dir: path.join(HOME, '.claude'), configDir: null },
  work: { label: 'Work', cmd: Platform.workCommand(process.platform), dir: path.join(HOME, '.claude-work'), configDir: path.join(HOME, '.claude-work') },
};
/** @param {unknown} k @returns {k is ProfileKey} */
const isProfile = (k) => typeof k === 'string' && Object.hasOwn(PROFILES, k);
/** @param {ProfileKey} key */
const projectsDir = (key) => path.join(PROFILES[key].dir, 'projects');

// ---------------------------------------------------------------- state ----
const STATE_FILE = () => path.join(app.getPath('userData'), 'state.json');
// The shape of the state and how state.json is read are in state.js.
let state = State.defaultState(HOME);

// The active profile's desks / recent folders.
const cur = () => state.profiles[state.active];

// When state.json could not be used as it is, a copy is kept before anything
// is saved over it, and the page is told once (stateNotice). If no copy could
// be made, nothing is saved at all (keepStateFile).
/** @type {string | null} */
let stateNotice = null;
let keepStateFile = false;

function loadState() {
  let text = '';
  let problem;
  try {
    text = fs.readFileSync(STATE_FILE(), 'utf8');
    problem = State.stateProblem(text);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return; // first run
    problem = 'broken'; // it is there, but cannot be read
  }
  if (problem) {
    const notice = { problem, file: STATE_FILE(), home: HOME };
    try {
      stateNotice = State.stateNotice({ ...notice, copy: State.keepCopy(STATE_FILE(), problem, Date.now()) });
    } catch (err) {
      keepStateFile = true;
      stateNotice = State.stateNotice({ ...notice, error: /** @type {NodeJS.ErrnoException} */ (err).code || String(err) });
    }
    console.error('[claude-office] ' + stateNotice);
  }
  state = State.stateFromJson(text, PROFILES, HOME);
}

// Find a desk by id in either profile (never by number: see state.js).
/** @param {unknown} id */
const findDesk = (id) => State.findDesk(state, id);

/** @returns {import('./types.js').ProfileSummary[]} */
function profileSummary() {
  return /** @type {[ProfileKey, import('./types.js').ProfileInfo][]} */ (Object.entries(PROFILES)).map(([key, p]) => {
    const desks = /** @type {Desk[]} */ (state.profiles[key].desks.filter(Boolean));
    return {
      key, label: p.label, cmd: p.cmd, dir: tildify(p.dir, HOME), active: key === state.active,
      places: state.profiles[key].places,
      desks: desks.map((d) => ({ id: d.id, running: running.has(d.id) })),
    };
  });
}

// A save that fails (disk full, folder not writable) is logged, not thrown:
// by then the caller has changed the state and perhaps started or stopped a
// session, and must still answer the page. The state stays in memory and the
// next save writes all of it. state.json is only replaced by a complete file
// (rename), so a failed write leaves the old one as it was.
function saveState() {
  if (keepStateFile) return; // see loadState()
  try {
    fs.mkdirSync(path.dirname(STATE_FILE()), { recursive: true });
    const tmp = STATE_FILE() + '.tmp';
    fs.writeFileSync(tmp, State.stateToJson(state));
    fs.renameSync(tmp, STATE_FILE());
  } catch (err) {
    console.error('[claude-office] could not save the state, will try again at the next change:',
      /** @type {Error} */ (err).message);
  }
}

/** @returns {(import('./types.js').PublicDesk | null)[]} */
function publicDesks() {
  return cur().desks.map((d, slot) =>
    d && { ...d, slot, running: running.has(d.id), roleLabel: d.roleLabel || (isDeskRule(d.role) && DESK_RULES[d.role].label) || d.role,
      workflowName: d.workflow?.name || '' });
}

// ------------------------------------------------------------- workflows ----
/** @param {Desk} desk */
const rulesOf = (desk) => (desk.role === 'custom' ? desk.customPrompt : isDeskRule(desk.role) && DESK_RULES[desk.role].prompt) || '';

// Remember a conversation's role, workflow and star. At most 300
// conversations: the oldest go first, those with a star last, never this one.
/** @param {ProfileKey} profile @param {Desk} desk */
function remember(profile, desk) {
  const memo = state.profiles[profile].memo;
  const conv = conversationOf(desk);
  memo[conv] = {
    role: desk.role, roleLabel: desk.roleLabel, customPrompt: desk.customPrompt || '',
    workflow: desk.workflow || null, t: Date.now(),
    ...(desk.starred === true && { starred: true }),
  };
  const others = Object.keys(memo).filter((id) => id !== conv);
  if (others.length > 299) {
    /** @param {string} id */
    const star = (id) => Number(memo[id].starred === true);
    others.sort((a, b) => star(a) - star(b) || memo[a].t - memo[b].t).slice(0, others.length - 299).forEach((id) => { delete memo[id]; });
  }
}
// The desk goes on in a new conversation: the star goes with it. Called before
// resumeId changes; remember() then gives the star to the new one.
/** @param {ProfileKey} profile @param {Desk} desk */
function takeStar(profile, desk) {
  const old = state.profiles[profile].memo[conversationOf(desk)];
  if (old) delete old.starred;
}
function sendDesks() { send('desks:changed', publicDesks(), profileSummary()); }

// --------------------------------------------------- finding `claude` -----
// The real `claude` binary. The work profile runs the same binary with
// CLAUDE_CONFIG_DIR set (claudeEnv() in launch.js).
/** @type {string | null} */
let claudeBin = null;
/** @returns {string | null} */
function findClaude() {
  if (process.env.OFFICE_CLAUDE_BIN) return process.env.OFFICE_CLAUDE_BIN; // testing hook
  /** @type {string[]} */
  let nvmVersions = [];
  try { nvmVersions = fs.readdirSync(path.join(HOME, '.nvm/versions/node')).sort().reverse(); } catch { /* no nvm */ }
  // Where it may be on this system (platform.js): PATH first.
  for (const c of Platform.claudeCandidates({ platform: process.platform, env: process.env, home: HOME, nvmVersions })) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* next */ }
  }
  // Last resort: ask the user's login shell (it knows about nvm, ~/.local/bin…).
  // Windows has none.
  const shellPath = Platform.loginShell(process.platform, process.env);
  if (!shellPath) return null;
  try {
    const out = execFileSync(shellPath, ['-ilc', 'command -v claude'], { encoding: 'utf8', timeout: 8000 });
    const line = out.trim().split('\n').pop();
    if (line && path.isAbsolute(line)) return line;
  } catch { /* not found */ }
  return null;
}

// Strips CLAUDE_* and ELECTRON_*, sets CLAUDE_CONFIG_DIR only for work (launch.js).
/** @param {ProfileKey} profile */
function claudeEnv(profile) {
  return Launch.claudeEnv({ env: process.env, claudeBin, home: HOME, configDir: PROFILES[profile].configDir });
}

// Has Claude already saved a conversation with this id? (then we resume it)
/** @param {ProfileKey} profile @param {string} id */
const transcriptExists = (profile, id) => Launch.transcriptExists(projectsDir(profile), id);

// ------------------------------------------------------------ terminals ----
// desk id -> { child, id }. Keyed by id, not desk number, so the sessions of
// the profile you switched away from keep running in the background.
// The page's ids are not checked: a wrong one finds nothing here.
// conv: the conversation its claude is on now. Usually the desk's own
// (conversationOf()), but after "Apply in new conversation" the claude stays
// on the old one until the page restarts it. convs: all the conversations its
// claude has run on (it may move on after /clear or "Apply in new conversation").
// prompted: Enter was pressed in it (notify.js turnNote()).
/** @typedef {{ child: import('child_process').ChildProcessWithoutNullStreams, id: string, stopped?: boolean, conv: string, convs: Set<string>, prompted?: boolean }} Running */
/** @type {Map<string, Running>} */
const running = new Map();
// Stopped, but its claude may still be leaving (up to ~5 s): a start of the
// same desk or conversation waits for it, so that two claude never write one
// transcript. Removed once it has exited.
/** @type {Set<{ deskId: string, convs: Set<string>, exited: Promise<unknown> }>} */
const stopping = new Set();
// Set when the app starts quitting: from then on nothing new starts.
let quitting = false;
// Page loads so far (did-start-loading): a start the page asked for before a
// load and made after it needs a redraw (see pty:resize).
let pageLoads = 0;
/** @type {import('electron').BrowserWindow | null} */
let win = null;

/**
 * @template {keyof import('./types.js').PageEvents} C
 * @param {C} channel
 * @param {import('./types.js').PageEvents[C]} args
 */
function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

// ------------------------------------------------- desktop notifications ----
// When a desk finishes, needs you, ends or fails (notify.js), unless you look
// at it. One note per desk at a time: a newer one replaces it. A click on it
// brings the window up and opens the desk (desk:show).
/** @type {string | null} */
let viewing = null; // the desk whose terminal the page shows (desk:viewing)
/** @type {Map<string, import('electron').Notification>} */
const notes = new Map(); // desk id -> the note shown for it
/** @type {Map<string, string>} */
const lastStatus = new Map(); // desk id -> its main agent's status in the last snapshot
/** @param {string} deskId @param {import('./types.js').Note | null} note */
function notifyDesk(deskId, note) {
  if (!note || quitting) return;
  try {
    if (!Notify.shouldShow({ focused: !!win && !win.isDestroyed() && win.isFocused(), viewing, deskId })) return;
    if (!Notification.isSupported()) return;
    notes.get(deskId)?.close();
    const n = new Notification({ title: note.title, body: note.body, icon: path.join(ROOT, 'assets', 'icon.png') });
    notes.set(deskId, n);
    const forget = () => { if (notes.get(deskId) === n) notes.delete(deskId); };
    n.on('close', forget);
    n.on('click', () => {
      forget();
      if (!win || win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      send('desk:show', deskId);
    });
    n.show();
  } catch (err) {
    console.error('[claude-office] notification:', /** @type {Error} */ (err).message);
  }
}
/** @param {string} deskId */
function deskName(deskId) {
  return findDesk(deskId)?.desk.name || 'Claude';
}
// The transcript watcher's snapshot: did Claude end its turn or ask you?
/** @param {string} deskId @param {import('./types.js').AgentSnapshot} snap */
function noteTurn(deskId, snap) {
  const before = lastStatus.get(deskId);
  lastStatus.set(deskId, snap.main.status);
  const r = running.get(deskId);
  if (r) notifyDesk(deskId, Notify.turnNote(deskName(deskId), before, snap.main, !!r.prompted));
}

// Claude Code's own notifications (a permission prompt), from its
// Notification hook (Notify.hookSettings()): it appends them to one file per
// desk in notifyDir, which is emptied when the desk's session starts.
const notifyDir = () => path.join(app.getPath('userData'), 'notify'); // read late: OFFICE_USER_DATA
/** @type {Map<string, { offset: number, rest: string }>} */
const hookFiles = new Map(); // desk id -> how far its file was read
/** @type {import('fs').FSWatcher | null} */
let hookWatch = null;
/** @param {string} deskId @returns {string | null} The file, or null when there can be none. */
function hookFile(deskId) {
  try {
    fs.mkdirSync(notifyDir(), { recursive: true, mode: 0o700 });
    if (!hookWatch) {
      hookWatch = fs.watch(notifyDir(), { persistent: false }, (_ev, name) => {
        if (typeof name === 'string' && name.endsWith('.jsonl')) readHooks(name.slice(0, -6));
      });
      hookWatch.on('error', (err) => { console.error('[claude-office] notify folder:', err.message); hookWatch = null; });
    }
    const file = path.join(notifyDir(), deskId + '.jsonl');
    fs.writeFileSync(file, '', { mode: 0o600 });
    hookFiles.set(deskId, { offset: 0, rest: '' });
    return file;
  } catch (err) {
    console.error('[claude-office] notify folder:', /** @type {Error} */ (err).message);
    return null;
  }
}
/** @param {string} deskId */
function readHooks(deskId) {
  const at = hookFiles.get(deskId);
  if (!at) return;
  let text;
  try {
    const fd = fs.openSync(path.join(notifyDir(), deskId + '.jsonl'), 'r');
    try {
      const size = fs.fstatSync(fd).size;
      if (size < at.offset) { at.offset = 0; at.rest = ''; } // emptied by a new start
      const buf = Buffer.alloc(Math.min(size - at.offset, 1 << 20));
      const n = fs.readSync(fd, buf, 0, buf.length, at.offset);
      at.offset += n;
      text = at.rest + buf.toString('utf8', 0, n);
    } finally { fs.closeSync(fd); }
  } catch { return; }
  const end = text.lastIndexOf('\n');
  at.rest = text.slice(end + 1);
  if (end !== -1 && running.has(deskId)) notifyDesk(deskId, Notify.hookNote(deskName(deskId), text.slice(0, end)));
}

// ------------------------------------------------- agent watchers (logs) ----
/** @type {Map<string, InstanceType<typeof SessionWatch>>} */
const watchers = new Map(); // desk id -> SessionWatch
/** @param {Desk} desk @param {ProfileKey} profile */
function watchDesk(desk, profile) {
  let w = watchers.get(desk.id);
  if (!w) {
    w = new SessionWatch(desk.id, desk.cwd, (id, snap) => { noteTurn(id, snap); send('agents:update', id, snap); }, {
      projectsDir: projectsDir(profile),
      // After /clear the conversation continues in a new file: remember it, so
      // the next start resumes the new conversation, not the one before /clear.
      // Its role and workflow go into the memo too (remember()), so that it
      // keeps them when it is reopened from the sidebar after the desk is freed.
      sessionId: conversationOf(desk),
      onSession: (deskId, newId) => {
        const found = findDesk(deskId);
        if (!found) return;
        const d = found.desk;
        // Its running claude went on in the new conversation too.
        const r = running.get(deskId);
        if (r && r.conv === conversationOf(d)) { r.conv = newId; r.convs.add(newId); }
        if (d.resumeId !== newId) {
          takeStar(found.key, d);
          d.resumeId = newId === d.id ? undefined : newId;
          remember(found.key, d);
          saveState();
        }
      },
    });
    watchers.set(desk.id, w);
  }
  return w;
}
/** @param {unknown} id */
function unwatch(id) {
  const w = /** @type {InstanceType<typeof SessionWatch> | undefined} */ (id && watchers.get(/** @type {string} */ (id)));
  if (w) { w.stop(); watchers.delete(/** @type {string} */ (id)); }
  lastStatus.delete(/** @type {string} */ (id));
  hookFiles.delete(/** @type {string} */ (id));
}

/**
 * @param {unknown} id @param {unknown} cols @param {unknown} rows From the page; a bad size gets the default 100 x 30.
 * @param {number} [load] pageLoads when the page asked for it (see pty:resize).
 * @returns {import('./types.js').Reply<'session:start'> | Promise<import('./types.js').Reply<'session:start'>>}
 */
function startSession(id, cols, rows, load = pageLoads) {
  const found = findDesk(id);
  if (!found) return { ok: false, error: 'This desk is empty.' };
  const { key: profile, desk } = found;
  if (running.has(desk.id)) return { ok: true, already: true };
  // Wait for the old claude of this desk or conversation, then look the desk
  // up again: it may have been freed, started or changed in the meantime.
  const conv = conversationOf(desk);
  const old = [...stopping].filter((s) => s.deskId === desk.id || s.convs.has(conv));
  if (old.length) return Promise.all(old.map((s) => s.exited)).then(() => startSession(id, cols, rows, load));
  if (quitting) return { ok: false, error: 'The app is closing.' };
  if (!claudeBin) claudeBin = findClaude();
  if (!claudeBin) {
    const error = 'Could not find the `claude` command.';
    notifyDesk(desk.id, Notify.startNote(desk.name, error));
    return { ok: false, error };
  }

  // New conversation or --resume, plus the workflow flags (launch.js).
  const { args } = Launch.claudeArgs(desk, { rules: rulesOf(desk), exists: (sid) => transcriptExists(profile, sid) });
  remember(profile, desk);
  // Claude Code's permission prompts come back through a hook (desktop notifications).
  const hooks = hookFile(desk.id);
  if (hooks) args.push('--settings', Notify.hookSettings());

  const cwd = fs.existsSync(desk.cwd) ? desk.cwd : HOME;
  /** @param {NodeJS.ErrnoException} err */
  // Each start that fails also makes a desktop notification (startNote()).
  const failure = (err) => {
    const error = Launch.startError(err, { cwd, folderExists: fs.existsSync(cwd) });
    notifyDesk(desk.id, Notify.startNote(desk.name, error));
    return { ok: /** @type {const} */ (false), error };
  };
  let child;
  try {
    // pty_helper.py on Linux and macOS, node-pty on Windows (pty.js): the
    // same kind of child either way.
    child = Pty.startTerminal({ spawn }, {
      cols: Launch.termSize(cols, 100), rows: Launch.termSize(rows, 30), cwd, file: claudeBin, args,
      env: hooks ? { ...claudeEnv(profile), OFFICE_NOTIFY_FILE: hooks } : claudeEnv(profile),
    });
  } catch (err) { // e.g. E2BIG: the arguments are too long
    return failure(/** @type {NodeJS.ErrnoException} */ (err));
  }
  // Too many open files: no pipes and no process. It never counts as running,
  // so stopSession(), pty:input and pty:resize never see it.
  const noPipes = Launch.missingPipes(child);
  if (noPipes) return noPipes.then(failure);
  /** @type {Running} */
  const entry = { child, id: desk.id, conv, convs: new Set([conv]) };
  running.set(desk.id, entry);
  // The page that asked for it has been replaced while the start waited: the
  // new page has no terminal for it yet when claude first draws its screen.
  if (load !== pageLoads) redrawNext.add(entry);
  const ended = () => {
    if (running.get(desk.id) === entry) running.delete(desk.id);
    if (!running.has(desk.id)) watchers.get(desk.id)?.setRunning(false);
  };

  const decoder = new StringDecoder('utf8');
  child.stdout.on('data', (buf) => send('pty:data', entry.id, decoder.write(buf)));
  child.stderr.on('data', (buf) => send('pty:data', entry.id, buf.toString('utf8').replace(/\n/g, '\r\n')));
  child.stdin.on('error', () => {});
  /** @type {import('stream').Writable} */ (child.stdio[3]).on('error', () => {}); // fd 3: a pipe (stdio above)
  // The reply waits until the helper has started: a start that failed is
  // answered with its reason (the page shows it), and sends no pty:exit.
  /** @type {Promise<import('./types.js').Reply<'session:start'>>} */
  const reply = new Promise((resolve) => Launch.followChild(child, {
    started: () => resolve({ ok: true }),
    failed: (err) => {
      ended(); sendDesks();
      resolve(failure(err));
    },
    exited: (code) => {
      ended(); send('pty:exit', desk.id, code, !!entry.stopped); sendDesks();
      notifyDesk(desk.id, Notify.exitNote(desk.name, code, !!entry.stopped));
    },
    other: (err) => console.error('[claude-office] terminal helper:', err.message),
  }));

  desk.lastOpenedAt = Date.now();
  const w = watchDesk(desk, profile);
  if (w.running) w.setRunning(false); // settle anything left from the last run
  w.setRunning(true);
  saveState();
  sendDesks();
  return reply;
}

// Resolves once the process has really exited (at most ~5 s).
/** @param {unknown} id @returns {Promise<unknown>} */
function stopSession(id) {
  const r = /** @type {Running | undefined} */ (id && running.get(/** @type {string} */ (id)));
  if (!r) return Promise.resolve();
  running.delete(/** @type {string} */ (id));
  r.stopped = true;
  const exited = new Promise((resolve) => {
    r.child.once('exit', resolve);
    r.child.once('error', () => { if (r.child.pid === undefined) resolve(undefined); }); // never started
    setTimeout(resolve, 5000).unref();
  });
  // Its conversation now: after a /clear the desk follows it (looked for now,
  // as the watcher looks only every 2 s). Callers stop the session before
  // they free or replace its desk.
  watchers.get(r.id)?.checkClear();
  const found = findDesk(id);
  if (found) r.convs.add(conversationOf(found.desk));
  const s = { deskId: r.id, convs: r.convs, exited };
  stopping.add(s);
  exited.then(() => stopping.delete(s));
  try { r.child.stdin.end(); } catch { /* gone */ }
  setTimeout(() => { try { r.child.kill('SIGKILL'); } catch { /* gone */ } }, 4000).unref();
  return exited;
}

// Put a new desk in the active profile (desks.js): an empty desk, else the
// oldest one that is not pinned or important. makeFields() builds the new desk
// first, so if it throws nothing is stopped; then the session it replaces is
// stopped, and the state is saved and sent to the page.
/**
 * @param {unknown} preferred From the page: not checked.
 * @param {string} cwd
 * @param {() => import('./types.js').DeskFields} makeFields
 * @param {ReadonlySet<string>} [keep] Desk ids not to replace when none is empty.
 */
function placeDesk(preferred, cwd, makeFields, keep) {
  const slot = Desks.pickDesk(state, preferred, keep);
  const fields = makeFields(); // stopSession() and unwatch() do not change the state it reads
  const evicted = cur().desks[slot];
  if (evicted) { stopSession(evicted.id); unwatch(evicted.id); }
  const placed = Desks.placeDesk(state, { slot, id: crypto.randomUUID(), fields, cwd, now: Date.now(), random: Math.random });
  saveState();
  sendDesks();
  return placed;
}

// ------------------------------------------------------------------ IPC ----
ipcMain.handle('office:init', () => ({
  desks: publicDesks(),
  profiles: profileSummary(),
  deskRules: Object.entries(DESK_RULES).map(([key, r]) => ({ key, label: r.label, prompt: r.prompt })),
  templates: state.templates,
  recentDirs: cur().recentDirs,
  home: HOME,
  claudeBin: claudeBin || (claudeBin = findClaude()),
  autoOpen: process.env.OFFICE_OPEN_SLOT ?? null, // testing hook
  stateNotice: takeStateNotice(),
  windowsPty: Platform.windowsPty(process.platform, os.release()),
}));
// The notice is shown once, not again when the page is reloaded.
function takeStateNotice() { const n = stateNotice; stateNotice = null; return n; }

ipcMain.handle('desk:preview', (_e, preferred) => {
  const slot = Desks.pickDesk(state, preferred);
  return { slot, replaces: cur().desks[slot] ? { .../** @type {Desk} */ (cur().desks[slot]) } : null };
});

// Pin a desk to the front, mark its session as important, or take a mark off.
// The star belongs to the conversation, so the memo keeps it too.
ipcMain.handle('desk:mark', (_e, deskId, marks) => {
  const found = findDesk(deskId);
  if (!found) return { ok: false, error: 'This desk is empty.' };
  const { starred } = found.desk;
  if (!Desks.markDesk(found.desk, marks, Date.now())) return { ok: false, error: 'Unknown request.' };
  if (found.desk.starred !== starred) remember(found.key, found.desk);
  saveState();
  sendDesks();
  return { ok: true };
});

ipcMain.handle('session:new', (_e, opts) => {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return { ok: false, error: 'Unknown request.' };
  const name = String(opts.name || '').trim() || 'Session';
  const role = isDeskRule(opts.role) || opts.role === 'custom' ? opts.role : 'assistant';
  let cwd = untildify(String(opts.cwd || HOME).trim(), HOME);
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return { ok: false, error: `Folder not found: ${cwd}` };
  }
  // Checked before placeDesk(), so a refusal stops and places nothing.
  const customPrompt = role === 'custom' ? String(opts.customPrompt || '').trim() : '';
  const tooLong = WF.rulesTooLong(customPrompt);
  if (tooLong) return { ok: false, error: tooLong };
  return { ok: true, ...placeDesk(opts.slot, cwd, () => ({
    name,
    role,
    roleLabel: role === 'custom' ? (String(opts.customLabel || '').trim() || 'Custom') : DESK_RULES[role].label,
    customPrompt,
    workflow: Desks.pickWorkflow(state, opts.workflow, cwd, opts.check),
  })) };
});

ipcMain.handle('session:start', (_e, id, cols, rows) => startSession(id, cols, rows));
ipcMain.handle('session:restart', async (_e, id, cols, rows) => {
  const load = pageLoads;
  // Wait for the old claude to exit: two of them must not write one transcript.
  await stopSession(id);
  return startSession(id, cols, rows, load);
});
ipcMain.handle('session:dismiss', (_e, id) => {
  const found = findDesk(id);
  if (!found) return { ok: false, error: 'This desk is already free.' };
  stopSession(id);
  unwatch(id);
  state.profiles[found.key].desks[found.slot] = null;
  saveState();
  sendDesks();
  return { ok: true, old: found.desk };
});

// The conversations on the active profile's desks: conversation id -> slot.
// A desk holds one conversation (conversationOf()); one it held before can be
// reopened on another desk. But while its claude still runs on an older one
// ("Apply in new conversation" before the restart), that one is on the desk
// too, so that no second claude is started on it. A /clear only just made
// is looked for first, so the conversation it began counts as the desk's.
function conversationsOnDesks() {
  const desks = cur().desks;
  for (const d of desks) if (d && running.has(d.id)) watchers.get(d.id)?.checkClear();
  /** @type {Map<string, number>} */
  const onDesk = new Map();
  desks.forEach((d, slot) => { if (d) onDesk.set(conversationOf(d), slot); });
  desks.forEach((d, slot) => {
    const r = d && running.get(d.id);
    if (r && !onDesk.has(r.conv)) onDesk.set(r.conv, slot);
  });
  return onDesk;
}

// ---- all Claude sessions on this machine, grouped by project folder
ipcMain.handle('projects:list', () => {
  const onDesk = conversationsOnDesks();
  const { desks, memo } = cur();
  return listProjects(projectsDir(state.active)).map((p) => ({
    ...p,
    sessions: p.sessions.map((x) => {
      const slot = onDesk.has(x.id) ? /** @type {number} */ (onDesk.get(x.id)) : null; // has(): it is there
      // onDesk holds only slots with a desk.
      const desk = slot !== null ? /** @type {Desk} */ (desks[slot]) : null;
      return { ...x, slot, color: desk ? desk.color : null, running: !!desk && running.has(desk.id), starred: (desk || memo[x.id])?.starred === true };
    }),
  }));
});

// Put an existing conversation on a desk (or find the desk it is already on).
ipcMain.handle('session:openExisting', (_e, opts) => {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return { ok: false, error: 'Unknown session.' };
  const id = String(opts.id || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: 'Unknown session.' };
  const already = conversationsOnDesks().get(id) ?? -1;
  if (already !== -1) return { ok: true, slot: already, id: /** @type {Desk} */ (cur().desks[already]).id };
  if (!transcriptExists(state.active, id)) return { ok: false, error: `This session is not in the ${PROFILES[state.active].label} profile.` };
  const cwd = String(opts.cwd || '');
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return { ok: false, error: `The project folder no longer exists: ${cwd}` };
  }
  // The desk this conversation came from (by /clear or "Apply in new
  // conversation") holds the new one now: a full office must not replace it,
  // or the claude working on the new one would be stopped. Known while its
  // claude runs (convs), or when it was the desk's first conversation.
  const cameFrom = new Set(cur().desks.filter((d) => d && (d.id === id || running.get(d.id)?.convs.has(id)))
    .map((d) => /** @type {Desk} */ (d).id));
  // A fresh desk id: the same conversation could exist in both profiles.
  // Its old role, workflow and star come back from the memo: without the role,
  // the conversation would lose its rules at the next compaction.
  return { ok: true, ...placeDesk(null, cwd, () => {
    const m = cur().memo[id];
    // A text: an entry without a role gives 'assistant'.
    const mRole = m && (isDeskRule(m.role) || m.role === 'custom') ? m.role : 'assistant';
    return {
      resumeId: id,
      name: String(opts.title || 'Session').slice(0, 40),
      role: mRole,
      roleLabel: m?.roleLabel || (isDeskRule(mRole) && DESK_RULES[mRole].label) || 'Custom',
      customPrompt: mRole === 'custom' ? String(m.customPrompt || '') : '',
      workflow: m?.workflow ? WF.normalize(m.workflow) : null,
      ...(m?.starred === true && { starred: true }),
    };
  }, cameFrom) };
});

// ---- the Workflow tab
ipcMain.handle('workflow:get', (_e, deskId) => {
  const found = findDesk(deskId);
  if (!found) return null;
  const { key, desk } = found;
  return {
    workflow: desk.workflow ? WF.normalize(desk.workflow) : null,
    role: desk.role, roleLabel: desk.roleLabel, rules: rulesOf(desk),
    started: transcriptExists(key, conversationOf(desk)),
    running: running.has(desk.id),
    cwd: desk.cwd,
    projectDefault: state.profiles[key].projectDefaults[desk.cwd] ? WF.normalize(state.profiles[key].projectDefaults[desk.cwd]) : null,
    templates: state.templates,
    profile: key,
  };
});

// Save a desk's workflow and rules. Restarting is the page's job (it owns the
// terminal). newConversation: the next start begins a new conversation on this
// desk, so new rules and "plan first" take effect.
ipcMain.handle('workflow:apply', (_e, deskId, opts = {}) => {
  const found = findDesk(deskId);
  if (!found) return { ok: false, error: 'This desk is empty.' };
  const { key, desk } = found;
  // null = Normal Claude: no workflow, only the rules.
  const workflow = opts.workflow ? WF.normalize(opts.workflow) : null;
  const rules = String(opts.rules ?? rulesOf(desk)).slice(0, WF.RULES_MAX).trim();
  const bad = workflow ? WF.problems(workflow, rules) : [];
  if (bad.length) return { ok: false, error: bad[0] };
  // Role: one of the ready-made texts, or custom text under its own label.
  const preset = Object.entries(DESK_RULES).find(([, r]) => r.prompt === rules);
  if (preset) {
    desk.role = preset[0]; desk.roleLabel = preset[1].label; desk.customPrompt = '';
  } else {
    desk.role = 'custom';
    desk.roleLabel = String(opts.roleLabel || '').trim().slice(0, 24) ||
      (desk.roleLabel && !Object.values(DESK_RULES).some((r) => r.label === desk.roleLabel) ? desk.roleLabel : 'Custom');
    desk.customPrompt = rules;
  }
  desk.workflow = workflow;
  if (opts.newConversation) {
    running.get(desk.id)?.convs.add(conversationOf(desk)); // its claude stays on it (conv) until the restart
    unwatch(desk.id);
    takeStar(key, desk);
    desk.resumeId = crypto.randomUUID();
  }
  const defaults = state.profiles[key].projectDefaults;
  // A folder with no default starts new desks as Normal Claude.
  if (opts.projectDefault === true && workflow) defaults[desk.cwd] = workflow;
  else if (opts.projectDefault === true || (opts.projectDefault === false && workflow)) delete defaults[desk.cwd];
  remember(key, desk);
  saveState();
  if (key === state.active) sendDesks();
  return { ok: true, workflow };
});

ipcMain.handle('workflow:saveTemplate', (_e, name, workflow) => {
  const n = String(name || '').trim().slice(0, 40);
  if (!n) return { ok: false, error: 'Give the template a name.' };
  const w = WF.normalize(workflow);
  const existing = state.templates.find((t) => t.name.toLowerCase() === n.toLowerCase());
  if (existing) { existing.workflow = w; existing.updatedAt = Date.now(); }
  else state.templates.push({ id: crypto.randomUUID().slice(0, 8), name: n, workflow: w, createdAt: Date.now() });
  saveState();
  return { ok: true, templates: state.templates };
});
ipcMain.handle('workflow:removeTemplate', (_e, id) => {
  state.templates = state.templates.filter((t) => t.id !== id);
  saveState();
  return { ok: true, templates: state.templates };
});
ipcMain.handle('workflow:projectDefault', (_e, cwd) => {
  const dir = untildify(String(cwd || ''), HOME);
  const w = cur().projectDefaults[dir];
  return { workflow: w ? WF.normalize(w) : null, templates: state.templates };
});

ipcMain.handle('agents:get', (_e, deskId) => {
  const found = findDesk(deskId);
  return found ? watchDesk(found.desk, found.key).snapshot() : null;
});

// ---- switch between the personal (~/.claude) and work (~/.claude-work) office.
// Sessions of the other profile are not stopped: they keep working and are
// still there when you switch back.
ipcMain.handle('profile:switch', (_e, key) => {
  if (!isProfile(key)) return { ok: false, error: 'Unknown profile.' };
  if (!fs.existsSync(PROFILES[key].dir)) {
    return { ok: false, error: `${tildify(PROFILES[key].dir, HOME)} does not exist yet. Run this once first: ${PROFILES[key].cmd}` };
  }
  state.active = key;
  saveState();
  return { ok: true, desks: publicDesks(), profiles: profileSummary(), recentDirs: cur().recentDirs };
});

// Where the desks of one office stand: slot -> place, or null to group them by
// project folder again. The page names the profile: after a switch the same
// numbers are the desks of the other office.
ipcMain.handle('profile:places', (_e, key, places) => {
  if (!isProfile(key)) return { ok: false, error: 'Unknown profile.' };
  if (places !== null && !State.arePlaces(places)) return { ok: false, error: 'The desks could not be moved.' };
  state.profiles[key].places = places;
  saveState();
  if (key === state.active) sendDesks();
  return { ok: true };
});

// Values from the page of the wrong type or size are ignored. The page
// always sends text and terminal sizes (launch.js termSize()).
ipcMain.on('pty:input', (_e, id, data) => {
  const r = running.get(/** @type {string} */ (id));
  if (r && typeof data === 'string') {
    if (Notify.typedEnter(data)) r.prompted = true;
    r.child.stdin.write(data);
  }
});
// The desk whose terminal the page shows, or null in the office view.
ipcMain.on('desk:viewing', (_e, id) => {
  viewing = typeof id === 'string' ? id : null;
  if (viewing) { notes.get(viewing)?.close(); notes.delete(viewing); }
});
// After a page load the terminals of running sessions are empty until claude
// prints again. The first resize of each from the new page makes claude draw
// its screen again: SIGWINCH comes only when the size really changes, so the
// terminal gets one column less and, after a gap long enough for claude to
// see both, the size the page asked for. Resizes within the gap only change
// the size the way back sets: written at once, two changes could reach claude
// as one signal, with the old size, and no redraw. Sessions in redrawNext were
// running when a page load began (createWindow()), or were asked for by an
// earlier page and started after it (startSession()); others are never in it.
const REDRAW_GAP_MS = 150;
/** @type {WeakSet<Running>} */
const redrawNext = new WeakSet();
/** @type {WeakMap<Running, { rows: number, cols: number }>} */
const redrawBack = new WeakMap(); // the size the way back sets
ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  const r = running.get(/** @type {string} */ (id));
  const c = Launch.termSize(cols, null), h = Launch.termSize(rows, null);
  if (!r || c === null || h === null) return;
  const control = /** @type {import('stream').Writable} */ (r.child.stdio[3]);
  const back = redrawBack.get(r);
  if (back) { back.rows = h; back.cols = c; return; }
  if (redrawNext.delete(r)) {
    const size = { rows: h, cols: c };
    redrawBack.set(r, size);
    control.write(`${h} ${c > 1 ? c - 1 : c + 1}\n`);
    setTimeout(() => { redrawBack.delete(r); control.write(`${size.rows} ${size.cols}\n`); }, REDRAW_GAP_MS);
  } else {
    control.write(`${h} ${c}\n`);
  }
});

ipcMain.handle('dialog:folder', async (_e, current) => {
  // The page asks only while its window is open.
  const res = await dialog.showOpenDialog(/** @type {import('electron').BrowserWindow} */ (win), {
    title: 'Working folder for this Claude',
    defaultPath: typeof current === 'string' && current ? current : HOME,
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled ? null : res.filePaths[0];
});
// No WebGL (e.g. graphics driver updated but not rebooted yet): restart once with
// software rendering so the office still works, just a little slower. A
// restart stops every session, so with sessions running ask first
// (graphics.js), one question at a time.
let glAsking = false;
ipcMain.on('gl:failed', async (_e, msg) => {
  const { SOFTWARE_GL } = Graphics;
  const action = Graphics.glFailedAction({ soft: process.argv.includes(SOFTWARE_GL[0]), running: running.size });
  if (action === 'ignore' || glAsking) return;
  if (action === 'ask') {
    if (!win || win.isDestroyed()) return;
    glAsking = true;
    console.error(`[claude-office] WebGL unavailable, asking before a restart (${running.size} sessions running):`, msg);
    const { response } = await dialog.showMessageBox(win, Graphics.glFailedQuestion(running.size))
      .catch(() => ({ response: -1 })); // no dialog: do nothing
    const answer = Graphics.glFailedAnswer(response);
    if (answer !== 'restart') {
      glAsking = false;
      if (answer === 'reload' && !win.isDestroyed()) win.webContents.reload();
      return;
    }
    // Stays asking: the app is about to restart.
    await Promise.all([...running.keys()].map(stopSession));
  }
  console.error('[claude-office] WebGL unavailable, relaunching with software rendering:', msg);
  app.relaunch({ args: [...process.argv.slice(1), ...SOFTWARE_GL] });
  app.exit(0);
});
// Closing the window or Ctrl+Q while sessions run asks first: quitting
// stops them. One question at a time; Escape or closing it keeps the app.
// A quit by a signal does not ask: before-quit stops every session first,
// so the window then closes without the question.
let quitAsking = false;
/** @param {number} running @param {number} working */
function quitQuestion(running, working) {
  const n = running === 1 ? '1 session is' : `${running} sessions are`;
  const busy = working === 0 ? '' : working === running ? (running === 1 ? ' It is working right now.' : ' All of them are working right now.')
    : ` ${working} of them ${working === 1 ? 'is' : 'are'} working right now.`;
  return {
    type: /** @type {const} */ ('warning'),
    title: 'Claude Office',
    message: 'Quit Claude Office?',
    detail: `${n} still running.${busy}\n\nQuitting stops ${running === 1 ? 'it' : 'them'}. ` +
      'The conversations stay saved: open a desk to resume it.',
    buttons: ['Cancel', 'Quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}
async function askToQuit() {
  if (quitAsking || !win || win.isDestroyed()) return;
  quitAsking = true;
  const working = [...running.keys()].filter((id) => lastStatus.get(id) === 'working').length;
  const { response } = await dialog.showMessageBox(win, quitQuestion(running.size, working))
    .catch(() => ({ response: 0 })); // no dialog: keep the app
  quitAsking = false;
  if (response !== 1) return;
  app.quit(); // before-quit stops the sessions: the window then closes
}
// Ctrl+Q and File > Quit: Electron's own Quit item would quit at once.
function requestQuit() {
  if (running.size) askToQuit(); else app.quit();
}
// Electron's default menu, with that Quit item replaced. The menu bar stays
// hidden; its shortcuts (reload, zoom, developer tools) keep working.
function setMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ label: 'Quit', accelerator: 'CommandOrControl+Q', click: requestQuit }] },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]));
}

ipcMain.on('open:external', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//.test(url)) shell.openExternal(url);
});

// ------------------------------------------------------------------ app ----
// Serve the app from app://office/ so ES modules load cleanly.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// ------------------------------------------------------- page failures ----
// The page's errors and first warnings go to the app's log (stderr, which
// bin/claude-office adds to a file). Only so many per page load, so an error
// that comes on every frame cannot fill the disk.
const PAGE_LOG_MAX = { error: 50, warning: 10 };
let pageLogged = { error: 0, warning: 0 }; // this page load: did-start-loading starts it again
/** @param {import('electron').WebContentsConsoleMessageEventParams} m */
function pageMessage(m) {
  if (m.level !== 'error' && m.level !== 'warning') return;
  const n = ++pageLogged[m.level];
  if (n > PAGE_LOG_MAX[m.level]) return;
  console.error(`[claude-office] page ${m.level}: ${m.message} (${m.sourceId}:${m.lineNumber})`);
  if (n === PAGE_LOG_MAX[m.level]) console.error(`[claude-office] no more page ${m.level}s are logged until the page loads again`);
}

// When the page's process dies (crash, out of memory, killed) the window
// stays blank while the sessions run on: log it and load the page again. Not
// more than 3 times a minute, so a page that dies at once is not reloaded
// for ever.
const PAGE_RELOADS = { max: 3, withinMs: 60_000 };
/** @type {number[]} */
let pageReloads = [];
/** @param {import('electron').RenderProcessGoneDetails} details */
function pageGone(details) {
  // While quitting the page's process may be ended with the app (logout, a
  // signal to the process group): not a failure, and nothing to reload for.
  if (quitting || details.reason === 'clean-exit') return;
  console.error(`[claude-office] the page's process is gone (${details.reason}, exit code ${details.exitCode})`);
  if (!win || win.isDestroyed()) return;
  const now = Date.now();
  pageReloads = pageReloads.filter((t) => now - t < PAGE_RELOADS.withinMs);
  if (pageReloads.length >= PAGE_RELOADS.max) {
    console.error(`[claude-office] not reloading the page again: it died after ${PAGE_RELOADS.max} reloads within a minute`);
    return;
  }
  pageReloads.push(now);
  win.webContents.reload();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'Claude Office',
    backgroundColor: '#161412',
    icon: path.join(ROOT, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  // macOS shows the app's icon in the Dock, not in the window.
  if (process.platform === 'darwin') { try { app.dock?.setIcon(path.join(ROOT, 'assets', 'icon.png')); } catch { /* keeps Electron's icon */ } }
  win.on('close', (e) => {
    if (running.size === 0) return;
    e.preventDefault();
    askToQuit();
  });
  // Back in the window: the open desk's note is read.
  win.on('focus', () => { if (viewing) { notes.get(viewing)?.close(); notes.delete(viewing); } });
  const soft = process.argv.includes('--use-angle=swiftshader');
  win.loadURL('app://office/renderer/index.html' + (soft ? '?soft=1' : ''));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('did-start-loading', () => {
    pageLoads++;
    viewing = null; // the new page shows the office
    pageLogged = { error: 0, warning: 0 };
    for (const r of running.values()) redrawNext.add(r); // see pty:resize
  });
  win.webContents.on('console-message', (details) => pageMessage(details));
  win.webContents.on('render-process-gone', (_e, details) => pageGone(details));

  // In the callbacks below, win is the window made above (it is never set
  // back to null), and each variable was checked before its callback was added.
  if (process.env.OFFICE_TEST_JS) { // testing hook: run a snippet in the page
    win.webContents.once('did-finish-load', () => setTimeout(() =>
      /** @type {import('electron').BrowserWindow} */ (win).webContents.executeJavaScript(/** @type {string} */ (process.env.OFFICE_TEST_JS)).catch(console.error), 1500));
  }
  if (process.env.OFFICE_SCREENSHOT) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      const img = await /** @type {import('electron').BrowserWindow} */ (win).webContents.capturePage();
      fs.writeFileSync(/** @type {string} */ (process.env.OFFICE_SCREENSHOT), img.toPNG());
      if (!process.env.OFFICE_SCREENSHOT_STAY) app.quit();
    }, Number(process.env.OFFICE_SCREENSHOT_DELAY || 3500)));
  }
}

// For testing: OFFICE_USER_DATA=/some/dir keeps a separate state file.
if (process.env.OFFICE_USER_DATA) app.setPath('userData', process.env.OFFICE_USER_DATA);

// Chromium has two limits on GPU crashes, and either keeps the 3D office
// blank until a restart, which would stop every session:
// - It refuses WebGL to a page whose GPU contexts were lost too often. This
//   call turns that off, so the page can have its context back
//   (renderer/gl-recovery.js does the rest).
// - At the 3rd GPU process crash with less than 5 minutes between crashes it
//   stops using the graphics card at all, so no page gets WebGL. A driver
//   that resets now and then does that. The switch below turns it off, except when the crashes come as a
//   fast loop (graphics.js gpuCrashCounter): then the limit comes back, so
//   Chromium falls back as before and bin/claude-office's retry and gl:failed
//   still work. Already drawing in software, there is nothing to keep.
app.disableDomainBlockingFor3DAPIs();
if (!process.argv.includes(Graphics.SOFTWARE_GL[0])) {
  app.commandLine.appendSwitch(Graphics.GPU_CRASH_LIMIT_SWITCH); // must be before ready
  const gpuCrashes = Graphics.gpuCrashCounter();
  app.on('child-process-gone', (_e, details) => {
    // While quitting, the GPU process may end with the app: not a crash.
    if (quitting || !gpuCrashes.gone(details, Date.now())) return;
    // Chromium reads the switch at each crash, so its limit applies from the next one.
    app.commandLine.removeSwitch(Graphics.GPU_CRASH_LIMIT_SWITCH);
    const { count, withinMs } = Graphics.GPU_CRASH_LOOP;
    console.error(`[claude-office] the GPU process crashed ${count} times within ${withinMs / 1000} s: Chromium's GPU crash limit applies again`);
  });
}

// Windows shows the notifications of an app only when it has this id; an app
// run from its folder (not installed) has none of its own.
if (process.platform === 'win32') app.setAppUserModelId(process.execPath);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(() => {
    protocol.handle('app', (req) => {
      const { pathname } = new URL(req.url);
      const file = path.normalize(path.join(ROOT, decodeURIComponent(pathname)));
      if (!file.startsWith(ROOT + path.sep)) return new Response('forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    loadState();
    claudeBin = findClaude();
    setMenu();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  // A /clear just before quitting: look for its file once more, so that
  // onSession saves the new conversation before the app is gone. The exits
  // of the stopped sessions may come too late for that.
  app.on('before-quit', () => {
    quitting = true;
    for (const id of [...running.keys()]) { watchers.get(id)?.checkClear(); stopSession(id); }
  });
}
