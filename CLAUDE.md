# Claude Office: guide for Claude

Electron app: a 3D office where each desk is a real interactive `claude`
session in a terminal. Plain JavaScript, no build step. Tests use Node's
built-in runner, no test framework. It runs from source on Linux, macOS and
Windows, but so far it was run only on Linux.
README.md explains the features and which file does what. Read it first.

## Git rules

- **Never commit on `main`.** Every change gets its own branch made from
  `main`: `feature/…`, `fix/…`, `docs/…`.
- One subject per branch and per commit. Keep unrelated changes apart.
- Commit message: a short imperative title ("Restore the 3D view after a GPU
  crash"), then a body that says why, and what was tested.
- Merge, push, or open a pull request only when the user asks.
- The user may be running the app from the main checkout. Work in a git worktree,
  so switching branches never changes their running app.

## Do not break the user's work

- The running app holds live Claude sessions, perhaps this one too. **Never
  stop or restart it.** Only stop test instances you started, by their PID.
- Never delete anything without asking first. Saved state is in
  `~/.config/Claude Office/state.json`; conversations are in
  `~/.claude/projects` and `~/.claude-work/projects`. Do not write to them in tests.
- A real `claude` session uses the user's quota. Ask before you start one.

## Testing

Run `npm test` before every commit; it must pass. It runs the type check
(`npm run typecheck`), then the tests. The tests cover the code that runs without
Electron, `pty_helper.py`, and `main.js`: `test/main*.test.js` run the real
`main.js` with a stand-in for Electron (`startMain()` in `test/main-harness.js`)
and `test/stand-in-claude.js` under the real `pty_helper.py`. Changes to `main.js`
get tests through `startMain()`. The tests do not start Electron and run only a
little of the page (`renderer/`), so check those in an isolated instance (below). New
behaviour needs a test that can fail: break the code once and see it fail.
Known bugs are in [BUGS.md](BUGS.md); a test marked "pins current behaviour"
may record one and changes together with its fix.

GitHub Actions (`.github/workflows/test.yml`) runs `npm test` on Linux, macOS
and Windows. A test file that needs `pty_helper.py` starts with
`if (unixOnly()) return;` (from `test/helpers.js`). A test that reads `/proc` gets
`{ skip: NEEDS_PROC }`, one that needs Linux's argument limit
`{ skip: NEEDS_LINUX_ARG_LIMIT }`.

Run an isolated instance with the fake Claude. The command below is for Linux;
the fake is a `.js` script, which ConPTY cannot start, so this does not work on
Windows (it needs `npm install` and
`npx install-electron` once per worktree). `HOME` must point to a temp folder that contains `.claude/projects`
and `.claude-work/projects`, because the fake writes session logs there:

    HOME=$TMP/home OFFICE_USER_DATA=$TMP/userdata \
    OFFICE_CLAUDE_BIN=$PWD/tools/fake-claude.js \
    OFFICE_TEST_JS="$(cat $TMP/test.js)" OFFICE_SCREENSHOT=$TMP/shot.png \
    ./node_modules/electron/dist/electron . --no-sandbox --enable-logging=stderr \
    --use-angle=swiftshader --enable-unsafe-swiftshader --disable-gpu-compositing

The last line turns on software rendering. Keep it: a test instance on the GPU can
disturb the user's running app. Agree with the user first if a check really needs
the GPU. A test run opens a window on the user's screen. Keep `test.js` in `$TMP`
and never commit it: in the repo folder the type check would read it too.

`OFFICE_TEST_JS` runs in the page, and its `console.log` goes to stderr. Look at
the screenshot too. Syntax check: `node --check main.js`; for `renderer/*.js`
use `node --input-type=module --check < file`.

## Rules the code depends on

- **Name a desk by its id, never by its number,** in any IPC that touches a
  session. After a Personal/Work switch the same number is another person's desk.
- Both profiles stay alive: sessions of the hidden profile keep running, and
  their terminals are kept in the page. Do not dispose them on a switch.
- `desk.id` is the app's own id. The conversation is `desk.resumeId || desk.id`;
  use `conversationOf()` from `state.js`, do not write it out.
- `claudeEnv()` removes every inherited `CLAUDE_*` variable and sets
  `CLAUDE_CONFIG_DIR` only for Work. Keep it that way, or accounts mix.
- The page has no Node access. New features go through `preload.js`.
- System differences go into `platform.js`, and each function there takes the
  platform as an argument, so tests check the Windows and macOS answers on any
  system. Other main-process modules take it as an argument too
  (`process.platform` only as the default). A check of its own only where
  Electron or signals need it; the header of `platform.js` lists them (two in
  `main.js`, one in `bin/start.js`): keep that list current. The page has no
  `process.platform`: it goes by the shape of a path (`C:\…`) and gets
  `windowsPty` in the `office:init` reply.
- Start a session's terminal with `startTerminal()` in `pty.js`, never with
  `spawn('python3', …)`: Windows uses node-pty there.
- `types.js` is the one place for shared shapes. A new IPC channel goes into
  `InvokeChannels`, `SendChannels` or `PageEvents` there, a new element id into
  `PageElements`. The type check does not read `index.html`: when you rename an id
  there, change it in `PageElements` too.
- A new harmless record type in Claude's transcripts goes into `QUIET_TYPES` in
  `agents.js`, or the agents panel says "Format not recognised". Add it to the
  `QUIET` list in `test/agents.test.js` and as a line in
  `test/fixtures/drift/known-types.jsonl` too.
- Escape all text put into `innerHTML` with `esc()` (from `shared.js`; in the page
  `window.OfficeShared`). Do not copy it.
- The office draws on demand: call `markDirty()` after a visual change.
- It must also work without a GPU (`SOFT` mode): no blur, cheap materials.
- Keep it dark, calm and light on CPU when idle.

## Keep docs current

Update README.md in the same branch when a feature, shortcut, file or
environment variable changes.
