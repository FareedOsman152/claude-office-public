# Claude Office: how it is built

A walk through how Claude Office works inside: the technologies, how the code
is laid out, how data moves, and an honest look at the code quality. For the
features and the install steps, read [README.md](README.md). For the rules you
must follow when you change the code, read [CLAUDE.md](CLAUDE.md).

It describes the code after the fixes of the review of 2026-12-17, and the
numbers are from then, except where a later change updated them. The first
version of this text described the code before the cleanup that added the tests,
the type check and the smaller files. Known bugs, open and fixed, are in
[BUGS.md](BUGS.md).

---

## 1. In short

- **What it is:** an Electron desktop app. It shows a 3D office with 15 desks,
  and each desk is a real `claude` CLI process running in a real terminal. It
  runs from source on Linux, macOS and Windows; so far it was run only on Linux
  (README, Quick start).
- **Size:** about 7,890 lines of app code in 30 files: plain JavaScript, one
  small Python helper and CSS. Part of that is JSDoc types. There is no build
  step and no framework. The one native module, node-pty, is used only on
  Windows and comes ready-made, so nothing is compiled. TypeScript is used only
  to check the JavaScript, never to build it.
- **Is it spaghetti?** **No.** Each process has its own clear job, the API
  between the two is small and written out in full, the important rules are
  written down, and the comments explain *why*. The weak spots are smaller
  than that:
  - The app depends on Claude Code's own log format. Anthropic calls it
    internal, and it changes between versions.
  - Most of the page has no automated tests. `main.js` is tested with a
    stand-in for Electron, but Electron itself never runs in `npm test`.
  - A few small bugs and open questions are left (BUGS.md).

  Section 7 has the details.

---

## 2. Technologies

| Layer | Technology | Why it was chosen |
|---|---|---|
| Desktop shell | **Electron 45** | One window with a full browser (WebGL, DOM) and Node.js for processes and files |
| 3D office | **three.js 0.187** (WebGL) with `OrbitControls`, `CSS2DRenderer`, `RoundedBoxGeometry` | A complete 3D library that runs from plain ES modules, so no bundler is needed |
| Terminals | **xterm.js 6** with the `fit` and `web-links` addons | The standard terminal emulator for the web, and fast enough for Claude's full-screen TUI |
| Pseudo-terminal | Linux, macOS: **Python 3 standard library** (`pty`, `select`, `termios`) in `pty_helper.py`. Windows: **node-pty** (`@lydell/node-pty`, ConPTY). `pty.js` starts the one for the system | The usual `node-pty` needs a C++ compiler and has to be rebuilt for each Electron version. Python is already on every Linux machine. Windows has no Unix PTY; `@lydell/node-pty` comes with ready-made programs, so nothing is compiled there either |
| Module loading | Browser **import maps** plus a custom `app://` protocol | ES modules load straight from `node_modules/`, so there is no webpack or vite |
| Data | Plain JSON files | `state.json` holds the app state. Claude Code's own `*.jsonl` transcripts are only read, never written |
| Launcher | `bin/start.js` (`npm start`, every system) and a Bash script (`bin/claude-office`, Linux) | Electron's flags for the system, and one start again with software rendering if the GPU fails. The Bash script also writes a log file |
| Tests | Node's built-in runner (`node --test`), run by GitHub Actions on Linux, macOS and Windows | No test framework to install |
| Type check | **TypeScript 7** (`tsc`, no output) reading JSDoc comments | Finds mistakes between files, and the app still runs the plain `.js` files |

**Dependencies:** 6 runtime packages (`electron`, `three`, `@xterm/xterm`,
`@xterm/addon-fit`, `@xterm/addon-web-links`, and `@lydell/node-pty`, which the
app uses only on Windows) and 3 dev packages, only for the type check
(`typescript`, `@types/node`, `@types/three`).

---

## 3. Process model

```
┌────────────────────────────── Electron ──────────────────────────────┐
│                                                                      │
│  MAIN PROCESS (Node)  main.js                                        │
│  ├─ state: 2 profiles × 15 desks, templates, memo  → state.json      │
│  │    (state.js: shape and versions, desks.js: new desks)            │
│  ├─ running: Map<deskId, Running>  (child, conversations)            │
│  ├─ stopping: stopped sessions whose claude is still leaving         │
│  ├─ watchers: Map<deskId, SessionWatch>   (agents.js)                │
│  ├─ listProjects()                        (sessions.js)              │
│  ├─ launch flags and environment          (launch.js, workflows.js)  │
│  ├─ terminal, system differences          (pty.js, platform.js)      │
│  └─ no WebGL: restart, or ask first       (graphics.js)              │
│        │  ▲                                                          │
│        │  │ IPC: invoke / send, always keyed by desk id              │
│        ▼  │                                                          │
│  preload.js: contextBridge → window.office  (28 methods, nothing     │
│                                              else from Node)         │
│        │  ▲                                                          │
│        ▼  │                                                          │
│  RENDERER (Chromium, no Node)  renderer/                             │
│  ├─ app.js            startup, panel, name tags, profiles, shortcuts │
│  ├─ scene.js          room, desks, employees, camera, render loop    │
│  ├─ office-layout.js  which desk stands where: pin, folder or hand   │
│  ├─ marks.js          the pin and star buttons                       │
│  ├─ camera-moves.js   the rules of the camera                        │
│  ├─ desk-keys.js      shortcuts that open a desk by its number       │
│  ├─ terminals.js      one xterm per session                          │
│  ├─ new-session.js    New session window                             │
│  ├─ ui-state.js       the state these parts share                    │
│  ├─ agents-view.js    agents panel and a small 3D orbit              │
│  ├─ workflow-view.js  Workflow tab                                   │
│  ├─ sessions-view.js  projects sidebar                               │
│  └─ workflows.js, shared.js  (the same files as in main, loaded      │
│                               as scripts)                            │
└──────────────────────────────────────────────────────────────────────┘
         │ startTerminal() in pty.js (one per running desk)
         ▼
  Linux, macOS: python3 pty_helper.py COLS ROWS CWD claude [flags…]
  Windows:      node-pty (ConPTY), wrapped by windowsTerminal() in pty.js
     fd0 = keystrokes in, fd1 = screen out, fd3 = "ROWS COLS" resize lines
         │ pty.fork + execvp (Windows: ConPTY starts claude.exe)
         ▼
  claude  (writes ~/.claude[-work]/projects/<folder>/<session>.jsonl)
         ▲
         └── agents.js and sessions.js read these files (read-only)
```

