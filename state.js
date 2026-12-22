// Saved state: its shape, turning the text of state.json into it (and back),
// the steps from older files to the current shape, and finding a desk by id.
// Plain functions with no Electron, so they can be tested. Only keepCopy()
// touches a file.
const fs = require('fs');
const { tildify } = require('./shared');
/** @typedef {import('./types.js').State} State */
/** @typedef {import('./types.js').StateFile} StateFile */
/** @typedef {import('./types.js').Profile} Profile */
/** @typedef {import('./types.js').ProfileKey} ProfileKey */

const DESK_COUNT = 15; // also PLACES in renderer/office-layout.js

// Calm palette — each new employee gets a colour nobody else is wearing
// (desks.js), so there are more colours than desks. Also the colour of a saved
// desk that has none.
const PALETTE = [
  '#D97757', '#8FA98C', '#7C9CB8', '#A78BB5', '#D4A85A', '#6FA3A0',
  '#C98B95', '#8C93A8', '#9AA36B', '#C49A7A', '#B08968', '#6B8F71',
  '#B85460', '#4F78B5', '#8462B8', '#3F9A8E',
];

// The name of a desk that has none: the same as for a new session without one.
const DEFAULT_NAME = 'Session';

// The version of the shape written to state.json. When the shape changes,
// raise it and add a step to MIGRATIONS.
const STATE_VERSION = 1;

// projectDefaults: folder -> workflow for new desks there (kept per profile).
// memo: conversation id -> its role, workflow and star, so a conversation
// reopened from the sidebar keeps them. templates are shared by both profiles.
// places: slot -> place in the office once you moved a desk by hand; null: the
// page groups the desks by project folder (renderer/office-layout.js).
/** @param {string} home @returns {Profile} */
const emptyProfile = (home) => ({ desks: Array(DESK_COUNT).fill(null), recentDirs: [home], projectDefaults: {}, memo: {}, places: null });
/** @param {string} home @returns {State} */
const defaultState = (home) => ({ version: STATE_VERSION, active: 'personal', profiles: { personal: emptyProfile(home), work: emptyProfile(home) }, templates: [] });

// A desk edited by hand in state.json may have no name or no colour; the page
// needs both. A missing name becomes "Session"; a missing colour the first one
// of the palette that no other desk of the profile wears. The other fields are
// not checked.
/** @param {Profile['desks']} desks @returns {Profile['desks']} */
function withNameAndColor(desks) {
  const used = new Set(desks.map((d) => d && d.color));
  return desks.map((d) => {
    if (!d || typeof d !== 'object') return d;
    const name = typeof d.name === 'string' && d.name.trim() ? d.name : DEFAULT_NAME;
    let color = d.color;
    if (typeof color !== 'string' || !color) {
      color = PALETTE.find((c) => !used.has(c)) || PALETTE[0];
      used.add(color);
    }
    return name === d.name && color === d.color ? d : { ...d, name, color };
  });
}

// Every slot on a place of its own (0 to DESK_COUNT - 1)?
/** @param {unknown} v @returns {v is number[]} */
const arePlaces = (v) => Array.isArray(v) && v.length === DESK_COUNT && new Set(v).size === DESK_COUNT
  && v.every((p) => Number.isInteger(p) && p >= 0 && p < DESK_COUNT);

/** @param {import('./types.js').ProfileFile | undefined} s @param {string} home */
function readProfile(s, home) {
  const p = emptyProfile(home);
  // Taken as they are, but for a desk's name and colour: the other fields of a
  // desk, the folders and the entries in them are not checked.
  if (s && Array.isArray(s.desks)) p.desks = withNameAndColor(Array.from({ length: DESK_COUNT }, (_, i) => /** @type {Profile['desks']} */ (s.desks)[i] || null));
  if (s && Array.isArray(s.recentDirs) && s.recentDirs.length) p.recentDirs = s.recentDirs;
  if (s && s.projectDefaults && typeof s.projectDefaults === 'object' && !Array.isArray(s.projectDefaults)) p.projectDefaults = /** @type {Profile['projectDefaults']} */ (s.projectDefaults);
  if (s && s.memo && typeof s.memo === 'object' && !Array.isArray(s.memo)) p.memo = /** @type {Profile['memo']} */ (s.memo);
  if (s && arePlaces(s.places)) p.places = s.places;
  return p;
}

// MIGRATIONS[n] turns a parsed state.json of version n into version n + 1.
/** @type {((s: StateFile) => StateFile)[]} */
const MIGRATIONS = [
  // 0 -> 1: files from before "version". The oldest have no profiles: then
  // everything in them was the personal profile (and their "active" and
  // "templates" are not read). Files with profiles only get the number.
  (s) => (s.profiles ? { ...s, version: 1 } : { version: 1, profiles: { personal: s } }),
];

// The version of a parsed file: 0 when it has none. A version newer than this
// app knows, or a value that is not a version, is read by its shape like a file
// without a version (so no desks are dropped), with a warning.
/** @param {StateFile} s @param {(msg: string) => void} warn */
function fileVersion(s, warn) {
  if (s.version === undefined) return 0;
  const v = s.version;
  if (Number.isInteger(v) && v >= 1 && v <= STATE_VERSION) return v;
  if (Number.isInteger(v) && v > STATE_VERSION) {
    warn(`state.json has version ${v}, newer than this app (${STATE_VERSION}): reading what it can.`);
  } else {
    warn(`state.json has a broken version (${JSON.stringify(v)}): reading it by its shape.`);
  }
  return 0;
}

