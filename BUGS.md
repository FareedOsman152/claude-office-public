# Known bugs

First what is still open, then what was fixed. The numbered bugs were found while
writing the automated tests and are all fixed. The numbers are only names and
never change, because tests and code comments refer to them.

## Open

### Small bugs

None of these loses a conversation. All were checked in the code, most of them
also with Node.

- **Session list, long search for the folder:** `findCwd()` in `sessions.js` reads
  the first 2 MB of a log. A line that ends exactly there, with only its newline
  outside, is whole but is dropped. If the folder is named only in that line, the
  session is listed under the encoded folder name.
- **Model of a sub-agent:** `pollSubagents()` in `agents.js` takes `model` from
  `.meta.json` without checking that it is a text. Another value would show as e.g.
  "[object Object]" on a role card in the Workflow tab.
- **Colour of a desk:** `renderTag()` in `renderer/app.js` puts `d.color` into a
  `style` attribute without `esc()`. `state.js` only checks that it is a text that
  is not empty. Needs a `state.json` edited by hand.
- **A desk that is a number or a text:** `state.js` takes such an entry in
  `state.json` as a desk. The place then looks taken, but it has no id, so it cannot
  be opened or freed. Needs an edit by hand.
- **Emoji made of several characters:** a limit in `normalize()` (`workflows.js`)
  never leaves half a character, but it can cut a joined emoji: a family of three
  becomes a family of two.
- **Shortened titles and labels:** `short()` in `shared.js` still cuts by UTF-16
  units, so an emoji at the limit can become a broken sign before the "…".
- **Saving a template while switching desks:** `saveTemplate()` in
  `renderer/workflow-view.js` reads the shared `deskId` state again after it
  waits, like `apply()` did before its fix. Opening another desk while a template
  is saved can put the template's name on that desk's unsaved draft. Found in the
  code, not tried.
- **`claude` moved while the app runs:** `main.js` keeps the path of `claude`
  (`claudeBin`) once it has found it. If `claude` is later moved or removed, a
  start fails until the app is restarted. (When it was never found, the app looks
  again at the next start.)

### Windows

The first one was seen in GitHub Actions. The others were found in the code and in
node-pty's code. Not tried: the app has not run on Windows yet.

- **`npm test` does not end:** in the first run on Windows (2026-12-22) every test
  that ran passed (322 passed, 0 failed, 11 skipped because they need Unix), also
  the two that start a real terminal through node-pty (ConPTY). But the process of
  `test/pty.test.js` did not exit after its tests, and the job was stopped at its
  limit of 15 minutes. So the test files after it did not run there: `sessions`,
  `shared`, `start`, `state`, `ui-state`, `workflow-view` and `workflows`.
  Something of node-pty keeps the process alive after a terminal has ended; the
  cause is not known yet. In the app it may mean that something of each ended
  session stays behind until the app is closed. That is not confirmed.