**Who owns what:**

- The **main process** owns everything that lasts or has side effects: the
  saved state, child processes, the file system and dialogs.
- The **renderer** owns everything you see: the scene, the terminals and the
  panels. It has no Node access. Every privileged action goes through one of
  the 28 functions in `preload.js`.
- **`workflows.js` and `shared.js`** are the only code both sides use. They are
  UMD-style modules: `module.exports` in main, `window.OfficeWorkflows` and
  `window.OfficeShared` in the page. The page and main use the same rules for a
  workflow. `shared.js` holds small text helpers such as `esc()`.
- **`types.js`** describes the data both sides exchange. It has no code and is
  not loaded when the app runs (see 5.8).

---

## 4. Files

| File | Lines | Job |
|---|---:|---|
| `main.js` | 1,082 | Window, `app://` protocol, state load/save, finding `claude`, spawn/stop (one `claude` per conversation), all IPC handlers, profiles, the desk rules (`DESK_RULES`), page errors and a page that died |
| `state.js` | 207 | Shape of the saved state, reading `state.json` and updating older versions, checking saved places (`arePlaces()`), keeping a copy of a file it cannot use (`stateProblem()`, `keepCopy()`), `findDesk()`, `conversationOf()` |
| `desks.js` | 117 | Which desk, colour and workflow a new session gets (`pickDesk()` passes over marked desks and can be told which desks to keep), and putting it there (`placeDesk()`). Pinning a desk or marking it as important (`markDesk()`) |
| `launch.js` | 146 | New or resumed conversation, the `claude` arguments, `claudeEnv()`, noticing and explaining a start that failed (in words for the system), `termSize()` |
| `graphics.js` | 101 | What to do when the page gets no WebGL: restart, or ask first. The text of the question. Chromium's GPU crash limit switch and `gpuCrashCounter()`, which notices a crash loop. `startCrashed()`: did Electron die at its start (for `bin/start.js`) |
| `notify.js` | 121 | Desktop notifications: when a desk gets one and its words, and the Claude Code hook for permission prompts (`sh`, or PowerShell on Windows) |
| `platform.js` | 109 | What differs between Linux, macOS and Windows: where `claude` may be (`claudeCandidates()`), the name and folders of `PATH`, the login shell, the command a user types for the Work account (`workCommand()`), Electron's flags, xterm.js's `windowsPty` option (`windowsPty()`). Each function takes the platform as an argument, so the tests check every system's answers on any system. Its header lists the few other `process.platform` checks (two in `main.js`, one in `bin/start.js`) |
| `pty.js` | 216 | `startTerminal()`: `pty_helper.py` on Linux and macOS, node-pty on Windows. `windowsTerminal()` wraps node-pty so that it looks like the helper's child process (stdin, stdout, an empty stderr, "ROWS COLS" lines on `stdio[3]`, `spawn` then `exit`, or one `error`). On Windows it joins `claude`'s arguments into one command line itself (`quoteWindowsArg()`, `windowsArgs()`) and refuses one over 32,766 characters, or with a NUL character. node-pty's start errors get the codes `startError()` knows (`MODULE_NOT_FOUND`, `ENOENT`, `E2BIG`) |
| `pty_helper.py` | 154 | Linux and macOS: runs one program in a PTY. Connects stdin/stdout to the PTY (keystrokes wait in a queue until the PTY takes them), reads resize lines from fd 3, sends SIGHUP when stdin closes |
| `preload.js` | 37 | The full list of what the page may ask main to do |
| `agents.js` | 656 | `Tail` (incremental JSONL reader), `describe()` (tool name → icon and label), `unrecognised()` (names records we do not know), `typedTexts()` (what the user really typed), `apply()` (record → agent state machine), `SessionWatch` (polls one session and its sub-agents, follows `/clear`) |
| `sessions.js` | 148 | Scans all transcripts and groups them by project. Reads only the first and last 128 KB of each file, cached by mtime |
| `workflows.js` | 339 | Presets, role library, `normalize()` (validates all input), `launchArgs()` (workflow → CLI flags), lead instructions text |
| `shared.js` | 64 | Text helpers for both sides: `esc()`, `short()`, `elapsed()`, `ago()`, `tildify()`, `untildify()` (these two also know Windows paths with `\`) |
| `renderer/app.js` | 553 | Startup, session panel, name tags, profile switch, shortcuts, toasts; puts the other parts together |
| `renderer/scene.js` | 1,142 | Room and decor, desks and employees, project mats and labels (`arrange()`), desks gliding to new places (`stepGlide()`), moving a desk by hand (`createDeskMoving()`), presses on a name tag's pin and star buttons (`createTagMarks()`), monitor screens, picking, the camera and its mouse and keys, render loop |
| `renderer/office-layout.js` | 239 | Which desk stands on which place: pinned desks first, the others by folder or each on the place you gave it (`officeLayout()`); the places after a move, or why it is refused (`dropDeskOn()`); the order of the places (`placeCell()`), group colours (`PALETTE`, a hash of the path) and label names. No three.js and no DOM, so the tests run it in Node |
| `renderer/marks.js` | 50 | The pin and the star: icon, tooltips and what a press asks main for (`MARKS`), the buttons on a name tag (`markButtons()`). No DOM, so the tests run it in Node |
| `renderer/camera-moves.js` | 130 | Rules of the camera: the start view for the window's shape (`fitView()`), staying in the room (`backInside()`), a step with the keys (`keyStep()`), a flight between two views (`viewBetween()`), the view to go back to (`createViewMemory()`). No three.js and no DOM, so the tests run it in Node |
| `renderer/desk-keys.js` | 19 | The shortcuts of the desks: which desk a key press opens (`deskOfKey()`), the shortcut's name for the tooltip (`deskKeys()`). No DOM, so the tests run it in Node |
| `renderer/terminals.js` | 139 | xterm life cycle and terminal data; on Windows the `windowsPty` option |
| `renderer/new-session.js` | 153 | New session window and its workflow picker |
| `renderer/ui-state.js` | 105 | One object with the state the page parts share, `markDirty()`, `deskStatus()`, the timing of the "done" badge |
| `renderer/agents-view.js` | 446 | Agent cards, activity icons, the "Format not recognised" warning, the 3D orbit of sub-agents |
| `renderer/workflow-view.js` | 476 | Workflow editor: presets, settings, role cards, Apply / Save |
| `renderer/sessions-view.js` | 190 | Projects sidebar with search |
| `renderer/spark.js` | 41 | Draws the Claude spark (used for 3D heads, logo and icon) |
| `renderer/gl-recovery.js` | 25 | Hides the canvas while the WebGL context is lost, shows it again when it comes back |
| `renderer/style.css` | 631 | All styles (dark theme) |
| `types.js` | 754 | Types only, no code: desk, state, workflow, agents, IPC, page elements |
| `globals.d.ts`, `jsconfig.json` | 47 | The page's globals for the type check, and its settings |
| `test/` | 8,021 | 26 test files and their helpers, plus transcript fixtures in `test/fixtures/` (see 5.8) |
| `tools/fake-claude.js` | 45 | A stand-in for `claude` in tests. Writes a realistic transcript with 4 sub-agents |
| `bin/start.js` | 57 | The launcher `npm start` runs, on every system: Electron's flags for the system (`--no-sandbox` on Linux only), `OFFICE_SOFTWARE_GL`, one start again with software rendering after a crash at the start, arguments after `npm start --`. It passes only SIGTERM on to Electron. It ignores SIGINT and SIGHUP: Ctrl+C and a closed terminal reach Electron through the process group, and a second copy would kill it in the middle of its quit. So SIGINT or SIGHUP sent to the launcher's pid alone does nothing |
| `bin/claude-office` | 22 | Linux launcher, log file, software-GL fallback |
| `.github/workflows/test.yml` | 30 | GitHub Actions: `npm ci` and `npm test` on Linux, macOS and Windows, at most 15 minutes each |
| `.gitattributes` | 4 | LF line endings in every checkout, Windows too |
| `LICENSE` | 21 | The MIT license |

---

## 5. Main flows

### 5.1 Starting a session on a desk

1. You click a desk. `openDesk(slot)` in `app.js` creates or shows the desk's
   xterm (`getTerm()` in `terminals.js`) and fits it to the panel, then calls
   `office.start(desk.id, cols, rows)`.
2. `startSession(id)` in `main.js` looks the desk up **by id** in both profiles.
   A stopped `claude` can take up to about 2 s to leave. If one of the same desk
   or the same conversation is still leaving (`stopping`), the start waits for it
   (at most about 5 s), then looks the desk up again: it may have been freed or
   started in the meantime. So two `claude` never write one transcript. A start
   with nothing to wait for goes on at once. Once the app quits, starts are
   refused.
3. `claudeArgs()` in `launch.js` checks whether a transcript of the desk's
   conversation (`conversationOf(desk)`, see 5.9) already exists:
   - **No:** it passes `--session-id <uuid> --name <name>`.
   - **Yes:** it passes `--resume <uuid>`.
4. `WF.launchArgs()` adds `--model`, `--effort`, `--agents '<json>'` and
   `--append-system-prompt`. They are added on **every** launch, because
   `--resume` keeps none of them. `--permission-mode plan` is added only when
   a new conversation starts.
5. It starts the terminal with `startTerminal()` in `pty.js`, with the terminal
   size and `claudeEnv(profile)`: `python3 pty_helper.py …` on Linux and macOS,
   node-pty on Windows. On Windows `pty.js` joins `claude`'s arguments into one
   command line itself, by the rules of the Microsoft C runtime
   (`quoteWindowsArg()`), and gives node-pty that string: node-pty's own quoting
   left an argument that starts and ends with `"` unquoted, so a role text could
   reach `claude` as real flags. `termSize()` accepts whole numbers from 1 to 65535; for
   anything else the start uses 100 x 30, and a later resize is ignored.
   `claudeEnv()` removes
   every inherited `CLAUDE_*` and `ELECTRON_*` variable and sets
   `CLAUDE_CONFIG_DIR` only for the Work profile, so the two accounts never mix.
   On Windows it removes them in any letter case, keeps the `Path` spelling of
   `PATH`, and sets no `TERM`. `claude` itself is found once, by `findClaude()` in
   `main.js`, in the places `claudeCandidates()` in `platform.js` gives for the
   system (README, Where the app looks for `claude`).
6. It starts or reuses a `SessionWatch` for the desk, saves the state and
   sends the updated desk list to the page.
7. The reply to `session:start` waits until the helper (on Windows: node-pty)
   has really started.

**When the start fails,** the reply is `{ ok: false, error }`, the desk is not
running and no `pty:exit` is sent. The page writes the reason into the terminal and
shows it as a toast, and Enter tries again. `startError()` in `launch.js` turns the
error code into plain words. A start can fail in these ways:

- `spawn()` throws at once, e.g. when the arguments are too long (`E2BIG`).
- Node sends `error` instead of starting the helper: no `python3` (`ENOENT`) or a
  folder that may not be opened (`EACCES`). `followChild()` makes sure that a start
  ends once, as failed or as exited.
- On Windows, `windowsTerminal()` sends one `error` the same way when node-pty
  cannot start: the module or its program for the system is missing
  (`MODULE_NOT_FOUND`) or `claude` is missing (`ENOENT`). A command line over
  32,766 characters (the program's path, the role text, the lead text, the
  `--agents` and `--settings` JSON) is refused with `E2BIG` before anything
  starts; Windows error 206 gets the same code, in case Windows counts
  otherwise. `startError()` takes the platform, so the
  words fit the system: `ENOENT` means `python3` on Linux and macOS, `claude` on
  Windows.
- A NUL character in the program's path or an argument (a desk's name, folder or
  role text) is refused with `ERR_INVALID_ARG_VALUE`: by Node's `spawn()` on Linux
  and macOS, and by `pty.js` on Windows before node-pty starts, because Windows
  would cut the command line there and drop the arguments after it.
  `startError()` says which texts may hold it and asks to remove it.