/** @param {string} msg */
const warnInLog = (msg) => console.warn('[claude-office] ' + msg);

// The state saved in `text`. `profiles` is main's PROFILES table (its keys
// are the profiles kept). Text that is not valid JSON gives the defaults.
/**
 * @param {string} text
 * @param {Record<ProfileKey, unknown>} profiles
 * @param {string} home
 * @param {{ warn?: (msg: string) => void }} [opts]
 * @returns {State}
 */
function stateFromJson(text, profiles, home, { warn = warnInLog } = {}) {
  const state = defaultState(home);
  try {
    /** @type {StateFile | string | number | boolean | null} */
    let s = JSON.parse(text);
    if (!s || typeof s !== 'object') return state;
    for (let v = fileVersion(s, warn); v < STATE_VERSION; v++) s = MIGRATIONS[v](s);
    // Version 1: two profiles, the active one, and templates shared by both.
    const saved = s.profiles || {};
    for (const key of /** @type {ProfileKey[]} */ (Object.keys(profiles))) state.profiles[key] = readProfile(saved[key], home);
    // Own keys only: "constructor" is on every object.
    if (typeof s.active === 'string' && Object.hasOwn(profiles, s.active)) state.active = /** @type {ProfileKey} */ (s.active);
    if (Array.isArray(s.templates)) state.templates = s.templates;
  } catch { /* broken file: keep the defaults */ }
  return state;
}

// What is wrong with the text of an existing state.json: 'broken' (not JSON,
// or not an object), 'v<N>' (written by a newer app, version N), or ''
// (usable). main.js then keeps a copy before it saves over the file.
/** @param {string} text @returns {string} */
function stateProblem(text) {
  /** @type {unknown} */
  let s;
  try { s = JSON.parse(text); } catch { return 'broken'; }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return 'broken';
  const v = /** @type {StateFile} */ (s).version;
  return Number.isInteger(v) && /** @type {number} */ (v) > STATE_VERSION ? 'v' + v : '';
}

// Keep an untouched copy of `file` next to it, named after the problem and
// the time (UTC): state.json.broken-2026-12-16T20-34-05Z. An older copy of
// that name is never overwritten: then -2, -3… Returns the copy's path;
// throws when no copy can be made (e.g. the file cannot be read).
/** @param {string} file @param {string} problem @param {number} now */
function keepCopy(file, problem, now) {
  const base = `${file}.${problem}-${new Date(now).toISOString().slice(0, 19).replace(/:/g, '-')}Z`;
  for (let i = 1; ; i++) {
    const copy = i === 1 ? base : `${base}-${i}`;
    try {
      fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
      return copy;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST' || i >= 100) throw err;
    }
  }
}

// The message shown once at start when state.json could not be used as it is
// (stateProblem). copy: the copy kept (keepCopy), or error: why none could be
// made, and then main.js saves nothing.
/** @param {{ problem: string, file: string, home: string, copy?: string, error?: string }} opts */
function stateNotice({ problem, file, home, copy, error }) {
  const what = problem === 'broken'
    ? 'The saved desks could not be read, so the office starts empty.'
    : 'The saved desks are from a newer version of Claude Office. This version uses what it can read.';
  const kept = copy
    ? `The ${problem === 'broken' ? 'old ' : ''}file is kept, untouched, as ${tildify(copy, home)}.`
    : `No copy of the file could be made (${error}), so nothing is saved while the app runs: ${tildify(file, home)} stays as it is.`;
  return `${what} Conversations are not affected. ${kept}`;
}

// The text main.js writes to state.json (always with this app's version).
/** @param {State} state */
function stateToJson(state) {
  return JSON.stringify({ ...state, version: STATE_VERSION }, null, 2);
}

// Find a desk by id in either profile. The page always names a desk by id, never
// by number: "desk 3" would mean someone else right after a profile switch.
/**
 * @param {State} state
 * @param {unknown} id From the page: not checked.
 * @returns {{ key: ProfileKey, slot: number, desk: import('./types.js').Desk } | null}
 */
function findDesk(state, id) {
  for (const [key, p] of /** @type {[ProfileKey, Profile][]} */ (Object.entries(state.profiles))) {
    const slot = p.desks.findIndex((d) => d && d.id === id);
    if (id && slot !== -1) return { key, slot, desk: /** @type {import('./types.js').Desk} */ (p.desks[slot]) };
  }
  return null;
}

// The conversation a desk holds: the one its next start resumes or begins.
// resumeId is set after a /clear, "Apply in new conversation" or a reopen from
// the sidebar; before that it is the desk's own id. The conversations a desk
// held before are not its own any more: they can be reopened on another desk.
/** @param {Pick<import('./types.js').Desk, 'id' | 'resumeId'>} desk @returns {string} */
const conversationOf = (desk) => desk.resumeId || desk.id;

module.exports = {
  DESK_COUNT, PALETTE, STATE_VERSION, MIGRATIONS, emptyProfile, defaultState, readProfile, stateFromJson, stateToJson, findDesk, conversationOf,
  stateProblem, keepCopy, stateNotice, arePlaces,
};
