// State that the parts of the page share (app.js, scene.js, terminals.js,
// new-session.js). One object, so it is clear what is shared; a value that
// only one part uses lives inside that part instead.
/** @type {import('../types.js').UiState} */
export const ui = {
  currentSlot: null,   // the desk (slot) whose terminal is open, else null
  hoverSlot: null,     // the desk under the pointer, else null
  profiles: [],        // [{ key, label, cmd, dir, active, desks: [{ id, running }] }]
  workflowOpen: false, // the Workflow tab is open (in place of the agents panel)
  agentsOpen: false,   // the agents panel is shown; app.js reads localStorage at start
  homeDir: '',         // the user's home folder, shown as "~"
  recentDirs: [],      // recent working folders of the active profile, newest first
  dirty: true,         // something changed: draw the office in the next frame
  activity: new Map(), // desk id -> { last, burstStart, wasWorking, noPrompt }: terminal output
  attention: new Set(), // desk ids that finished work while you were away
  windowsPty: null,    // from office:init, on Windows only: for xterm.js (terminals.js)
};

// The office draws on demand: call this after a visual change.
export function markDirty() { ui.dirty = true; }

export const activeProfile = () => ui.profiles.find((p) => p.active);

// Did this desk's terminal print something in the last 1.4 s?
/** @param {string} id */
export function isWorking(id) {
  const a = ui.activity.get(id);
  return !!a && performance.now() - a.last < 1400;
}

/** @typedef {import('../types.js').TermActivity} TermActivity */

// The "done" badge from terminal output. Pure: `now` is passed in, so
// test/ui-state.test.js can run them with made-up times.

// A desk's terminal printed something at `now`. Returns the entry for
// ui.activity (`a` itself, or a new one when the desk has none yet).
/**
 * @param {TermActivity | undefined} a
 * @param {number} now
 * @returns {TermActivity}
 */
export function outputSeen(a, now) {
  const e = a || { last: 0, burstStart: now };
  if (now - e.last > 1400) e.burstStart = now;
  e.last = now;
  return e;
}

// The page starts (or restarts, or resumes) this desk's session. Until you
// press Enter in it, its output is the start screen and the old conversation,
// not work you asked for: finishedWork() ignores it. A new burst starts here,
// so output from before a restart does not count for this start.
/**
 * @param {TermActivity | undefined} a
 * @param {number} now
 * @returns {TermActivity}
 */
export function sessionStarted(a, now) {
  const e = a || { last: -Infinity, burstStart: now };
  e.burstStart = now;
  e.wasWorking = false;
  e.noPrompt = true;
  return e;
}

// The page sends input to the session: Enter (\r) ends the mark of
// sessionStarted(). A line break inside a bracketed paste is not Enter, and
// xterm's replies to terminal queries have no \r.
/**
 * @param {TermActivity | undefined} a
 * @param {string} data
 */
export function inputSent(a, data) {
  if (a?.noPrompt && data.replace(/\x1b\[200~[\s\S]*?\x1b\[201~/g, '').includes('\r')) a.noPrompt = false;
}

// The 250 ms check (scene.js): true when the desk has just finished work you
// did not watch: it stopped printing for 1.4 s, more than 4 s after it began. Not for
// a session the page started until you press Enter in it (sessionStarted()).
// Remembers in `a` whether the desk works now, for the next check.
/**
 * @param {TermActivity} a
 * @param {boolean} running the session runs
 * @param {boolean} viewing its terminal is open
 * @param {number} now
 */
export function finishedWork(a, running, viewing, now) {
  const working = running && now - a.last < 1400;
  const done = !!a.wasWorking && !working && now - a.burstStart > 4000 && !viewing && !a.noPrompt;
  a.wasWorking = working;
  return done;
}

// 'empty', 'working', 'running' or 'sleeping' for a desk from the main process.
/**
 * @param {import('../types.js').PublicDesk | null | undefined} d
 * @returns {import('../types.js').DeskStatus}
 */
export function deskStatus(d) {
  if (!d) return 'empty';
  const a = ui.activity.get(d.id);
  if (d.running && a && performance.now() - a.last < 1400) return 'working';
  return d.running ? 'running' : 'sleeping';
}