- With too many open files Node gives back a child without pipes.
  `missingPipes()` notices it before the desk counts as running.

**A new desk** (New session, or a conversation from the sidebar) goes through
`placeDesk()` in `main.js`. It builds all fields of the new desk first. Only then it
stops the session that was on the desk, so an error there stops nothing. When all
15 desks are in use, `pickDesk()` takes the oldest that is neither pinned nor
starred, or the oldest if all are. A reopen from the sidebar passes over the desk
its conversation came from (see 5.9).

### 5.2 Keystrokes and screen output

```
type  → xterm.onData → office.input(id) → ipc 'pty:input' → child.stdin → helper fd0 → PTY → claude
screen ← term.write ← 'pty:data'(id) ← StringDecoder ← child.stdout ← helper fd1 ← PTY ← claude
resize: term.onResize → 'pty:resize' → helper fd3 "ROWS COLS\n" → TIOCSWINSZ → SIGWINCH to claude
```

The `StringDecoder` keeps multi-byte UTF-8 characters whole when they are split
across two chunks.

On Windows `windowsTerminal()` in `pty.js` takes the helper's place: what is
written to stdin goes to node-pty, its output comes out of stdout, and the
"ROWS COLS" lines on fd 3 call node-pty's `resize()`. Ending stdin ends `claude` at
once, because Windows has no SIGHUP. node-pty's `kill()` and `resize()` take effect
only after ConPTY's first output (BUGS.md). The page's xterm.js gets the option
`windowsPty: { backend: 'conpty', buildNumber }` on Windows, from
`Platform.windowsPty()` in the `office:init` reply; on Linux and macOS the
terminal options are as before. An exit code node-pty does not know is `null`:
the note then says "Its exit code is not known.", and a large code stays a code,
never a signal.

