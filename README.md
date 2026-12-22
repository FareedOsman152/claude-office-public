# Claude Office

A calm 3D office for Claude Code. Each of the 15 desks is a separate, real
`claude` session in a terminal. Click an employee and their terminal opens.

It is for developers. The app runs from its source folder on Linux, macOS and
Windows; there is no installer. So far it is used only on Linux. The code is
written for macOS and Windows too, but nobody has run the app there yet.

- See at a glance who is working, who is done and who needs you.
- Follow the main Claude and its sub-agents in the agents panel.
- Choose how each Claude works: alone, plan first, or with a team of roles.
- Find every Claude Code session on this machine and resume it at a desk.
- Keep a Personal and a Work office apart, each with its own 15 desks.

![The 3D office: ten Claude employees at their desks, grouped by project on coloured mats, and five free desks behind them](assets/screenshots/office.png)

The full list is under [Features](#features), and more pictures are under
[Screenshots](#screenshots).

This is an unofficial project, not affiliated with or endorsed by Anthropic.
Claude is a trademark of Anthropic.

## Quick start

### What every system needs

- Node.js 22.12 or newer (Electron's package needs it; the tests run on Node 24).
- The `claude` command, logged in. If the app does not find it, see
  [Where the app looks for `claude`](#where-the-app-looks-for-claude).

Then follow the part for your system. When the window is open, press
`Ctrl+Shift+N` to start a session. The Work office needs one more step: see
[The Work office](#the-work-office).

### Linux

Also needs Python 3 (`python3`). Most systems already have it.

```bash
git clone https://github.com/FareedOsman152/claude-office-public.git
cd claude-office-public
npm install
npm start              # the first start downloads the Electron program
```

Optional: put the launcher `bin/claude-office` on your `PATH`. It needs the
Electron program, so run `npm start` once first (or `npx install-electron`).
Then, in the app's folder:

```bash
ln -s "$PWD/bin/claude-office" ~/.local/bin/claude-office
claude-office
```

### macOS

Not tried yet. Also needs Python 3 (`python3`). It comes with the Xcode Command
Line Tools. If you do not have them, install them first and wait until that is
done:

```bash
xcode-select --install
```

Then:

```bash
git clone https://github.com/FareedOsman152/claude-office-public.git
cd claude-office-public
npm install
npm start              # the first start downloads the Electron program
```

The shortcuts use `Ctrl` here too, not `Cmd` (see Features).

### Windows

Not tried yet. Needs no Python and no Git Bash. The terminal uses node-pty
(`@lydell/node-pty` 1.1.0), which comes with a ready-made program for Windows,
so nothing is compiled. In PowerShell:

```powershell
git clone https://github.com/FareedOsman152/claude-office-public.git
cd claude-office-public
npm install
npm start              # the first start downloads the Electron program
```

The app needs `claude.exe`; a `claude.cmd` alone is not enough.

### Start without the GPU

If the 3D office is slow, broken or missing, start the app with software
rendering.

Linux and macOS (with the Linux launcher: `OFFICE_SOFTWARE_GL=1 claude-office`):

```bash
OFFICE_SOFTWARE_GL=1 npm start
```

Windows PowerShell (it stays set until you close that PowerShell window):

```powershell
$env:OFFICE_SOFTWARE_GL = 1; npm start
```

More on this is under
[When the graphics card fails](#when-the-graphics-card-fails).

### Which systems were tried

| System | Status |
|---|---|
| Linux | Tried: the app is used here, and the tests run here |
| macOS | App not tried yet: nobody has run it on a Mac. The tests pass there (GitHub Actions, see Development) |
| Windows | App not tried yet: nobody has run it on Windows. `npm test` does not finish there yet (see [BUGS.md](BUGS.md)): in GitHub Actions every test that ran passed, also the ones that start a real terminal, but the last test files did not run. No test runs `main.js` there (those tests need `pty_helper.py`), so its Windows path is checked only by reading the code until someone runs the app |

## Screenshots

The projects sidebar: every session, grouped by project folder, with a search box.

![The office with the projects sidebar open on the left, listing four projects and their sessions](assets/screenshots/office-and-sessions.png)

An open session: the terminal on the left, the main Claude and its sub-agents on
the right.

![An open session with the terminal on the left and the Agents panel on the right, with a 3D orbit and a card for each agent](assets/screenshots/session-agents.png)

The Workflow tab: the presets, the steps, the check command and the main agent's
settings.

![The Workflow tab with the preset "Plan, build, review" chosen and its steps: plan, you approve, build, check, review](assets/screenshots/workflow.png)

The roles in a workflow: each has its own model, effort and access.

![Role cards for Planner, Programmer, Tester and Reviewer, with the labels Enforced, Default and Instruction](assets/screenshots/workflow-roles.png)

The New session window: a name, a role, a workflow and a working folder.

![The New session window with the name "Checkout page", the role Programmer and the folder ~/Projects/shop-api](assets/screenshots/new-session.png)

All pictures show the fake Claude used for tests (`tools/fake-claude.js`) and
made-up sessions.

## Features

- **New session** (`Ctrl+Shift+N`): pick a name, a role, a workflow and a
  folder. The workflow is **Normal Claude** unless you pick another one or
  the folder has a default; a workflow can add a check command such as
  `npm test`. A role text of your own can have at most 20,000 characters; a
  longer one is refused. The new
  Claude takes an empty desk. When all 15 are busy, the **oldest** session that is
  neither pinned nor important is freed (if all of them are, the oldest). Its
  conversation is still saved, so `claude --resume` can reopen it.
- **Click an employee** to open their session, or press `Alt+1` … `Alt+0` for
  desks 1 to 10 and `Ctrl+Alt+1` … `Ctrl+Alt+5` for desks 11 to 15.
  **← Office** (`Ctrl+Shift+O`) goes back.
- **Moving around the office**: drag to turn, all the way round. A wall is
  hidden while you look from behind it. Drag with the right or middle button (or
  `Shift` + drag) to move over the floor, or use the arrow keys or `W` `A` `S`
  `D` (the same places on every keyboard layout). The wheel zooms towards the
  pointer. **Reset view** (bottom right, or `Home`) goes back to the start view.
  What you look at always stays inside the room. These keys do nothing while you
  type, while a terminal or the New session window is open, or in the sidebar.
- **Changing an employee's place**: drag the grip **⠿** on the name tag. The desk
  moves with the employee; a drag from anywhere else turns the camera. A light
  mark on the floor shows where the desk will stand, and Escape cancels. The desk
  that stood there, busy or free, takes the old place; all others stay. The desk
  keeps its number and shortcut. A click on the grip opens the session, like the
  rest of the tag. From the first move on, the desks are no longer grouped
  automatically (see Project groups).
- **Pinning a desk to the front**: the pin button is on the name tag while the
  pointer is on it, and in the header of the open session. Pinned desks stand on
  the first places, from the front left, the earliest pinned first. They keep their
  number and shortcut. **Group by project** and moving other desks leave them
  there. The name tag shows a pin instead of the grip: a pinned desk cannot be
  dragged, and a desk dropped on its place goes back, with a message. Unpinned, it
  returns to its project group or to its saved place; if you moved another desk
  while it was pinned, it stays where it stands. The pin belongs to the desk:
  freeing the desk removes it.
- **Marking a session as important**: the star button, next to the pin button. The
  name tag gets a gold star, a gold ring and a glow; the desk does not move. The
  star belongs to the conversation: it stays when you free the desk, and is there
  again when you reopen it from the sidebar. After `/clear` or **Apply in new
  conversation** the star moves to the new conversation, and the one before loses
  it. The sidebar shows the star; the order there does not change.
- Copy / paste in the terminal: `Ctrl+Shift+C` / `Ctrl+Shift+V`.
- The shortcuts use `Ctrl` and `Alt` on every system, macOS too (there `Alt` is
  `Option`; `Cmd` is not used). Only Quit is `Cmd+Q` on macOS.
- **Agents panel** (right of the terminal, `Ctrl+Shift+A` to hide/show): the
  main Claude and every sub-agent it starts, each with an icon for what it is
  doing right now (thinking, reading, editing, running a command, searching,
  web, delegating, needs you…). The 3D orbit at the top shows the main Claude
  in the middle and its sub-agents circling it. Click a card for its full list
  of actions. In the office, a name tag shows how many sub-agents are working.
  If Claude writes something the panel does not know, it says **Format not
  recognised** (see Troubleshooting).
- **Workflow tab** (the **Workflow** button next to Agents, `Ctrl+Shift+W`, or
  the workflow chip in the session header): how this Claude works.
  - **Presets**: *Normal Claude* (the default: Claude as usual, only the
    rules), *Solo + check*, *Plan first*, *Build + review*,
    *Plan, build, review* and *Custom team*, plus your own templates.
    Right-click a template twice to remove it.
  - **Settings**: the check command, the main agent's model, effort and rules
    (the role texts are ready-made rules), and "plan first". There is also a
    card for each role (sub-agent) with its model, effort, access and
    instructions. Roles come from a library: planner, architect, programmer,
    reviewer, critic, tester, designer, security, researcher, docs. You can
    also add an empty card.
  - **Labels**: each setting says whether it is **Enforced** (a launch flag
    or tool list), a **Default** (Claude may pick another model or effort
    when it calls a role) or only an **Instruction** (text Claude reads).
  - **Used / not used**: each role card shows whether the role ran in this
    conversation and the model it really ran on.
  - **Apply**: applies the settings and restarts the session. Rules and
    "plan first" only reach a *new* conversation, because Claude Code keeps
    the rules a conversation started with. So a started conversation also
    offers **Apply in new conversation** (the old one stays saved) and
    **Paste rules as a message now**.
  - **Saving**: settings belong to the desk. **Default for new desks in
    <folder>** makes them the folder's default (kept per profile); on Normal
    Claude it removes the folder's default. **Save as
    template** keeps them for any folder (shared by both profiles). Nothing
    is written to your project.
- **Projects sidebar** (☰ button top-left, `Ctrl+Shift+S`): every Claude Code
  session on this machine, grouped by project folder, newest first, with a
  search box. Click a session to put it on a desk and resume it there; it
  runs in its own project folder. `+` next to a folder starts a new session in
  it. A **live** label means the session changed in the last 2 minutes (maybe
  open in a terminal), so it asks for a second click. Empty `/clear` stubs
  are hidden. It lists the sessions of the profile you are in. A desk holds
  one conversation: after `/clear` or **Apply in new conversation**, the one
  before is no longer marked on that desk, and a click opens it on another
  desk.
- The whole app is in dark mode.
- A ring running around the head (and the head spinning) = Claude is
  working. A yellow speech bubble with **!** next to the head, and a yellow
  **done** badge on the name tag = it replied or finished while you were not
  looking at that desk, even a short reply; both go away when you open the
  desk. The start screen of a session you just opened or restarted does not
  count: first you press Enter in it. A grey dot = not running; it resumes when
  you open it.
- **Project groups**: until you move a desk yourself, desks in the same folder
  stand side by side on one coloured floor mat with a thin rim in the group's
  colour. So each project shows as one block. There are 15 fixed places, three
  rows of five; only which desk stands on which place changes. The places run as a
  snake from the front: the front row left to right, the middle row right to left,
  the back row left to right. So the desks in use are the near ones. A group that
  does not fit in a row goes on in the row behind it, and a strip joins its mats.
  Groups are ordered by their lowest desk number. Pinned desks stand before the
  groups, on mats in their project's colour. Free desks stand last, on a
  neutral mat.
  - **After you move a desk**: every desk stays on its place. A new session stands
    where the free desk it takes stands, and freeing a desk moves nobody. Only pins
    are an exception: the desk on a pinned one's new place makes way. It comes back
    when the pinned one is unpinned or freed, unless you moved a desk meanwhile. Mats
    still have the project's colour: one for each part of a project that stands
    side by side in a row. Strips join parts in neighbouring rows where they
    overlap. **Group by project** (bottom right, above **Reset view**; shown only
    after a move; click twice) goes back to automatic grouping. Your places are
    saved, separately for Personal and Work.
  - **Label**: one for each project, a chip filled with the group's colour, with
    large dark bold text, above the name tag of the group's leftmost desk. When
    the group stands in more than one part, that is in the largest one (the front
    one of two equal parts). It shows the last part of the folder's path, `~` for
    the home folder, `parent/name` when two groups share a last part, and `· N`
    when the group has more than one desk. Hover it for the folder's path and
    the desks' names.
  - **Colour**: each folder gets one of 10 colours from a hash of its path.
    Two groups in one office never share a colour: when the colour is taken,
    the folder gets the next free one. With more than 10 groups in one office,
    5 spare colours are used too.
  - **Desk numbers**: a desk keeps its number when it moves, and with it its
    shortcut. The place does not tell the number, so each name tag shows it (1 to
    15). A thin bar at the top of the tag has the group's colour.
  - **Name tags**: a long name ends in "…". The tooltip has the full name, the
    folder, the status, the marks (Important, Pinned) and the shortcut. In a small
    window (less than 1250 px wide or 760 px high) the tags are smaller, and the
    role shows only while the pointer is on the desk. At the window's left edge the
    tag of an important session moves in a little, so its star stays visible.
  - **Moving**: when desks change places (you move, pin or unpin one, or a session is
    added or a desk is freed while they are grouped automatically), they glide there
    (450 ms).
    They jump instead at the first load, on a Personal / Work switch, while a
    terminal is open, and when the app draws without the graphics card.
- **Desktop notifications**, for every desk in both offices: "<name> finished"
  when Claude ends a turn, "<name> needs your input" for a question or a
  permission prompt, "<name>'s session ended" when claude exits by itself,
  "<name>'s session failed" when it exits with an error or a signal, and
  "<name> could not start". A stop the app makes (restart, freeing a desk,
  **Apply**, quit) gives none. "Finished" counts only after you pressed Enter in
  that run of the session. There is no note for the desk you are looking at (its
  terminal is open and the window has the focus). A desk has one note at a time:
  a newer one replaces it, and opening the desk closes it. Click a note to bring
  the window up and open the desk, in the other office if needed.
- **Personal / Work switch** (top right, in the sidebar, or `Ctrl+Shift+P`):
  two separate offices. Both run the same `claude`. Personal uses `~/.claude`, Work
  sets `CLAUDE_CONFIG_DIR=~/.claude-work`. Each has its own 15 desks and their places,
  employees, sessions sidebar and recent folders. Switching stops nothing: sessions
  in the other office keep running, and a dot on its button shows it (green = running,
  blinking = working, yellow = finished work is waiting).

## Install and run details

### Installing on each system

`npm install` puts the ready-made terminal program for your system into
`node_modules`. So do not install with `--omit=optional`, and do not copy
`node_modules` from one system to another: run `npm install` on each.

### The Work office

The Work office also needs `~/.claude-work`; on Windows that is
`%USERPROFILE%\.claude-work`. Create it by running Claude once with
`CLAUDE_CONFIG_DIR=~/.claude-work` (Windows PowerShell:
`$env:CLAUDE_CONFIG_DIR = "$HOME\.claude-work"; claude`; it stays set until you
close that PowerShell window, so a later plain `claude` there uses the Work
account too).

### Where the app looks for `claude`

The app looks in these places, in this order. The first one found is used
until the app is restarted. `OFFICE_CLAUDE_BIN` overrides all of them.

| System | Places |
|---|---|
| Linux, macOS | Each `PATH` folder, `~/.local/bin`, on macOS also `/opt/homebrew/bin` and `/usr/local/bin`, then `~/.nvm/versions/node/*/bin` (newest first). Last, it asks your login shell (`$SHELL`; without it zsh on macOS, bash on Linux) |
| Windows | `claude.exe` in each `PATH` folder, and npm's copy below each of them (`<folder>\node_modules\@anthropic-ai\claude-code\bin\claude.exe`), then `%USERPROFILE%\.local\bin\claude.exe`, then npm's copy below `%APPDATA%\npm`. A `claude.cmd` is never used: `cmd.exe` would read the signs `& \| % ^` in a role text as its own |

### What the launchers do

`npm start` works on every system, from the app's folder. It runs
`bin/start.js`, which adds `--no-sandbox` on Linux only. Arguments after
`npm start --` go on to Electron. The app's messages go to the terminal you
started it from.

`bin/claude-office` is for Linux only. Run it from the app's folder, or as
`claude-office` once it is on your `PATH`. It writes the messages to a log file
instead (see Troubleshooting). A "Claude Office" entry in the app menu can start
it too, but nothing in this repo creates that entry.

Both launchers start the app once more with software rendering when Electron dies
in its first 15 s (a crash, not a stop you asked for with Ctrl+C or a kill).

`bin/start.js` passes only SIGTERM (a `kill`) on to Electron. Ctrl+C and a closed
terminal reach Electron by themselves; a second copy would kill it in the middle
of its quit. So a SIGINT or SIGHUP sent to the launcher's pid alone does nothing.

### When the graphics card fails

If the GPU driver is broken (e.g. NVIDIA updated but not rebooted), the app
relaunches itself with software rendering. That would stop running sessions, so
when there are any it asks first (see Troubleshooting).

Some graphics drivers (seen with NVIDIA) reset now and then, and Chromium's
graphics process crashes with them. By default Chromium stops using the
graphics card after the 3rd such crash with less than 5 minutes between crashes,
and the 3D office stays gone until a restart. So the app turns that limit off
(Chromium's switch `disable-gpu-process-crash-limit`), unless it already draws in
software. If the graphics process crashes 5 times within 30 s, it is not a driver
reset but a loop: the app turns the limit back on, says so in the log, and the
usual fallback to software rendering works again. `graphics.js`
(`gpuCrashCounter()`) holds this rule. The driver resets themselves are not
fixed; their cause is not known.

## Troubleshooting

| Problem | What to do |
|---|---|
| Anything odd | Read the log. With `npm start` it is in the terminal you started the app from. On Linux, `bin/claude-office` writes it to `~/.local/state/claude-office.log`. It also has the page's errors (at most 50 per load) and warnings (at most 10) |
| The window went blank and came back | The page's process died, and the app loaded it again (at most 3 times a minute). Sessions keep running; the reason is in the log |
| The 3D view goes dark for a second | The graphics process crashed and restarted. It comes back by itself, and sessions are not affected |
| A message says the 3D office is hidden | It crashed several times in a row. Sessions keep running; restart the app when they are idle. Crashes from driver resets no longer cause this; a fast loop (5 crashes within 30 s, the log says so) still can |
| A window says "The 3D office cannot be drawn" | **Try again** loads the office again, and the sessions keep running. **Restart without the graphics card** stops the sessions and starts the app with slower drawing; open each desk to resume it. Escape only closes the message: the sessions keep running, but the office stays missing |
| 3D is slow or broken | Start without the GPU (see Quick start) |
| "Could not find the `claude` command" | Install Claude Code, or add it to `PATH`. The places are listed under "Where the app looks for `claude`". On Windows it needs `claude.exe`; a `claude.cmd` alone is not used |
| "Could not start the session: …" | The message gives the reason: Python 3 is missing (Linux, macOS), the terminal module or the `claude` program is missing (Windows), the folder is missing or may not be opened, the role text is too long, or the name, folder or role text has a NUL character (remove it). Nothing was lost. Fix it, then press Enter in the terminal to try again |
| macOS: "python3 was not found" | Install the Xcode Command Line Tools (`xcode-select --install`), then press Enter in the terminal |
| Windows: "the terminal module is not installed" | Run `npm install` in the app's folder, without `--omit=optional`, then press Enter in the terminal. Do not copy `node_modules` from another system |
| Windows: "the claude program was not found" | `claude` was found when the app started, but it is no longer there (it was moved or removed). Restart the app |
| Windows: "its role text is too long" with a long workflow | Windows allows at most 32,766 characters for the whole command line, and the path of `claude`, the role text, the workflow steps, the roles and the hook settings all go on it. A longer one is refused before anything starts. The Workflow tab does not check this limit yet (see BUGS.md). Shorten the texts in the Workflow tab |
| At start: "The saved desks could not be read" | `state.json` is broken, so the office starts empty. The old file is kept next to it as `state.json.broken-<time>` (UTC). Conversations are not affected: open them from the sidebar |
| At start: "The saved desks are from a newer version" | This version uses what it can read. The file is kept as `state.json.v<N>-<time>` |
| At start: "No copy of the file could be made" | The app saves nothing while it runs, so the file stays as it is. Fix the cause (e.g. a full disk or the file's permissions), then restart the app |
| The agents panel says "Format not recognised" | Claude Code writes its session log in a new way, often after an update. Nothing is lost and the session works as before, but the panel may be incomplete. Update Claude Office; if the message stays, report the names it shows in brackets |
| A session stopped | Open the desk and press Enter. It resumes the conversation |
| No desktop notifications appear | The desktop needs a notification service (most desktops have one; a bare window manager may not). There is none for the desk you are looking at. Notes for permission prompts also need a Claude Code that supports `--settings` with hooks; "finished", questions, ended and failed work without it |

Closing the app stops its sessions. While any session runs (in either profile),
closing the window or quitting (Ctrl+Q, Cmd+Q on macOS, or the menu) first asks
"Quit Claude Office?" and says how many sessions are running and how many are
working now.
**Cancel** (or Escape) keeps the app and its sessions; **Quit** stops them. With
no session running the app closes at once. The conversations stay saved and
resume when you open the desk again.

## Development

Changes are made on a branch (`feature/…`, `fix/…`, `docs/…`), never directly on
`main`. Use a worktree to keep the app you are running untouched:

    git worktree add -b fix/something ../claude-office-something main
    cd ../claude-office-something && npm install && npx install-electron

`npm test` runs the type check, then the tests. Run `npm install` first, also
after an update: the type check needs the dev packages `typescript`,
`@types/node` and `@types/three`. The app itself does not use them.

- **Type check** (`npm run typecheck` runs it alone): TypeScript reads the plain
  JavaScript and its JSDoc types. It builds nothing.
- **Tests** (Node's built-in `node --test`): they use temp folders, never your real
  sessions or `HOME`, and never start `claude`. Transcript fixtures are in
  `test/fixtures/`. The `main.js` tests (`test/main*.test.js`) run the real
  `main.js` with a stand-in for Electron (`test/main-harness.js`) and for `claude`
  (`test/stand-in-claude.js`, in the real `pty_helper.py`). Electron itself is
  not started.
- **Three systems:** GitHub Actions (`.github/workflows/test.yml`) runs `npm ci`
  and `npm test` on Ubuntu, macOS and Windows (Node 24) for each push and pull
  request, with a limit of 15 minutes per system. It is the only place where the
  code is checked on macOS and Windows. `npm test` passes on Linux and macOS; on
  Windows it does not finish yet (see [BUGS.md](BUGS.md)).
  `.gitattributes` keeps LF line endings in every checkout, Windows too. Some
  tests cannot run everywhere and are skipped there:
  - Windows: each file that needs `pty_helper.py` (`test/main*.test.js`,
    `test/pty-helper.test.js`, `test/pty-input.test.js`) reports one skipped
    test (`unixOnly()` in `test/helpers.js`). `test/start.test.js` is skipped
    too (its stand-in for Electron is a script), and so are the `sh` hook test
    and a few `launch.js` tests that need Unix.
  - macOS: the tests that read `/proc` (`NEEDS_PROC`), and the test for a
    missing `claude` when `claude` is installed with Homebrew.
  - Not Linux: the `E2BIG` tests, which need Linux's limit of 128 KiB for one
    argument (`NEEDS_LINUX_ARG_LIMIT`).

  `test/pty.test.js` runs the real node-pty on every system; on Windows that is
  the real ConPTY check. The hook commands run for real in `sh`, and in
  `powershell` and `pwsh` where they are installed.

Known bugs, open and fixed, are in [BUGS.md](BUGS.md).

[CLAUDE.md](CLAUDE.md) has the code rules and how to test with a fake Claude.

## How it works

A longer walk-through (process model, data flows, design choices and a code
quality review) is in [ARCHITECTURE.md](ARCHITECTURE.md).

| Piece | File |
|---|---|
| Window, desks, saved state (`state.json` in the app's data folder: `~/.config/Claude Office` on Linux, `~/Library/Application Support/Claude Office` on macOS, `%APPDATA%\Claude Office` on Windows) | `main.js` |
| Saved state shape (`"version": 1`), reading `state.json`, updating older files, keeping a copy of one it cannot use, finding a desk by id, a desk's conversation (`conversationOf()`) | `state.js` |
| Which desk, colour and workflow a new session gets, and placing it; pinning a desk and marking it as important (`markDesk()`) | `desks.js` |
| New or resumed conversation, launch flags, `claude`'s environment, why a start failed | `launch.js` |
| What to do when the page gets no 3D: restart, or ask first; Chromium's GPU crash limit and when it comes back (`gpuCrashCounter()`) | `graphics.js` |
| What differs between Linux, macOS and Windows: where `claude` may be, `PATH`, the login shell, Electron's flags | `platform.js` |
| Starting a session's terminal: `pty_helper.py` on Linux and macOS, node-pty (ConPTY) on Windows, made to look the same to `main.js` | `pty.js` |
| Real terminal for each session on Linux and macOS (Python stdlib PTY, no compiler needed; keystrokes wait until the terminal takes them) | `pty_helper.py` |
| Launchers: `npm start` on every system; the Linux one that also keeps a log file | `bin/start.js`, `bin/claude-office` |
| Page start, session panel, name tags, Personal / Work switch, shortcuts | `renderer/app.js` |
| 3D office (three.js): room, desks, project mats and labels, desks gliding to new places, moving a desk by hand, presses on the pin and star buttons of a name tag, camera, clicks, render loop | `renderer/scene.js` |
| Which desk stands where: pinned, grouped by folder or moved by hand; group colours and label names | `renderer/office-layout.js` |
| The pin and the star: icons, tooltips, the buttons on a name tag | `renderer/marks.js` |
| Rules of the camera: staying in the room, moving with the keys, flights, the view to go back to | `renderer/camera-moves.js` |
| Shortcuts that open a desk by its number | `renderer/desk-keys.js` |
| Terminals (xterm.js), one per session | `renderer/terminals.js` |
| New session window | `renderer/new-session.js` |
| State the parts of the page share, when the "done" badge shows | `renderer/ui-state.js` |
| Bringing 3D back after a graphics crash | `renderer/gl-recovery.js` |
| Claude spark shape (heads, logo, icon) | `renderer/spark.js` |
| Reading Claude's session logs → who is doing what | `agents.js` |
| Desktop notifications: when a desk gets one and its words, the Claude Code hook for permission prompts | `notify.js` |
| All sessions grouped by project (sidebar data) | `sessions.js` |
| Projects sidebar | `renderer/sessions-view.js` |
| Agents panel (cards, icons, 3D orbit) | `renderer/agents-view.js` |
| Workflow presets, role library, launch flags (shared by both sides) | `workflows.js` |
| Workflow tab | `renderer/workflow-view.js` |
| Small text helpers: escaping, shortening, times, `~` paths (shared by both sides) | `shared.js` |
| Types of the desks, the saved state, workflows and IPC (for the type check only) | `types.js` |
| Settings of the type check, and the page's globals | `jsconfig.json`, `globals.d.ts` |
| Automated tests (`npm test`) and transcript fixtures | `test/` |
| Running the real `main.js` in tests: stand-ins for Electron and for `claude` | `test/main-harness.js`, `test/stand-in-claude.js` |
| Tests of `main.js`: sessions, one `claude` per conversation, failures, reopening after `/clear` or **Apply in new conversation**, the question before quitting | `test/main.test.js`, `test/main-one-process.test.js`, `test/main-failures.test.js`, `test/main-reopen.test.js`, `test/main-quit.test.js` |
| Tests of large input in `pty_helper.py`, and of the Workflow tab's Apply | `test/pty-input.test.js`, `test/workflow-view.test.js` |
| Tests of desktop notifications: the rules and words, and in `main.js` | `test/notify.test.js`, `test/main-notify.test.js` |
| Tests of the desk layout: places, desks moved by hand, pinned desks, groups, mats, colours, label names | `test/office-layout.test.js` |
| Tests of the pin and star buttons | `test/marks.test.js` |
| Tests of the camera rules, and of the desk shortcuts | `test/camera-moves.test.js`, `test/desk-keys.test.js` |
| Tests of the system differences, of the terminal (the real node-pty too) and of `npm start` | `test/platform.test.js`, `test/pty.test.js`, `test/start.test.js` |
| The tests on Linux, macOS and Windows (GitHub Actions); LF line endings in every checkout | `.github/workflows/test.yml`, `.gitattributes` |

The agents panel reads files Claude Code already writes, nothing is configured
inside Claude for it: `~/.claude/projects/<folder>/<session>.jsonl` (or the same under
`~/.claude-work` for the work profile) for the main
agent and `<session>/subagents/agent-*.jsonl` (+ `.meta.json`) for sub-agents.
After `/clear` it follows the new session file (it names the old one in a
`derived-from` record). Record types the panel knows but does not show are listed
in `QUIET_TYPES` in `agents.js`; any other unknown type shows the "Format not
recognised" line while the session runs.

Each desk has its own UUID. The first launch runs
`claude --session-id <uuid> --name <name>`; later launches run
`claude --resume <uuid>` (`resumeId` when the desk was opened from the sidebar,
continued after `/clear` or moved to a new conversation). The conversation after
`/clear` also gets the desk's role and workflow in the app's memo, and the star
moves to it. The role is added with `--append-system-prompt`.

A desk with a workflow also gets these flags on every launch, because
`--resume` keeps none of them: `--model`, `--effort`, `--agents '<json>'` (one
entry per role) and the workflow steps added to `--append-system-prompt`.
`--permission-mode plan` is added only when a new conversation starts. A desk
on Normal Claude (the default, and every older desk) gets none of these. The app
remembers each conversation's role, workflow and star, so a conversation reopened
from the sidebar gets them back.

Every launch, on any workflow, also gets `--settings '<json>'` with one Claude
Code Notification hook (matcher `permission_prompt|elicitation_dialog`), for the
"needs your input" note on a permission prompt or an MCP question. Claude Code
adds it to your own settings; nothing is written to Claude's settings files. The
app sets `OFFICE_NOTIFY_FILE` for each start to `notify/<desk id>.jsonl` in the
app's data folder (on Linux `~/.config/Claude Office/notify/<desk id>.jsonl`),
emptied at each start of that desk; the hook appends Claude Code's JSON to it
and the app watches the folder.
A `claude` started outside the app has no such variable, so the hook does
nothing there. On Windows the hook is a PowerShell command
(`shell: "powershell"`), so Git Bash is not needed. "Finished" and
AskUserQuestion questions come from the session log, like the agents panel.

Testing hooks (env vars): `OFFICE_USER_DATA` (separate state dir),
`OFFICE_SCREENSHOT` (+`_DELAY`), `OFFICE_OPEN_SLOT`, `OFFICE_TEST_JS`,
`OFFICE_CLAUDE_BIN` (run another program instead of `claude`, e.g.
`tools/fake-claude.js`, which writes a fake session log with four sub-agents; a
`.js` script works only on Linux and macOS, because ConPTY on Windows starts only
real programs;
set `FAKE_CLAUDE_ARGS=<file>` to log the arguments of each launch).

## License

MIT, see [LICENSE](LICENSE).
