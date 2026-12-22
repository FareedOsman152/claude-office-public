// Runs the real main.js in the test process, with a stand-in for Electron
// and test/stand-in-claude.js for `claude`. For test/main.test.js and the
// tests of later fixes to main.js.
//
//   const office = await startMain(t);
//   const desk = await office.invoke('session:new', { name: 'Ada', cwd: office.dirs.work });
//   await office.invoke('session:start', desk.id, 80, 24);
//   const start = await office.started(desk.id);   // the stand-in's start event
//   office.send('pty:input', desk.id, 'hi\r');
//   await office.until(() => office.output(desk.id).includes('LINE "hi"'), 'the reply');
//
// Each startMain() loads main.js afresh, in a new temp folder: HOME (with
// .claude/projects and .claude-work/projects), OFFICE_USER_DATA and a
// project folder `work`. Nothing touches the real home folder. Pass
// { dirs: office.dirs } to start it again on the same files (an app restart).
// When the test ends, every claude and helper it started is stopped (quit
// first, then SIGKILL by pid for what is left: only processes of this test),
// the temp folder is removed, and the environment is put back.
//
// Waiting: until(fn) checks fn every 10 ms and fails with a clear message
// after a timeout (5 s by default); it never just sleeps. The page side is
// IPC only: invoke() and send() as the page's preload.js would, and `sent`
// for what main.js sent to the page. Arguments and replies are copied with
// structuredClone, as Electron's IPC does, so a test cannot change main's
// state through a reply.
//
// More of the stand-ins:
// - A slow claude: { env: { STANDIN_EXIT_MS: '1500' } } makes each stand-in
//   wait that long after SIGHUP (pty_helper.py sends SIGTERM after 1 s and
//   SIGKILL after 2 s). claude gets the environment at each start, so a test
//   may also change process.env between starts; it is put back afterwards.
// - office.win.webContents is an EventEmitter (emit page events on it) and
//   counts reload() calls in .reloads. office.app emits app events
//   ('before-quit', 'child-process-gone'); office.calls counts quit, exit,
//   relaunch and setAppUserModelId (Windows only). office.app.commandLine holds Chromium's switches (.switches)
//   and each change to them (.changes, with whether the app was ready).
// - office.dialog.messageBoxResponse / openDialogResult answer the dialogs.
//   office.dialog.messageBoxes holds the options of each message box shown.
// - office.menu.template: the application menu main.js set.
// - office.helpers: each terminal helper main.js spawned, { child, exited }.
// - office.notes: each desktop notification main.js made, { title, body,
//   shown, closed }; note.click() clicks it. office.win.focused (false by
//   default) is what win.isFocused() answers; emit 'focus' on office.win
//   when a test gives it the focus.
// - Start events in office.log() have the `--settings <json>` pair of the
//   notification hook taken out of .args and put in .settings (the JSON text),
//   so tests of the other flags need not repeat it.
// - A test that makes a folder unwritable must make it writable again
//   before it ends, or the temp folder cannot be removed.
const Module = require('module');
const childProcess = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { makeTmp, removeTmp, alive } = require('./helpers');

const MAIN = path.join(__dirname, '..', 'main.js');
const STAND_IN = path.join(__dirname, 'stand-in-claude.js');
// Variables startMain() sets or clears; their old values come back after the test.
const ENV_KEYS = ['HOME', 'OFFICE_USER_DATA', 'OFFICE_CLAUDE_BIN', 'STANDIN_LOG', 'STANDIN_EXIT_MS',
  'OFFICE_TEST_JS', 'OFFICE_SCREENSHOT', 'OFFICE_OPEN_SLOT', 'OFFICE_SOFTWARE_GL'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Checks fn() every 10 ms until it gives something truthy, and returns that.
// After timeoutMs it fails with `what` and, if given, detail() in the message.
async function until(fn, what, { timeoutMs = 5000, detail = null } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) {
      throw new Error(`timed out after ${timeoutMs} ms waiting for: ${what}` + (detail ? '\n' + detail() : ''));
    }
    await sleep(10);
  }
}