`pty_helper.py` keeps keystrokes in a queue and writes them only when `select()`
says the PTY can take them, so it keeps reading the screen output meanwhile.
Before, a large paste while `claude` was busy printing blocked both for good.
Usually the queue is written at once, as before. It is not capped, on purpose:
`main.js` writes to stdin without waiting, so input the helper did not read would
only pile up in the app instead, and the end of stdin behind it (the SIGHUP for a
freed desk) would never arrive.

After a page load (see 5.10) the terminals of running sessions are empty until
`claude` prints again. So the first resize of each such session from the new page
makes `claude` draw its screen again: one column less, then after 150 ms the size
the page asked for (SIGWINCH comes only when the size really changes). The same
goes for a start the old page asked for that was still waiting for an old `claude`
when the load began (`main.js` counts page loads in `pageLoads`). Other resizes,
and the first start, are as before.

### 5.3 "Is this Claude working?" (two separate signals)

- **The desk animation and status** use **terminal output timing.** Output in
  the last 1.4 s counts as *working*. The yellow **done** badge has three sources,
  all only while you are not looking at the desk:
  - The output stops, and it began more than 4 s before. The rules are small
    functions in `ui-state.js` that get the time as an argument (`outputSeen()`,
    `finishedWork()`); the 250 ms timer in `scene.js` calls the check.
  - The agents signal below says that Claude ended its turn or asks something.
  - The terminal bell.

  When the page starts, resumes or restarts a session, `sessionStarted()` marks it
  as "no prompt yet". Until you press Enter in it (`inputSent()`), the first two
  sources give no badge, because the start screen and the old conversation are not
  new work. A line break inside a paste is not Enter. A session that already ran
  when the page was loaded is not marked.
- **The agents panel** uses **Claude's own transcript.** `SessionWatch` polls
  the session file (every 500 ms while running, every 4 s when stopped) and
  `subagents/agent-*.jsonl` plus `.meta.json`. `apply()` turns each record into
  a status: `thinking`, `read`, `edit`, `run`, `ask` and so on. It tracks open
  `tool_use` ids, so it knows when a tool or sub-agent has finished.
  - Very large transcripts (over 4 MB): only the last 1.5 MB is read. A line that
    the start of this part cuts is dropped.
  - Prompts: `typedTexts()` gives what the user really typed in a message, without
    reminders, commands and IDE tags. `sessions.js` uses the same function to find
    the title of a conversation.
  - `/clear`: the watcher looks every 2 s for a new file whose `derived-from`
    record names the old session with `via: "clear"`, switches to it, and tells
    main to save it as `desk.resumeId`. Main also puts the new conversation in the
    memo with the desk's role and workflow, so it keeps them when it is reopened
    from the sidebar later. The star moves to it (see 5.7). The watcher looks once
    more, without the wait, when the session ends and when the app quits
    (`checkClear()`). A file that was already there at the first look is not
    followed, because the desk may have been opened on the older conversation on
    purpose.
  - Odd records: `apply()` skips a record or a block that it cannot read and goes on
    with the next one. A tool call without a name shows as "Using a tool".
  - Unknown format: before `apply()` sees a record, `unrecognised()` checks its
    type and its content blocks. Odd records, and lines that are not JSON, are
    counted for the main agent and its sub-agents. While the session runs, the
    panel then shows **Format not recognised**, with how many records and the
    first five names. The count is for the whole conversation (from 0 after a
    `/clear`), so a resumed one also shows it for older records. Harmless record
    types are listed in `QUIET_TYPES`, so a new type in a later Claude Code shows
    the warning until it is added there.

### 5.4 Two profiles (Personal and Work)

`state.profiles.{personal,work}` each hold their own 15 desks, recent folders,
folder defaults and memo. Switching only changes `state.active`. **Nothing is
stopped:**

- `running` and `watchers` are keyed by desk id, not by profile.
- The page keeps the xterm instances of the hidden profile in memory. It only
  disposes a terminal when its desk is gone from both profiles.

### 5.5 Workflows

A workflow is a plain object: model, effort, plan first, check command, review
rounds and roles. Every value from the page goes through `normalize()`
(allow-lists, length limits, slugged role keys), and `problems()` rejects
values longer than Linux's 128 KB limit for one argument. Windows allows at most
32,766 characters for the whole command line. `pty.js` refuses a longer one at
the start, but `problems()` does not check it yet, so the Workflow tab can accept
a workflow that Windows will not start (BUGS.md). The desk's own role text
has a lower limit of 20,000 characters (`RULES_MAX`): `session:new` refuses a longer
one before it changes anything, and `workflow:apply` cuts it. Names from outside (a
preset, role, access value or profile) are looked up with `Object.hasOwn()`, so
"constructor", which every JavaScript object has, is an unknown name like any other.
Roles become the `--agents` JSON:

- **Access** is enforced with tool lists (`tools` / `disallowedTools`), not
  with words.
- The page labels each setting **Enforced**, **Default** or **Instruction**,
  so you know which settings Claude Code applies and which are only text that
  Claude reads.

### 5.6 Drawing

- **Draws on demand:** `animate()` returns early unless something changed:
  `markDirty()`, a camera move, a tween, desks gliding to new places, a newcomer
  appearing, a working desk, or the clock's minute. With a GPU, idle employees
  also "breathe", so an office with at least one employee is drawn on every
  frame. Whether it should be is an open question in BUGS.md. Without a GPU an
  idle office stays still.
