// Desktop notifications: which change on a desk is worth telling you about,
// and in what words. Pure, without Electron: main.js shows them
// (notifyDesk()), test/notify.test.js runs these.
//
// What a desk tells (Note.kind):
// - 'done'    Claude ended its turn (the transcript: working -> idle).
// - 'ask'     Claude asks you a question (AskUserQuestion: working -> ask), or
//             Claude Code shows a permission prompt (its Notification hook).
// - 'ended'   The session's claude left by itself with code 0.
// - 'failed'  It left with another code or a signal, or could not start.
// A stop the app made (restart, free desk, Apply, quit) tells nothing.

/** @typedef {import('./types.js').Note} Note */

const { short } = require('./shared');
const { isWindows } = require('./platform');

// Claude Code runs this hook when it shows a notification of its own. Only the
// kinds that wait for you: a permission prompt or a question from an MCP
// server (elicitation). Its idle reminder ("waiting for your input", after 60 s)
// would repeat the 'done' note. The hook appends Claude Code's JSON (one line)
// to $OFFICE_NOTIFY_FILE, which main.js sets for each start; when it is not
// set (a claude started outside the app) it does nothing.
const HOOK_COMMAND = '[ -n "$OFFICE_NOTIFY_FILE" ] && { cat; echo; } >> "$OFFICE_NOTIFY_FILE"; exit 0';
// The same for Windows, in PowerShell, which every Windows has (Git Bash is
// optional there). It copies the bytes as they are, so the text stays UTF-8,
// and lets the app read the file while it writes. A file it cannot open
// (its folder is gone) is skipped without a word, as in sh. It works in
// Windows PowerShell 5.1 and in PowerShell 7 (pwsh).
const HOOK_COMMAND_WINDOWS = '$f = $null; if ($env:OFFICE_NOTIFY_FILE) { try { ' +
  "$f = [IO.File]::Open($env:OFFICE_NOTIFY_FILE, 'Append', 'Write', 'ReadWrite'); " +
  '[Console]::OpenStandardInput().CopyTo($f); $f.WriteByte(10) } catch {} finally { if ($f) { $f.Close() } } }; exit 0';
const HOOK_MATCHER = 'permission_prompt|elicitation_dialog';

// The value of `claude --settings`: only this hook. Claude Code adds it to the
// user's own settings and hooks; nothing is written to a settings file.
// On Windows the hook names its shell: without that Claude Code picks Git
// Bash or PowerShell by what is installed, and one command cannot suit both.
/** @param {NodeJS.Platform} [platform] */
function hookSettings(platform = process.platform) {
  const hook = isWindows(platform)
    ? { type: 'command', shell: 'powershell', command: HOOK_COMMAND_WINDOWS }
    : { type: 'command', command: HOOK_COMMAND };
  return JSON.stringify({ hooks: { Notification: [{ matcher: HOOK_MATCHER, hooks: [hook] }] } });
}

// Did the page's input end a prompt? Enter (\r), but not a line break inside
// a bracketed paste (the same rule as inputSent() in renderer/ui-state.js).
/** @param {unknown} data */
function typedEnter(data) {
  return typeof data === 'string' && data.replace(/\x1b\[200~[\s\S]*?\x1b\[201~/g, '').includes('\r');
}

// A change of the main agent's status in the transcript. `prompted`: you
// pressed Enter in this run of the session. Until then its transcript is the
// old conversation being read, not work you asked for.
/**
 * @param {string} name The desk's name.
 * @param {string | undefined} before The status in the last snapshot.
 * @param {import('./types.js').PublicAgent | undefined} now
 * @param {boolean} prompted
 * @returns {Note | null}
 */
function turnNote(name, before, now, prompted) {
  if (!prompted || before !== 'working' || !now) return null;
  if (now.status === 'idle') return { kind: 'done', title: `${name} finished`, body: 'Claude is waiting for your next message.' };
  if (now.status === 'ask') {
    return { kind: 'ask', title: `${name} needs your input`, body: short(now.current?.detail || 'Claude asks you a question.', 200) };
  }
  return null;
}

// Lines the hook appended (HOOK_COMMAND): one note for the newest one that
// waits for you. Lines that are not JSON or of another kind are skipped.
/** @param {string} name @param {string} text @returns {Note | null} */
function hookNote(name, text) {
  /** @type {Note | null} */
  let note = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec || typeof rec !== 'object') continue;
    const type = typeof rec.notification_type === 'string' ? rec.notification_type : '';
    const message = typeof rec.message === 'string' ? rec.message : '';
    // Older Claude Code versions send no notification_type: their idle
    // reminder says it waits for your input.
    if (type ? !HOOK_MATCHER.split('|').includes(type) : !message || /waiting for your input/i.test(message)) continue;
    note = { kind: 'ask', title: `${name} needs your input`, body: short(message || 'Claude is waiting for you.', 200) };
  }
  return note;
}

// The session's claude left. `stopped`: the app stopped it.
/** @param {string} name @param {number | null} code @param {boolean} stopped @param {NodeJS.Platform} [platform] @returns {Note | null} */
function exitNote(name, code, stopped, platform = process.platform) {
  if (stopped) return null;
  if (code === 0) return { kind: 'ended', title: `${name}'s session ended`, body: 'Open the desk and press Enter to resume it.' };
  // pty_helper.py passes a signal death of claude on as 256 - signal (SIGKILL: 247).
  // Windows has no signals: there a code is only a code, however large, and
  // null means node-pty did not learn it (pty.js).
  const win = isWindows(platform);
  const why = code === null ? (win ? 'Its exit code is not known.' : 'It was stopped by a signal.')
    : code > 192 && !win ? `It was stopped by signal ${256 - code}.` : `It stopped with exit code ${code}.`;
  return { kind: 'failed', title: `${name}'s session failed`, body: `${why} Open the desk and press Enter to resume it.` };
}

// The session could not start (Launch.startError() gives the reason).
/** @param {string} name @param {string} error @returns {Note} */
function startNote(name, error) {
  return { kind: 'failed', title: `${name} could not start`, body: short(error, 200) };
}

// Show a note for this desk? Not while you look at it: the window has the
// focus and its terminal is open.
/** @param {{ focused: boolean, viewing: string | null, deskId: string }} o */
function shouldShow({ focused, viewing, deskId }) {
  return !(focused && viewing === deskId);
}

module.exports = { hookSettings, typedEnter, turnNote, hookNote, exitNote, startNote, shouldShow, HOOK_COMMAND, HOOK_COMMAND_WINDOWS };