// The conversation a stand-in was started on (--session-id or --resume).
function conversationOf(startEvent) {
  const i = startEvent.args.findIndex((a) => a === '--session-id' || a === '--resume');
  return i === -1 ? null : startEvent.args[i + 1];
}

// A stand-in for the parts of Electron main.js uses. Records what main.js
// does with it: windows made, URLs loaded, handlers, quit/exit/relaunch.
function fakeElectron(userData) {
  const calls = { quit: 0, exit: [], relaunch: [], openExternal: [], appUserModelId: [] };
  const handlers = new Map(); // ipcMain.handle
  const listeners = new Map(); // ipcMain.on
  const sent = []; // [channel, ...args] from webContents.send, copied
  const windows = [];
  const notes = []; // each Notification made
  let ready;
  const paths = { userData };
  let isReady = false;
  // Chromium's command line: the switches set now, and each change in order
  // with whether the app was ready by then ({ op, name, ready }).
  const commandLine = {
    switches: new Set(),
    changes: [],
    appendSwitch(name) { commandLine.switches.add(name); commandLine.changes.push({ op: 'append', name, ready: isReady }); },
    removeSwitch(name) { commandLine.switches.delete(name); commandLine.changes.push({ op: 'remove', name, ready: isReady }); },
    hasSwitch: (name) => commandLine.switches.has(name),
  };
  const app = Object.assign(new EventEmitter(), {
    commandLine,
    getPath: (name) => paths[name],
    setPath: (name, p) => { paths[name] = p; },
    disableDomainBlockingFor3DAPIs() {},
    requestSingleInstanceLock: () => true,
    isReady: () => isReady,
    // Ready before main.js's then() runs: this then() is added first.
    whenReady: () => (ready = Promise.resolve().then(() => { isReady = true; })),
    quit() { calls.quit++; },
    exit(code) { calls.exit.push(code); },
    relaunch(opts) { calls.relaunch.push(opts); },
    setAppUserModelId(id) { calls.appUserModelId.push(id); }, // main.js calls it on Windows only
  });
  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.url = null;
      this.destroyed = false;
      this.webContents = Object.assign(new EventEmitter(), {
        reloads: 0,
        send: (channel, ...args) => { sent.push(structuredClone([channel, ...args])); },
        setWindowOpenHandler: (fn) => { this.webContents.openHandler = fn; },
        reload: () => { this.webContents.reloads++; },
        executeJavaScript: () => Promise.resolve(),
        capturePage: () => Promise.resolve({ toPNG: () => Buffer.alloc(0) }),
      });
      windows.push(this);
    }
    setMenuBarVisibility() {}
    loadURL(url) { this.url = url; return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    isFocused() { return !!this.focused; }
    restore() {}
    show() {}
    focus() {}
  }
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor({ title, body }) {
      super();
      Object.assign(this, { title, body, shown: false, closed: false });
      notes.push(this);
    }
    show() { this.shown = true; }
    close() { if (!this.closed) { this.closed = true; this.emit('close'); } }
    click() { this.emit('click'); }
  }
  const dialog = {
    // A test sets these to answer the dialogs main.js opens.
    openDialogResult: { canceled: true, filePaths: [] },
    messageBoxResponse: -1,
    messageBoxes: [], // the options of each message box shown
    showOpenDialog() { return Promise.resolve(dialog.openDialogResult); },
    // messageBoxResponse may be a promise: the box stays open until it settles.
    showMessageBox(_win, opts) { dialog.messageBoxes.push(opts); return Promise.resolve(dialog.messageBoxResponse).then((response) => ({ response })); },
  };
  const protocol = {
    schemes: [],
    handlers: new Map(),
    registerSchemesAsPrivileged(s) { protocol.schemes.push(...s); },
    handle(scheme, fn) { protocol.handlers.set(scheme, fn); },
  };
  // The application menu main.js sets: its template (office.menu.template).
  const menu = { template: null };
  const Menu = {
    buildFromTemplate: (template) => ({ template }),
    setApplicationMenu: (m) => { menu.template = m.template; },
  };
  const electron = {
    app, BrowserWindow, Menu, Notification, dialog, protocol,
    ipcMain: {
      handle: (channel, fn) => { handlers.set(channel, fn); },
      on: (channel, fn) => { listeners.set(channel, fn); },
    },
    net: { fetch: (url) => Promise.resolve({ url }) },
    shell: { openExternal: (url) => { calls.openExternal.push(url); return Promise.resolve(); } },
  };
  return { electron, app, menu, handlers, listeners, sent, windows, notes, dialog, protocol, calls, whenReady: () => ready };
}