- **Project groups:** the desks of one folder stand together on one floor mat,
  until you move a desk by hand (next point).
  - `officeLayout()` in `office-layout.js` says which desk (slot) stands on
    which of the 15 places, and gives each group its mats, colour and label
    text. The places are three rows of five and run as a snake from the front:
    front row left to right, middle row right to left, back row left to right.
    So the desks in use are the near ones, and the free ones stand behind them.
  - A group has one mat for each part that stands side by side in a row (`runs`):
    one per row, or more when pinned desks or desks moved by hand split it.
    `connectors` holds a strip for each two parts in neighbouring rows, where they
    overlap. The group's one label stands on the leftmost desk of its largest part,
    the front one of two equal parts (`labelSlot`).
  - A folder's colour is one of the first 10 of `PALETTE` (`OWN_COLORS`). The
    other 5 are only for an office with more than 10 groups.
  - `arrangeDesks()` in `app.js` calls it from `applyDesks()`, only when a
    folder, a name, the places or the pins changed (`layoutKey()`), and gives the result to
    `arrange()` in `scene.js`.
  - `arrange()` builds the mats and labels again at once and moves the desks.
    With `glide` they move in 450 ms (`stepGlide()` in the render loop);
    else they jump: at the first load, on a profile switch, behind an open
    terminal and in `SOFT` mode. `stepGlide()` runs before the "hidden behind a
    terminal" return, so a glide still ends when a terminal opens during it.
    `flyToDesk()` aims at the place a desk is going to.
  - A desk's slot (its number) does not change when it moves. The page works out
    the automatic places; main does not know them until you move a desk.
- **Desks moved by hand:** `createDeskMoving()` in `scene.js` reads the drag of
  the grip on a name tag. It stops the press there, so the stage does not turn the
  camera. A press that moves at most 5 px opens the desk.
  - `carryDesk()` moves the desk with the pointer and marks the nearest place on
    the floor. `putBack()` returns it after Escape, or when a shortcut opens a desk
    during the drag.
  - On release `dropDeskOn()` gives the new places: the two desks swap, all others
    stay. It refuses a place where a pinned desk stands. `app.js` sends all 15 to
    main with `profile:places`. Main checks them (`arePlaces()`), saves them in the
    profile and sends the desk list, and `arrangeDesks()` draws from the `places` in
    the profile summary.
  - `profile:places` names the profile, because after a switch the same slot
    numbers are the desks of the other office.
  - With `places` set, `officeLayout()` uses them as they are, but for pinned desks
    (next point), so a new or freed desk moves nobody. **Group by project** sends
    `null`: grouped automatically again.
- **Pinned desks:** `officeLayout()` puts them on the first places, ordered by
  `pinnedAt`, whether `places` is set or not. With `places` set, each swaps with the
  desk that stands there.
  - Main saves only `pinnedAt`, never a place, so unpinning or freeing the desk
    brings back the layout from before.
  - A drag saves the places as they are on the screen, the pinned desks in front
    included. So after a drag nobody else jumps, also not when a desk is unpinned.
- **The pin and star buttons:** `markButtons()` in `marks.js` writes them into the
  name tag, and `createTagMarks()` in `scene.js` reads the presses there, so the
  stage neither turns the camera nor opens the desk. These and the two buttons in
  the panel's header call `toggleMark()` in `app.js`, which sends `desk:mark` with
  the desk's id. `markDesk()` in `desks.js` checks the request and changes the desk;
  main saves it and sends the desk list.
- **Camera:** `scene.js` moves it, with the rules from `camera-moves.js`.
  - `OrbitControls` does the turning, moving and zooming with the mouse. It
    listens on the stage, not on the canvas, so a drag or the wheel also works on
    a name tag. So `createPicking()` handles clicks on tags too: a press that
    moves more than 5 px is a drag, not a click.
  - `stepCamera()` runs on each frame while the office is on screen: it applies
    the keys held down, keeps the point the camera looks at inside the
    room, and hides the back or left wall (with its windows and clock) when the
    camera is behind it (`hideWalls()`). The camera itself may be outside the room.
  - The start view is for a window of 16:10 or wider. In a narrower shape the
    camera stands further back, at most 1.65 times (`fitView()`), else the desks at
    the sides are cut off. When the window is resized while you are at the start
    view, `refitStart()` fits it again (a resize behind a terminal: on the flight
    back). A view of your own stays as it is.
  - A flight (to a desk, back, or to the start view) goes around the point the
    camera looks at, the short way. A drag, the wheel or a move key stops it.
  - `createViewMemory()` keeps the office view you left, also when you go from
    desk to desk, so closing the terminal brings you back to it.
- **Hidden behind a terminal:** while a terminal panel is open, the 3D stage
  is not drawn at all.
- **`SOFT` mode** (no GPU): Lambert materials instead of PBR, lower pixel
  ratio, no shadows, 24 fps cap, no idle animations.
- **GPU crash recovery** happens in four layers:
  1. `bin/claude-office` starts again with SwiftShader if Electron dies within
     15 s.
  2. The page tells main (`gl:failed`) if WebGL cannot be created while it loads.
     `glFailedAction()` in `graphics.js` decides:
     - No session runs in either profile: the app restarts with software GL.
     - Sessions run: a dialog asks. **Try again** (the default) loads the page again
       and keeps the sessions. **Restart without the graphics card** stops them,
       waits for them, then restarts. Escape does nothing: the sessions keep
       running, but the page stays without the office.
     - The app already uses software GL: nothing more to try.
  3. `gl-recovery.js` plus `app.disableDomainBlockingFor3DAPIs()` bring the
     context back after a GPU process crash. Canvas textures are created with
     `willReadFrequently` so the GPU does not hold the only copy and they
     survive the crash.
  4. Chromium's GPU crash limit is turned off (see below), so the graphics card
     is still used after many crashes.