- **Long workflow:** Windows allows at most 32,766 characters for the whole
  command line, and the path of `claude`, the role text, the lead text and the
  `--agents` and `--settings` JSON all go on it. `pty.js` refuses a longer one
  before anything starts (`E2BIG`: the terminal says "its role text is too
  long"). But `problems()` in `workflows.js` checks only Linux's limit for one
  argument (128 KB), so the Workflow tab can accept a workflow that Windows then
  refuses at the start.
- **Two spellings of one folder:** Windows does not care about the case of a
  path, but the office does. `C:\Proj` and `c:\proj` are two folders in the
  office groups and in the folder defaults of the Workflow tab.
- **Stop or resize before the first output:** node-pty's `kill()` and `resize()`
  on Windows take effect only after ConPTY's first output. A stop or a resize in
  the first moment of a session waits until `claude` prints something.

### Left as it is

- When one of three agents returns, "Waiting for 2 agents" keeps the time of the
  earlier label. This looks intended. A test in `test/agents.test.js` pins it.
- Calls cut off by an interrupt stay `done: false` in the history. Nothing on the
  screen uses that field.
- A `/clear` file that is already there when the watcher first looks is not
  followed. This is intended: the desk may have been opened on the older
  conversation from the sidebar.
- In a full office, reopening the conversation from before a `/clear` keeps the
  desk it came from only while that desk's `claude` runs, or when it was that
  desk's first conversation. A desk opened from the sidebar whose `claude` has
  since exited is not recognised and can be replaced. No running `claude` is
  stopped then, and the conversation on it stays saved.

### Not known: resuming right after `/clear`

After `/clear` and then quitting before you type anything, the desk points to the
new conversation file. That file may hold nothing to resume. Whether the real
`claude --resume` accepts it was not tested, because that needs a real session. If
it does not, the older conversation is still in the sidebar and opens on
another desk.

### To decide: should an idle office redraw on every frame?

With a GPU, the office redraws on every frame as long as one desk is taken, also
when every session is stopped. In `createRenderLoop()` (`renderer/scene.js`),
`ambient` is true whenever there is an employee (`!SOFT && desks.some(…)`), and
`AMBIENT_MS` is 0. Nothing is drawn while a terminal is open. Without a GPU an idle
office stays still.

It may be intended: employees "breathe" when idle. But it goes against "light on
CPU when idle" in CLAUDE.md and the comment "Idle office = ~0% CPU" in the code. To
decide: keep the animation, slow it down, or stop it when idle.

## Fixed

Each branch starts where the one before it ended. "App check" means that
`npm test` does not cover it: it can only be seen in the running app.

The branch names and commit hashes below are from the original, private
repository. They are not in this one.

### Numbered bugs

| No. | What was wrong | Branch, commit | Test |
|---|---|---|---|
| 1 | A terminal helper that could not start left the desk "running" with an empty terminal | `fix/terminal-start-errors` 135b9da | `launch.test.js`: "a missing program…", "a folder that may not be entered…", and the messages |
| 2 | A broken `state.json` was replaced without a warning | `fix/broken-state-file` 1f17015 | `state.test.js`: `stateProblem()`, `keepCopy()`, `stateNotice()` |
| 3 | A very long custom role made a desk that could never start | `fix/long-custom-role` d1fe9bc | `workflows.test.js`: "20,000 characters: the one limit…", "one character more is refused…" |
| 4 | One odd record in a session log hid the records after it | `fix/odd-transcript-records` 06bb473 | `agents.test.js`: "odd records are counted and skipped…", "odd blocks are skipped…", "an odd record in a sub-agent log…" |
| 5 | A team role named "constructor" broke the agents panel and the Workflow tab | `fix/inherited-keys` 3378e13 | `workflows.test.js`: "inherited object keys as role key or model"; `agents.test.js`: "agent types that exist on every object…". Workflow tab: app check |
| 6 | An unknown access value could give a role every tool | `fix/inherited-keys` 525706b | `workflows.test.js`: "inherited object keys as access become the normal access…" |
| 7 | The preset "constructor" was accepted, and a session was stopped for a desk that was never made | `fix/inherited-keys` c238881 | `workflows.test.js`: "inherited object keys as preset are unknown presets"; `desks.test.js`: "an inherited key as preset is an unknown choice". That nothing is stopped: app check |
| 8 | `"active": "constructor"` in `state.json` was accepted | `fix/inherited-keys` 02fcc9c | `state.test.js`: "an inherited key as active profile falls back to personal" |
| 9 | A prompt that came after an IDE tag was not noticed | `fix/ide-tag-prompt` 2e4efe2 | `agents.test.js`: "a prompt after an IDE tag in the same message is noticed…" |
| 10 | A finished sub-agent could be relabelled "Stopped" | `fix/finished-label` 46419fc | `agents.test.js`: "agent-a4: a handback is a hard finish…" |
| 11 | A lost graphics driver could end every session | `fix/graphics-loss-keeps-sessions` 97f9423 | `graphics.test.js`. The dialog and the restart: app check |
| 12 | One odd record hid a conversation from the sidebar | `fix/odd-transcript-records` 5ac1181 | `sessions.test.js`: "odd blocks before the first prompt are skipped…" |

### Smaller ones

| What was wrong | Branch, commit | Test |
|---|---|---|
| Too many open files: a failed start left the desk "running" | `fix/terminal-start-no-pipes` 4a6f78c | `launch.test.js`: "EMFILE: no pipes…" |
| A `state.json` from a newer version was overwritten without a copy | `fix/broken-state-file` 435ae2e | `state.test.js`: `stateProblem()`, `stateNotice()` |
| A whole line at the edge of the part that is read of a big log was dropped | `fix/log-window-edges` 7660a97, 580070c | `agents.test.js`: "above 4 MB, a line that starts exactly at the window edge is kept"; `sessions.test.js`: "a whole line at a window edge is read…" |
| `/clear`, then closing within about 2 seconds: the desk resumed the older conversation | `fix/clear-before-close` c43d052 | `agents.test.js`: "a session that ends looks for a /clear file at once", "checkClear() looks at once…". At quit: app check |
| A model, folder or title from a log was used although it was not a text | `fix/unchecked-log-texts` 6cb4ce3 | `agents.test.js`: "a model that is not a text is ignored…"; `sessions.test.js`: "a cwd or a title that is not a text is ignored…" |
| An icon could be drawn as "undefined" for a name like "constructor" | `fix/inherited-keys` 7549713 | `agents.test.js`: "a category that exists on every object gets the tool icon" |
| The limit of 12 roles counted duplicates | `fix/workflow-limits` fd17109 | `workflows.test.js`: "at most 12 roles are kept…" |
| A workflow text could be cut in the middle of an emoji | `fix/workflow-limits` 2d9e777 | `workflows.test.js`: "an emoji at the edge of a limit is dropped whole…" |
| A list was accepted as `projectDefaults` or `memo` | `fix/workflow-limits` bbb8d48 | `state.test.js`: "bad profile fields fall back to their defaults" |
| A free desk kept the tooltip of the session that was there | `fix/small-page-bugs` eca7018 | App check |
| Browse turned `~foo` into `/home/mefoo` | `fix/small-page-bugs` 7ca26f7, `fix/review-findings` 59f8dce | `shared.test.js`: "~foo" stays as it is |
| A saved desk without a name or colour broke its screen or had a white employee | `fix/small-page-bugs` 373c6ce | `state.test.js`: "no name, or a name that is not text…", "no colour gets one from the palette…" |
| `main.js` used values of the wrong type or size from the page | `fix/small-page-bugs` f6489e9 | `launch.test.js`: the `termSize()` tests. The rest: app check |
| The "done" badge showed for the start screen of a session, or for the old turn that a restart ended | `fix/done-badge-at-start` 624ed38, ec69cd5; `fix/review-findings` 6ed1277 | `ui-state.test.js`. After Restart and after a workflow restart: app check |
| Left over: an unused `THREE.Clock` with a warning in the console, and `setTemplates()` | `fix/small-page-bugs` c0956aa, 172be60 | App check |
| Going from desk to desk (`Alt+number` or a notification) and then back to the office left the camera at a close-up of the first desk. The camera could only turn and zoom, so you could not move away from it | `feature/free-camera` | `camera-moves.test.js`: "desk to desk: still your office view…". The camera in the office: app check |
| Without a graphics card (and with one when the office has no employees), a zoom with the wheel was not drawn until something else redrew the office: the wheel handler of `OrbitControls` updates the camera itself, so the render loop saw no change. Now its `change` event calls `markDirty()`. Measured only on `feature/free-camera` | `feature/free-camera` | App check |

### Review of 2026-12-17

All on `fix/session-review-findings`. The same branch added the first tests of
`main.js` (3a1aca5: `test/main-harness.js`, `test/stand-in-claude.js`,
`main.test.js`), and fixed two of those tests that failed by chance (9ea2a96: the
stand-in is in raw mode before it logs its start; 8b99b01: `EPIPE` is expected when
the helper leaves with input unread).

| What was wrong | Branch, commit | Test |
|---|---|---|
| Claude Code 2.1.350 writes `call-started`; the agents panel said "Format not recognised" | `fix/session-review-findings` ac2a77d | `agents.test.js`: "known shapes give null", the `drift/known-types.jsonl` test |
| Two `claude` could run on one conversation: a start right after a stop (two quick restarts, free and reopen, a replaced desk) did not wait for the old one to leave | `fix/session-review-findings` 625ac9a | `main-one-process.test.js` (all 10 tests) |
| A large paste while `claude` printed froze the session for good | `fix/session-review-findings` da4a63c | `pty-input.test.js`: "a large paste while the program is busy printing…", "closing stdin hangs up at once…" and the rest of the file |
| A save that failed (full disk) rejected a start whose `claude` already ran, and the page was not told | `fix/session-review-findings` 03ff3fa | `main-failures.test.js`: "a start is still answered and the page told…" |
| Page errors left no trace in the log; a page whose process died stayed blank; after a page load the terminals stayed empty | `fix/session-review-findings` dce8c70, 9939d56, 54d02fb | `main-failures.test.js`: "its errors go to the log…", "when its process dies the page is loaded again…", "a page process that dies while the app quits…", "after a page load the first resize…", "a restart that waited across a page load…", "a resize right after the redraw one…". In Electron: app check |
| "Apply and restart" could restart another desk when you switched desks while it waited | `fix/session-review-findings` 60f7cf9 | `workflow-view.test.js` |
| After `/clear` or "Apply in new conversation", the conversation before it could not be reopened from the sidebar | `fix/session-review-findings` c949a30, 29756c1 | `main-reopen.test.js`; `desks.test.js`: "all desks taken: a desk to keep is passed over…"; `state.test.js`: "a desk holds its resumeId once it has one…" |
| The conversation after `/clear` was not in the memo, so a reopen lost its role and workflow | `fix/session-review-findings` 70089fb | `main.test.js`: "the conversation after /clear keeps the desk's role and workflow…" |

### GPU crashes

| What was wrong | Branch, commit | Test |
|---|---|---|
| After a few graphics driver resets the 3D office stayed gone until a restart, while the sessions ran on. Cause: Chromium's GPU crash limit (3 crashes with less than 5 minutes between them). The app now turns the limit off, and back on after 5 crashes within 30 s. The driver resets themselves are not fixed; their cause is not known | `fix/office-back-after-gpu-crashes` 4f103f7 | `graphics.test.js`: the `gpuCrashCounter()` tests; `main-failures.test.js`: "Chromium's crash limit is off from the start…", "already drawing in software…", "driver resets as they really came…", "a fast loop of crashes brings the limit back…", "other processes and clean exits do not count", "GPU processes that end while the app quits…". On the real NVIDIA driver: app check |