// One cleanup per test, for every main.js it started (they may share a folder).
const perTest = new WeakMap();
function cleanupFor(t) {
  let c = perTest.get(t);
  if (c) return c;
  c = { offices: [], dirs: [], env: Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])), argv: process.argv };
  perTest.set(t, c);
  t.after(async () => {
    for (const office of c.offices) await office.stopAll();
    for (const [k, v] of Object.entries(c.env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    process.argv = c.argv;
    for (const d of c.dirs) removeTmp(d);
  });
  return c;
}

/**
 * Loads main.js with the stand-ins and waits until its app.whenReady() work
 * (state loaded, window made) is done.
 * @param {import('node:test').TestContext} t
 * @param {{ dirs?: object, argv?: string[], env?: Record<string, string | undefined> }} [opts]
 *   dirs: the folders of an earlier startMain() (same state.json, same HOME).
 *   argv: extra command line arguments for this run (e.g. the software GL flags).
 *   env: more variables for this run (undefined removes one); put back after the test.
 */
async function startMain(t, { dirs = null, argv = [], env = {} } = {}) {
  const cleanup = cleanupFor(t);
  if (!dirs) {
    const root = makeTmp();
    cleanup.dirs.push(root);
    dirs = {
      root,
      home: path.join(root, 'home'),
      userData: path.join(root, 'userdata'),
      work: path.join(root, 'work'),
      log: path.join(root, 'stand-in.jsonl'),
    };
    for (const d of [path.join(dirs.home, '.claude', 'projects'), path.join(dirs.home, '.claude-work', 'projects'), dirs.userData, dirs.work]) {
      fs.mkdirSync(d, { recursive: true });
    }
    fs.writeFileSync(dirs.log, '');
  }
  for (const k of ['OFFICE_TEST_JS', 'OFFICE_SCREENSHOT', 'OFFICE_OPEN_SLOT', 'OFFICE_SOFTWARE_GL', 'STANDIN_EXIT_MS']) delete process.env[k];
  Object.assign(process.env, { HOME: dirs.home, OFFICE_USER_DATA: dirs.userData, OFFICE_CLAUDE_BIN: STAND_IN, STANDIN_LOG: dirs.log });
  for (const [k, v] of Object.entries(env)) {
    if (!Object.hasOwn(cleanup.env, k)) cleanup.env[k] = process.env[k]; // put back after the test
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  process.argv = [...cleanup.argv, ...argv];

  const fake = fakeElectron(dirs.userData);
  // The terminal helpers main.js starts (python3 pty_helper.py ...).
  const helpers = [];
  const load = Module._load;
  const spawn = childProcess.spawn;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? fake.electron : load.call(this, request, ...rest);
  };
  childProcess.spawn = function (...args) {
    const child = spawn.apply(this, args);
    const exited = new Promise((resolve) => {
      child.once('exit', resolve);
      child.once('error', () => { if (child.pid === undefined) resolve(null); });
    });
    helpers.push({ child, exited });
    return child;
  };
  try {
    delete require.cache[require.resolve(MAIN)];
    require(MAIN); // main.js takes electron and spawn now, at load
  } finally {
    Module._load = load;
    childProcess.spawn = spawn;
  }
  await fake.whenReady(); // main.js's then() was added first, so it has run
  await null;

  const log = () => fs.readFileSync(dirs.log, 'utf8').split('\n').filter(Boolean).map((l) => {
    const e = JSON.parse(l);
    const i = e.e === 'start' ? e.args.indexOf('--settings') : -1;
    if (i !== -1) { e.settings = e.args[i + 1]; e.args.splice(i, 2); }
    return e;
  });
  const statePath = path.join(dirs.userData, 'state.json');
  const detail = () => 'stand-in log:\n' + fs.readFileSync(dirs.log, 'utf8') +
    'sent to the page:\n' + fake.sent.map((s) => JSON.stringify(s).slice(0, 300)).join('\n');
  const helperRunning = () => helpers.filter((h) => h.child.pid !== undefined && h.child.exitCode === null && h.child.signalCode === null);
  const standInsAlive = () => [...new Set(log().filter((e) => e.e === 'start').map((e) => e.pid))].filter(alive);

  const office = {
    dirs,
    app: fake.app,
    electron: fake.electron,
    dialog: fake.dialog,
    protocol: fake.protocol,
    calls: fake.calls,
    // The window main.js made (createWindow()), with .url and .webContents.
    get win() { return fake.windows[fake.windows.length - 1]; },
    windows: fake.windows,
    helpers,
    notes: fake.notes,
    menu: fake.menu,
    sent: fake.sent,

    // As the page's ipcRenderer.invoke(): fails on a channel main.js does not handle.
    async invoke(channel, ...args) {
      const fn = fake.handlers.get(channel);
      if (!fn) throw new Error(`main.js has no handler for ${channel}`);
      const reply = await fn({ sender: office.win.webContents }, ...structuredClone(args));
      return reply === undefined ? undefined : structuredClone(reply);
    },
    // As the page's ipcRenderer.send().
    send(channel, ...args) {
      const fn = fake.listeners.get(channel);
      if (!fn) throw new Error(`main.js does not listen to ${channel}`);
      return fn({ sender: office.win.webContents }, ...structuredClone(args));
    },
    // What main.js sent to the page on `channel`: the arguments of each send.
    sentOn: (channel) => fake.sent.filter((s) => s[0] === channel).map((s) => s.slice(1)),
    // All terminal output main.js sent for this desk, as one text.
    output: (deskId) => fake.sent.filter((s) => s[0] === 'pty:data' && s[1] === deskId).map((s) => s[2]).join(''),

    // The stand-in's events (see test/stand-in-claude.js), oldest first.
    log,
    conversationOf,
    alive,
    state: () => JSON.parse(fs.readFileSync(statePath, 'utf8')),
    statePath,
    until: (fn, what, opts = {}) => until(fn, what, { detail, ...opts }),
    // The start events of stand-ins on this conversation.
    startsOn: (conv) => log().filter((e) => e.e === 'start' && conversationOf(e) === conv),
    // Waits for the n-th (1 = first) start of a stand-in on this conversation.
    started: (conv, n = 1) => office.until(() => office.startsOn(conv)[n - 1], `stand-in start #${n} on ${conv}`),
    // Waits until this stand-in process is gone (reaped or a zombie).
    gone: (pid) => office.until(() => !alive(pid), `stand-in ${pid} to exit`),
    // The stand-ins still running: their pids.
    standInsAlive,
    helperRunning,

    // A transcript for conversation `id` of project folder `cwd`, as claude
    // writes it: ~/.claude[-work]/projects/<cwd with - for each odd sign>/<id>.jsonl.
    writeTranscript(profile, cwd, id, records) {
      const dir = path.join(dirs.home, profile === 'work' ? '.claude-work' : '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, id + '.jsonl');
      fs.writeFileSync(file, records.map((r) => JSON.stringify({ cwd, sessionId: id, timestamp: new Date().toISOString(), ...r }) + '\n').join(''));
      return file;
    },

    // As quitting the app: before-quit, then wait until every helper and
    // stand-in of this main.js has exited.
    async quit({ timeoutMs = 8000 } = {}) {
      fake.app.emit('before-quit');
      await office.until(() => helperRunning().length === 0 && standInsAlive().length === 0,
        'all sessions to stop after quit', { timeoutMs });
    },
    // Cleanup: quit, then SIGKILL whatever of ours is left (by pid).
    async stopAll() {
      if (helperRunning().length || standInsAlive().length) {
        try { await office.quit(); } catch { /* killed below */ }
      }
      for (const pid of standInsAlive()) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      for (const h of helperRunning()) { try { h.child.kill('SIGKILL'); } catch { /* gone */ } }
      await Promise.all(helpers.map((h) => h.exited));
    },
  };
  cleanup.offices.push(office);
  return office;
}

module.exports = { startMain, until, alive, conversationOf, STAND_IN };