- **Chromium's two limits on GPU crashes.** Either keeps the 3D office blank
  until a restart, and a restart would stop every session.
  - `app.disableDomainBlockingFor3DAPIs()` turns off the first: Chromium refuses
    WebGL to a page whose GPU contexts were lost too often.
  - The second is the crash limit: at the 3rd GPU process crash with less than
    5 minutes between crashes, Chromium stops using the graphics card until the
    app restarts (it forgives one crash per 5 quiet minutes). No page gets WebGL
    then. The NVIDIA driver resets now and then and the GPU process exits with
    it, so the 3D office went away while the sessions ran on. The driver resets
    themselves are not fixed, and their cause is not known.
  - `main.js` sets the switch `disable-gpu-process-crash-limit` before the app is
    ready, unless it already draws in software (nothing to keep then).
  - Without the limit, a GPU process that dies at every start is started again
    about 185 times a second, for ever: the app never exits, so
    `bin/claude-office`'s retry does not run, and the page never gets far enough
    to send `gl:failed`. So `gpuCrashCounter()` in `graphics.js` counts the app's
    `child-process-gone` events. Only GPU processes count; clean exits, other
    process types and crashes while the app quits do not. At 5 GPU crashes within
    30 s (real resets came no closer than 3 in 33 s) `main.js` removes the switch
    once and logs it. Chromium reads the switch at every crash, so its own limit
    applies again from the next crash, and the safety nets above work as before.
  - Tested in a headless software setup with killed GPU processes: 6 kills 12 s
    apart, WebGL came back each time; a fast loop ended within milliseconds. When
    the loop hits a running app and the GPU process without WebGL survives, the
    office stays hidden and the page shows its toast, but `gl:failed` (and so the
    software restart) comes only after a page reload. If that process dies too,
    Chromium ends the app. Both are how Chromium behaved before the change. Not
    checked on the real NVIDIA driver.

### 5.7 Saved state

`~/.config/Claude Office/state.json` is written atomically: to a temp file
first, then renamed over the old one. A save that fails (full disk, a folder that
may not be written) is logged and does not throw: the state stays in memory, the
caller still answers the page, and the next save writes all of it. The old file
stays as it was. It has a `version` (now 1). `MIGRATIONS` in
`state.js` has one step per version and brings older files up to date. Files
without a version are step 0: the oldest, from before profiles, are recognised by
their shape and moved into `personal`. A file from a newer version of the app is
read as far as possible, with a warning in the log.

Two kinds of file would be lost with the next save: a broken one (not JSON, not an
object, or not readable) and one from a newer version. `stateProblem()` names the
problem, and `loadState()` keeps an untouched copy next to the file before anything
is saved (`keepCopy()`): `state.json.broken-<time>` or `state.json.v<N>-<time>`, in
UTC and never over an older copy. If no copy can be made, the app saves nothing while
it runs. The message for the user goes to the page once, as `stateNotice` in the
reply to `office:init`.

A saved desk without a name or a colour gets a default for it. The other fields of
a desk are not checked. The `memo` keeps the
role, workflow and star of up to 300 conversations, so a session reopened from the
sidebar gets them back. Above 300 the oldest go first, those with a star last; the
entry just written is never dropped.

The marks are optional fields, so the `version` is still 1. A desk has `pinnedAt` (the
time it was pinned; anything but a finite number is no pin) and `starred: true`. The
pin is only on the desk and goes with it. The star belongs to the conversation, so
`desk:mark` also writes `starred: true` into its `memo` entry, or takes it out. After
`/clear` or "Apply in new conversation" the star moves to the entry of the new
conversation, and the one before loses it.

Each profile has `places`: slot -> place once you moved a desk by hand, or `null`
when the desks are grouped automatically. Missing or invalid places (not each of
the 15 exactly once) are read as `null`, so the `version` is still 1. An older
version of the app ignores them and drops them at its next save.

An office has `DESK_COUNT` desks (15; `PLACES` in `office-layout.js` is the same
number for the page). A file from when it had 10 keeps its desks on their numbers.
The other way round, a version of the app with 10 desks reads only the first 10 and
drops the others at its next save. It makes no copy first, because the `version` is
still 1. The conversations of those desks stay in the sidebar.

### 5.8 Tests and type check

`npm test` runs the type check first, then the tests.

- **Tests** (`test/*.test.js`) cover `agents.js`, `sessions.js`, `workflows.js`,
  `state.js`, `desks.js`, `launch.js`, `graphics.js`, `shared.js`, `platform.js`,
  `pty.js`, `bin/start.js`, `main.js` and `pty_helper.py`. They use made-up
  transcripts, temp folders and a fake clock,
  and never start the real `claude`.
  - `main.js`: `test/main-harness.js` (`startMain()`) loads the real `main.js`
    with a stand-in for Electron (IPC, window, app events, dialogs) in a temp
    `HOME` and `OFFICE_USER_DATA`. `claude` is `test/stand-in-claude.js`, which
    runs in the real `pty_helper.py`, switches its terminal to raw mode like
    `claude` and then logs its start (the start event has a `raw` field), and
    logs each line, resize, signal and exit. Tests wait for these events, not for
    fixed times. `main.test.js` covers what a session does (start, keys, resize,
    restart, freeing a desk, `/clear`, sidebar, marks, profile switch, desk places,
    saved state, a failed start, quit, the software-GL flags);
    `main-one-process.test.js` one `claude` per conversation; `main-reopen.test.js` reopening after `/clear` or
    "Apply in new conversation"; `main-failures.test.js` a save that fails, page
    errors, a page that died, the redraw after a page load, and Chromium's GPU
    crash limit (set, kept, and brought back by a fast crash loop).
  - `pty_helper.py`: `pty-helper.test.js` (including the SIGTERM and SIGKILL steps
    of `hang_up()`) and `pty-input.test.js` (large input, a paste while the
    program prints, hang-up with input still waiting). When the helper leaves with
    input unread, the test expects `EPIPE` on its stdin.
  - The page: `ui-state.test.js` (the "done" badge, `deskStatus()`, `isWorking()`),
    `office-layout.test.js` (which desk stands where: places, desks moved by
    hand, pinned desks, groups, mats, colours, label names), `marks.test.js` (the pin
    and star buttons), `camera-moves.test.js` (the camera rules),
    `desk-keys.test.js` (the desk shortcuts) and
    `workflow-view.test.js`, which runs the Workflow tab in Node with a small
    stand-in for `window` and the root element. The text of the format warning and
    the icon for an unknown name are tested too.
  - Systems: `platform.test.js` checks the answers for Linux, macOS and Windows on
    any system, because each function takes the platform as an argument.
    `pty.test.js` checks `startTerminal()`, and `windowsTerminal()` with a
    stand-in for node-pty and with the real node-pty, which runs on every system
    (on Windows that is the real ConPTY check), and the quoting of the Windows
    command line. `start.test.js` runs `bin/start.js` with a stand-in for
    Electron, put where `node_modules/electron/path.txt` points, so it works
    after Electron was downloaded too. Every wait in it ends (when the launcher
    closes, or after 5 s). Its signal tests check that a SIGTERM sent to the
    launcher alone, and a SIGINT or SIGHUP sent to the whole process group as a
    terminal does, each reach Electron exactly once. The hook commands run for real in `sh`, and in `powershell` and
    `pwsh` where they are installed, with stdin from a file.
  - GitHub Actions (`.github/workflows/test.yml`) runs `npm test` on Linux, macOS
    and Windows; on Windows it does not finish yet (see BUGS.md). On Windows the
    files that need `pty_helper.py` are skipped (`unixOnly()` in
    `test/helpers.js`), on macOS the tests that read `/proc` (`NEEDS_PROC`), and
    outside Linux the `E2BIG` tests (`NEEDS_LINUX_ARG_LIMIT`).
    README (Development) has the full list. So on Windows no test runs
    `main.js`. On Linux `npm test` runs 559 tests. `main.test.js` also checks
    that the `office:init` reply has `windowsPty: null` off Windows.
  - Electron itself never runs, and the rest of the page (the scene, terminals,
    panels) is checked by hand with the fake `claude`.
