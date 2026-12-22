// Which desk a new session takes, its colour and workflow, and putting it
// there. Plain functions on the saved state (state.js): no Electron, no files,
// no clock and no randomness of their own, so they can be tested.
const { DESK_COUNT, PALETTE } = require('./state');
const WF = require('./workflows');

/** @typedef {import('./types.js').State} State */
/** @typedef {import('./types.js').Desk} Desk */

// The active profile's desks / recent folders.
/** @param {State} state */
const cur = (state) => state.profiles[state.active];

// Is this desk pinned to the front? state.js does not check the saved value.
// The page has its own (renderer/office-layout.js).
/** @param {Desk} desk */
const isPinned = (desk) => Number.isFinite(desk.pinnedAt);
// A pinned desk, or one marked as important, is not replaced while another can go.
/** @param {Desk} desk */
const isMarked = (desk) => isPinned(desk) || desk.starred === true;

// Put marks on a desk or take them off. A desk that is pinned already keeps
// its time, so it keeps its place among the pinned ones. Returns false, with
// nothing changed, when `marks` is not what the page sends.
/**
 * @param {Desk} desk
 * @param {unknown} marks From the page: not checked.
 * @param {number} now
 */
function markDesk(desk, marks, now) {
  if (!marks || typeof marks !== 'object') return false;
  const { pinned, starred } = /** @type {{ pinned?: unknown, starred?: unknown }} */ (marks);
  const given = [pinned, starred].filter((v) => v !== undefined);
  if (!given.length || !given.every((v) => typeof v === 'boolean')) return false;
  if (pinned === false) delete desk.pinnedAt;
  else if (pinned && !isPinned(desk)) desk.pinnedAt = now;
  if (starred === false) delete desk.starred;
  else if (starred) desk.starred = true;
  return true;
}

// Which desk does a new session take? An empty one, else the oldest session
// that is not marked (pinned, important) and whose id is not in `keep`. If
// there is none, the oldest not in `keep`; if every desk is in it, the oldest
// of all.
/**
 * @param {State} state
 * @param {unknown} preferred From the page: not checked.
 * @param {ReadonlySet<string>} [keep] Desks not to replace when none is empty.
 */
function pickDesk(state, preferred, keep = new Set()) {
  if (Number.isInteger(preferred) && preferred >= 0 && preferred < DESK_COUNT) return preferred;
  const desks = cur(state).desks;
  const empty = desks.findIndex((d) => !d);
  if (empty !== -1) return empty;
  // No desk is empty here.
  const all = /** @type {Desk[]} */ (desks).map((d, i) => ({ d, i }));
  const allowed = all.filter(({ d }) => !keep.has(d.id));
  const unmarked = allowed.filter(({ d }) => !isMarked(d));
  const pool = unmarked.length ? unmarked : allowed.length ? allowed : all;
  let oldest = pool[0];
  for (const x of pool) if (x.d.createdAt < oldest.d.createdAt) oldest = x;
  return oldest.i;
}

// A colour no other desk wears, and not the one the desk in `slot` has now.
// random() is Math.random, or a fixed value in tests.
/** @param {State} state @param {number} slot @param {() => number} random */
function pickColor(state, slot, random) {
  const used = new Set(cur(state).desks.filter((d, i) => d && i !== slot).map((d) => /** @type {Desk} */ (d).color));
  const previous = cur(state).desks[slot]?.color;
  const free = PALETTE.filter((c) => !used.has(c) && c !== previous);
  const pool = free.length ? free : PALETTE.filter((c) => c !== previous);
  return pool[Math.floor(random() * pool.length)];
}

// Put a new desk in `slot` (from pickDesk) of the active profile and put its
// folder first in the recent folders. `fields` are the desk's own fields, in
// the order they are saved; id, colour, folder and times are added here. The
// colour is chosen while the old desk is still in its slot. Returns the desk
// that was there before (or null): the caller stops its session, by its id.
/**
 * @param {State} state
 * @param {{ slot: number, id: string, fields: import('./types.js').DeskFields, cwd: string, now: number, random: () => number }} place
 * @returns {{ slot: number, id: string, evicted: Desk | null }}
 */
function placeDesk(state, { slot, id, fields, cwd, now, random }) {
  const evicted = cur(state).desks[slot];
  cur(state).desks[slot] = { id, ...fields, color: pickColor(state, slot, random), cwd, createdAt: now, lastOpenedAt: null };
  cur(state).recentDirs = [cwd, ...cur(state).recentDirs.filter((d) => d !== cwd)].slice(0, 8);
  return { slot, id, evicted };
}

// A workflow for a new desk: a preset key or "template:<id>", else the
// folder's default, else none (Normal Claude).
/**
 * @param {State} state
 * @param {unknown} choice From the page: not checked.
 * @param {string} cwd
 * @param {unknown} check From the page: not checked.
 * @returns {import('./types.js').Workflow | null}
 */
function pickWorkflow(state, choice, cwd, check) {
  if (choice === 'none') return null; // a plain session, as before workflows
  /** @type {import('./types.js').Workflow | null} */
  let w = null;
  const tpl = typeof choice === 'string' && choice.startsWith('template:')
    && state.templates.find((t) => 'template:' + t.id === choice);
  if (tpl) w = WF.normalize({ ...tpl.workflow, preset: choice, name: tpl.name });
  else if (typeof choice === 'string' && Object.hasOwn(WF.PRESETS, choice)) w = WF.fromPreset(choice);
  else if (cur(state).projectDefaults[cwd]) w = WF.normalize(cur(state).projectDefaults[cwd]); // "project", or no choice
  else return null; // the default: Normal Claude, as before workflows
  if (typeof check === 'string' && check.trim()) w.check = WF.normalize({ check }).check;
  return w;
}

module.exports = { PALETTE, markDesk, pickDesk, pickColor, placeDesk, pickWorkflow };