- **Type check** (`npm run typecheck`): `tsc` reads the plain JavaScript with
  `checkJs` and `strict`, and writes nothing. `types.js` is the one place for the
  shapes of a desk, the state, a workflow, the agents and the IPC. The channel
  names are there too (`InvokeChannels`, `SendChannels`, `PageEvents`), and
  `main.js` and `preload.js` are checked against them. `globals.d.ts` declares
  what the page finds on `window`.
- **What the type check cannot see:**
  - two arguments of the same type in the wrong order, e.g. `cols` and `rows`
  - an id that was renamed in `index.html`: the ids are listed by hand in
    `PageElements`
  - the files in `test/`, which are left out because they pass wrong types on
    purpose
  - a Node global used in the page, because main and page are checked together
  - values from outside (the page, `state.json`, transcripts): they are typed as
    "may be anything" or "may be missing", but only code can check them

### 5.9 A desk and its conversations

A desk holds one conversation: `State.conversationOf(desk)`, which is
`desk.resumeId || desk.id`. `main.js` and `launch.js` use this helper, not the
expression. `resumeId` is set after a `/clear`, after "Apply in new conversation"
and when a conversation is opened from the sidebar.

- **The older conversation is free.** After `/clear` or "Apply in new
  conversation", the conversation from before is no longer marked on that desk in
  the sidebar. Clicking it opens it on another desk.
- **Exception:** between "Apply in new conversation" and the restart the page
  then makes, the desk's `claude` still runs on the older one. Until then it
  counts as on that desk, and reopening it shows that desk.
- **The running map.** Each entry in `running` has `conv` (the conversation its
  `claude` is on now) and `convs` (all it has been on). `conversationsOnDesks()`
  builds the map of conversation to desk for `projects:list` and
  `session:openExisting`. It first looks for a `/clear` not seen yet on the running
  desks of the active profile, as the watcher looks only every 2 s.
- **A full office.** Reopening the conversation from before a `/clear` or "Apply
  in new conversation" does not replace the desk it came from: it takes the oldest
  of the other desks that is neither pinned nor starred, or the oldest of them if
  all are. The link is known while that desk's `claude` runs, or when
  the conversation was the desk's first one (its id). Limit: a desk opened from the
  sidebar whose `claude` has since exited is not recognised and can still be
  replaced. No running `claude` is stopped then.

### 5.10 When the page fails

- **Errors in the page** go to the app's log (stderr: the terminal that ran
  `npm start`, or the log file of `bin/claude-office` on Linux): at most 50
  errors and 10 warnings per page load, so an
  error on every frame cannot fill the disk. Info and debug lines are not logged.
- **The page's process dies** (crash, out of memory, killed): it is logged and the
  page is loaded again, so running sessions stay reachable. At most 3 times a
  minute, then it is only logged. A clean exit, or one while the app quits, is
  neither logged nor reloaded.
- After a page load the terminals get one redraw (see 5.2).

---

## 6. Design decisions

| Decision | Benefit | Cost |
|---|---|---|
| No build step, import maps | Nothing to configure. Edit a file and restart | Types live in comments and need a separate check, no tree-shaking, imports point straight at `node_modules` paths |
| Python PTY helper on Linux and macOS, `node-pty` only on Windows | No compiler, no rebuild for each Electron version. Windows has no Unix PTY, and `@lydell/node-pty` comes ready-made | Two ways to run a terminal; `pty.js` makes them look the same to `main.js`. One extra process per session on Linux and macOS. Resize goes through a separate fd |
| System differences in `platform.js`, each function given the platform | One place to look, and the macOS and Windows answers are tested on Linux | Only plain functions are tested that way; the app itself was run only on Linux |
| Read Claude's transcripts instead of hooks or an SDK | Nothing to install or configure inside Claude. Works for sessions started anywhere | Depends on a file format that Anthropic calls internal (see 7.2) |
| Desks keyed by UUID, never by slot | A profile switch cannot send input to the wrong person's session | Every IPC call has to look the desk up with `findDesk()` |
| Both profiles stay alive | Switching is instant and non-destructive | More memory: up to 30 xterms and 30 `claude` processes |
| Shared `workflows.js` and `shared.js` | Page and main always agree on the workflow rules and text helpers | UMD wrapper and globals (`window.OfficeWorkflows`, `window.OfficeShared`) next to ES modules |
| Types in JSDoc, checked by TypeScript | Mistakes between files are found, and the code stays plain JavaScript | Three dev packages, and many casts and long comments in the code |

---

## 7. Code quality: is it spaghetti?

**Verdict: no.** It is a set of **sectioned modules, one per process**. The
data flow is easy to trace, the boundaries hold, and the code is careful. It
reads like code by someone who cared about edge cases such as GPU crashes,
`/clear`, UTF-8 split across chunks, and two accounts. It is also code that
grew fast, so there is some predictable debt.

### 7.1 Strengths

- **Clear boundaries.** Main holds state and processes, the page holds pixels,
  and the preload API is the only door between them. The page cannot reach
  Node, and `contextIsolation` is on.
- **Rules are written down.** The "id, not number" rule, "keep both profiles
  alive", "`claudeEnv()` must strip `CLAUDE_*`" and others are in `CLAUDE.md`
  *and* in comments next to the code that relies on them.
- **Comments say why, not what**, for example "Wait for the old claude to
  exit: two of them must not write one transcript".
- **Defensive by default:**
  - atomic state writes, and a copy of a `state.json` that cannot be used
  - `normalize()` on every workflow coming from the page
  - a path-traversal check in the `app://` handler
  - only `http(s)` URLs are opened externally, and navigation is blocked
  - `esc()` on the text put into `innerHTML` (one desk colour is missed, see BUGS.md)
  - `try/catch` around every file read of files Claude may be writing at that
    moment
- **Performance-aware:** drawing on demand (see 5.6 for the limit), memoised
  name tags (a string key per tag), tail-reading big transcripts, an mtime cache
  in the sidebar scan, watcher polling that slows down when a session is stopped,
  and a real low-end mode.
- **Small dependency surface:** 6 packages at run time. The only native code is
  node-pty, used on Windows, and it comes ready-made.
- **Tests and types:** the logic that can run without Electron has tests,
  `main.js` is tested end to end with stand-ins for Electron and `claude`, and one
  IPC map checks both ends of every call.
- **Built-in test hooks:** `OFFICE_USER_DATA`, `OFFICE_CLAUDE_BIN`,
  `OFFICE_TEST_JS`, `OFFICE_SCREENSHOT` and a fake `claude`. The whole app can
  run in isolation without touching real sessions or quota.

### 7.2 Weaknesses and risks

Most important first:

1. **Coupling to Claude Code internals.** `agents.js` and `sessions.js` depend
   on Claude Code's log format. Anthropic's docs say it is internal and changes
   between versions (code.claude.com/docs/en/sessions). The app reads:
   - the `*.jsonl` record shapes
   - `subagents/agent-*.meta.json` and its fields (`toolUseId`,
     `requestShape`, `finished`)
   - `derived-from` with `via: "clear"`
   - `system/turn_duration`
   - the folder-name encoding (`cwd.replace(/[^a-zA-Z0-9]/g, '-')`)

   This is the biggest long-term risk. If a Claude Code update renames a record
   or block type, the agents panel now says "Format not recognised". Other
   changes are still silent: a renamed field in a known record (for example
   `tool_use_id`), the `system` subtypes, `derived-from`, `.meta.json`, and
   everything `sessions.js` reads for the sidebar. The fixtures are made up, so
   the tests cannot notice a new format either. For example, Claude Code 2.1.350
   added the record `call-started`, which had to be added to `QUIET_TYPES`.

   A documented way to get the busy or waiting state exists and is not used:
   `claude agents --json` (about 75 ms per profile; it gives the pid, the
   `sessionId` and the status). Whether it follows `/clear` was not tested.
2. **Most of the page is not tested.** `main.js` now has tests that run it with
   stand-ins for Electron and `claude` (5.8), and of the page the "done" badge,
   the desk layout, the pin and star buttons, the desk shortcuts, the camera rules
   and the Workflow tab's Apply run in Node. The rest of the page (scene,
   terminals, panels, the sidebar) is type-checked but checked by hand with the
   fake `claude`. Electron itself never runs in `npm test`, so for some fixes only
   the decision has a test, not the real window: the question when the graphics
   driver is lost, and the last look for a `/clear` at quit.
3. **Open points.** BUGS.md lists a few small bugs, and one case that was never
   tried: resuming a desk that was closed right after `/clear`.
4. **Two role systems.** The names no longer collide in the code: `DESK_RULES` in
   `main.js` is the session's own rules text, `LIBRARY` in `workflows.js` holds the
   sub-agent roles. The app itself still calls both "role".
5. **Blocking file I/O on the main process.** `listProjects()` scans every
   transcript with sync `fs` calls (cached by mtime), and the watchers poll
   with sync reads. Measured on real logs (2026-12-17), the first scan took
   99 ms for 52 sessions and 314 ms for 68; after that, with the cache, it
   took under 1 ms. So the cost is one short pause per profile, the first time
   the session list is loaded (later loads read only transcripts that changed);
   IPC and terminal output wait during it. It grows with the size of the
   transcripts and the speed of the disk, so it is a small risk, not a current
   problem.
6. **Platform and security limits.** The app runs from source on Linux, macOS
   and Windows, but it was run only on Linux. On macOS and Windows only the tests
   check it (GitHub Actions), and Electron never runs in them; on Windows
   `npm test` does not finish yet (see BUGS.md). On Linux the app runs
   Electron with `--no-sandbox` (Electron from `node_modules` cannot use its
   sandbox helper there). The Chromium sandbox is off there, but the page only
   loads local files, navigation is blocked and Node is not exposed, so the real
   risk is low. macOS and Windows keep the sandbox.

### 7.3 Scorecard

| Aspect | Rating | Note |
|---|---|---|
| Architecture and boundaries | Good | Main/page split, small typed preload API, two shared modules |
| Readability | Good | Sectioned files, comments explain why, consistent style |
| Modularity | Good | Views, scene, terminals and services are separate; `scene.js` is the largest file |
| Duplication | Good | Helpers and desk placement exist once |
| Robustness | Good | GPU recovery, atomic writes, input checks, failed starts are reported, odd log records are skipped; small bugs are left in BUGS.md |
| Testability | Good | Tests and a type check in `npm test`, `main.js` included; most of the page is still checked by hand |
| External risk | Weak | Depends on Claude Code's internal files; some changes now show a warning |
| Performance | Good | Low-end mode, incremental reads, draws on demand except for the idle animation |

---

## 8. Suggested next steps

The steps from the first version are done: fixture tests, the format warning,
shared helpers, one `placeDesk()`, the split of `app.js`, the stale comments, and
new names for the two role systems (in the code, not in the app's texts). The
numbered bugs in BUGS.md are fixed too.

What is left, ordered by value for effort:

1. **Decide about the idle animation** with a GPU: keep it, slow it down, or stop it
   when nothing happens.
2. **Try a resume right after `/clear`** with a real `claude` (see BUGS.md).
3. **Warn about more format changes**, for example in `.meta.json`.
4. **Test more of the page**, where logic can be moved into plain functions as was
   done for `state.js`, `desks.js` and `graphics.js`, or run in Node as for the
   Workflow tab.
5. **Fix the small bugs** that are left in BUGS.md.
6. **Try `claude agents --json`** for the busy or waiting state (see 7.2), and
   check whether it follows `/clear`.
7. **Run the app on macOS and Windows.** Nobody has run it there yet; only the
   tests in GitHub Actions check those systems, and on Windows `npm test` does not
   finish yet (see BUGS.md).

The codebase is healthy for its size and for how it is used: a personal tool that
changes fast.
