// Where each desk stands: desks of one project folder stand side by side on one
// coloured floor mat, or each desk where you moved it by hand. Pinned desks
// always stand on the first places. The 15 places
// never move; only which desk stands on which place changes. Pure (no three.js, no DOM), so
// test/office-layout.test.js runs it in Node. scene.js draws the result.

/** @typedef {import('../types.js').OfficeLayout} OfficeLayout */
/** @typedef {import('../types.js').LayoutGroup} LayoutGroup */
/** @typedef {import('../types.js').LayoutRun} LayoutRun */
/** @typedef {{ cwd: string, name: string, pinnedAt?: number } | null | undefined} LayoutSlot */

export const PLACES = 15; // also DESK_COUNT in state.js
const PER_ROW = 5;

// Floor colour (the mat) and chip colour (the label, the tag stripe) per group.
// The brown, yellow and grey floors are lighter than the others: dark ones
// could not be told from the wood floor. A folder's own colour is one of the
// first OWN_COLORS; the rest are only for an office with more groups than that.
export const PALETTE = [
  { name: 'moss', floor: 0x37423b, chip: '#8fb09a' },
  { name: 'clay', floor: 0x75604a, chip: '#c9a184' },
  { name: 'slate', floor: 0x333d4a, chip: '#8ea6c4' },
  { name: 'plum', floor: 0x43354a, chip: '#b597c6' },
  { name: 'teal', floor: 0x2f4444, chip: '#7fb5b3' },
  { name: 'ochre', floor: 0x6b6134, chip: '#c9b877' },
  { name: 'wine', floor: 0x4a3338, chip: '#c98e99' },
  { name: 'steel', floor: 0x5b6069, chip: '#a9aeb6' },
  { name: 'olive', floor: 0x3f4530, chip: '#a9b77c' },
  { name: 'indigo', floor: 0x45417c, chip: '#9d98d0' },
  { name: 'rust', floor: 0x7a3d28, chip: '#e58a68' },
  { name: 'mint', floor: 0x2f6b45, chip: '#84d69b' },
  { name: 'sky', floor: 0x25597a, chip: '#74c7f0' },
  { name: 'pink', floor: 0x7a3b69, chip: '#ee9fd6' },
  { name: 'cream', floor: 0x827a68, chip: '#f0e6cc' },
];
export const OWN_COLORS = 10;
// The mat under free desks: neutral, no label.
export const FREE_FLOOR = 0x2e2a26;

// A place's row (0 front, 1 middle, 2 back) and column (0 left … 4 right). The
// places run as a snake: 0..4 the front row left to right, 5..9 the middle row
// right to left, 10..14 the back row left to right, so neighbouring numbers are
// always neighbouring desks. It starts in front, so the desks in use are the
// near ones and the free ones stand behind them.
/** @param {number} place @returns {{ row: number, col: number }} */
export function placeCell(place) {
  const row = Math.floor(place / PER_ROW), i = place % PER_ROW;
  return { row, col: row % 2 ? PER_ROW - 1 - i : i };
}

// Is this a Windows path (C:\…, C:/… or \\server\…)? Only those are divided
// at "\" too: elsewhere "\" is a sign like any other in a folder's name.
/** @param {string} p */
const windowsPath = (p) => /^[A-Za-z]:[\\/]|^\\\\/.test(p);

// The folders of a path, without empty parts.
/** @param {string} p @returns {string[]} */
export const pathParts = (p) => p.split(windowsPath(p) ? /[\\/]+/ : /\/+/).filter(Boolean);

// The folder a desk belongs to: its cwd without a trailing "/" ("/" stays
// "/"), or without a trailing "\" for a Windows path (a drive's root stays
// "C:\": "C:" alone means another folder in Windows).
/** @param {string | null | undefined} cwd */
export function groupKey(cwd) {
  const s = String(cwd ?? '');
  if (!s) return '';
  if (!windowsPath(s)) return s.replace(/\/+$/, '') || '/';
  const key = s.replace(/[\\/]+$/, '');
  return /^[A-Za-z]:$/.test(key) ? key + '\\' : key;
}

// FNV-1a, 32 bit, over the UTF-8 bytes: a folder's colour does not depend on
// which other folders are in the office (unless two want the same colour).
/** @param {string} text @returns {number} */
export function fnv1a(text) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(text)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h >>> 0;
}

// "3 desks: Ali, Sara, Omar", "1 desk: Ali": the second line of a label's title.
/** @param {string[]} names */
export function membersLine(names) {
  return `${names.length} desk${names.length === 1 ? '' : 's'}: ${names.join(', ')}`;
}

// Is this desk pinned to the front? state.js does not check the saved value.
/** @param {{ pinnedAt?: unknown } | null | undefined} d */
export const isPinned = (d) => Number.isFinite(d?.pinnedAt);

// The slots of the pinned desks, the earliest pinned first, ties by slot (the
// sort keeps their order). The first one stands on place 0, the next on 1, …
/** @param {LayoutSlot[]} slots @returns {number[]} */
function pinnedSlots(slots) {
  /** @param {number} slot */
  const at = (slot) => /** @type {number} */ (slots[slot]?.pinnedAt); // only pinned ones are asked
  return slots.flatMap((d, slot) => (isPinned(d) ? [slot] : [])).sort((a, b) => at(a) - at(b));
}

// What decides the layout: per slot its folder and name, the places set by
// hand, and the pinned desks in their order. arrangeDesks() compares it to skip work when only e.g. `running` changed.
/** @param {LayoutSlot[]} slots @param {number[] | null} [places] */
export function layoutKey(slots, places = null) {
  return JSON.stringify([slots.map((d) => d ? [groupKey(d.cwd), d.name] : null), places, pinnedSlots(slots)]);
}

// The places after the desk in `slot` moved to `place`: the desk that stood
// there takes the old place, all others stay.
/** @param {number[]} placeOfSlot @param {number} slot @param {number} place @returns {number[]} */
export function swapPlaces(placeOfSlot, slot, place) {
  return placeOfSlot.map((p, s) => (s === slot ? place : p === place ? placeOfSlot[slot] : p));
}

// What letting go of the desk in `slot` over `place` does. `places`: save
// these; null: it stands there already; `heldBy`: refused, the slot of the
// pinned desk that must be unpinned first.
// placeOfSlot is what is on screen, with the pinned desks in front. Saved like
// that, the pinned desks are on their own places already, so officeLayout()
// moves nobody else, not even after they are unpinned. The swap made on the
// places saved before would move desks that only made way for a pinned one.
/**
 * @param {LayoutSlot[]} slots @param {number[]} placeOfSlot @param {number} slot @param {number} place
 * @returns {{ places: number[] } | { heldBy: number } | null}
 */
export function dropDeskOn(slots, placeOfSlot, slot, place) {
  if (placeOfSlot[slot] === place) return null;
  const heldBy = [slot, placeOfSlot.indexOf(place)].find((s) => isPinned(slots[s]));
  return heldBy === undefined ? { places: swapPlaces(placeOfSlot, slot, place) } : { heldBy };
}

/**
 * The layout of one office.
 * @param {LayoutSlot[]} slots One entry per desk slot; null = free.
 * @param {string} [home] The home folder: its group is called "~".
 * @param {number[] | null} [places] Slot -> place, set by hand; null: grouped by folder.
 * @returns {OfficeLayout}
 */
export function officeLayout(slots, home = '', places = null) {
  // Groups in order of their lowest slot: slots are walked in order, and a Map
  // keeps the order in which keys were added.
  /** @type {Map<string, LayoutGroup>} */
  const byKey = new Map();
  /** @type {number[]} */
  const free = [];
  slots.forEach((d, slot) => {
    if (!d) { free.push(slot); return; }
    const key = groupKey(d.cwd);
    let g = byKey.get(key);
    if (!g) {
      g = { key, color: 0, name: '', text: '', slots: [], names: [], runs: [], connectors: [], labelSlot: slot };
      byKey.set(key, g);
    }
    g.slots.push(slot);
    g.names.push(d.name);
  });
  const groups = [...byKey.values()];

  // Colour: the folder's own index, or the next free one, so no two groups in
  // one office share a colour.
  /** @type {Set<number>} */
  const taken = new Set();
  for (const g of groups) {
    if (taken.size === PALETTE.length) taken.clear(); // only with more groups than colours
    let c = fnv1a(g.key) % OWN_COLORS;
    if (taken.size < OWN_COLORS) while (taken.has(c)) c = (c + 1) % OWN_COLORS;
    else c = taken.size; // all own colours are worn: the spare ones, in order
    taken.add(c);
    g.color = c;
  }

  // Name: the last part of the path; "parent/name" when two groups share it.
  const homeKey = groupKey(home);
  const parts = pathParts;
  /** @param {LayoutGroup} g */
  const special = (g) => homeKey && g.key === homeKey ? '~' : parts(g.key).length === 0 ? '/' : null;
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const g of groups) {
    if (special(g)) continue;
    const last = /** @type {string} */ (parts(g.key).at(-1)); // not special: has a part
    seen.set(last, (seen.get(last) || 0) + 1);
  }
  for (const g of groups) {
    const p = parts(g.key);
    const last = /** @type {string} */ (p.at(-1));
    g.name = special(g) ?? (/** @type {number} */ (seen.get(last)) > 1 ? `${p.at(-2) ?? ''}/${last}` : last);
    g.text = g.slots.length > 1 ? `${g.name} · ${g.slots.length}` : g.name;
  }

  // Places: set by hand, or the groups one after another, free desks last. The
  // pinned desks come first either way: by hand only the desk that stands on
  // such a place makes way.
  const pins = pinnedSlots(slots);
  const byHand = places && pins.reduce((at, slot, place) => swapPlaces(at, slot, place), places);
  const order = byHand
    ? slots.map((_, slot) => slot).sort((a, b) => byHand[a] - byHand[b])
    : [...pins, ...groups.flatMap((g) => g.slots).filter((slot) => !pins.includes(slot)), ...free];
  /** @type {number[]} */
  const placeOfSlot = new Array(slots.length);
  order.forEach((slot, place) => { placeOfSlot[slot] = place; });
  /** @type {(number | null)[]} group index per slot */
  const groupOfSlot = new Array(slots.length).fill(null);
  groups.forEach((g, i) => { for (const s of g.slots) groupOfSlot[s] = i; });

  // Runs: a group's (or the free desks') neighbouring places in one row.
  /** @type {LayoutRun[]} */
  const runs = [];
  order.forEach((slot, place) => {
    const { row, col } = placeCell(place);
    const group = groupOfSlot[slot];
    const last = runs.at(-1);
    if (last && last.row === row && last.group === group) {
      last.firstCol = Math.min(last.firstCol, col);
      last.lastCol = Math.max(last.lastCol, col);
      last.slots.push(slot);
      if (row % 2) last.leftSlot = slot; // the middle row runs right to left
    } else {
      runs.push({ row, firstCol: col, lastCol: col, group, slots: [slot], leftSlot: slot });
    }
  });
  for (const r of runs) if (r.group !== null) groups[r.group].runs.push(r);

  // The label: on the leftmost desk of the row where most of the group stands,
  // the front one of two equal rows.
  for (const g of groups) {
    g.labelSlot = g.runs.reduce((most, r) => (r.slots.length > most.slots.length ? r : most)).leftSlot;
  }

  // A group in more than one row: a strip joins its mats where they overlap.
  for (const g of groups) {
    for (const a of g.runs) for (const b of g.runs) {
      if (b.row !== a.row + 1) continue;
      const firstCol = Math.max(a.firstCol, b.firstCol), lastCol = Math.min(a.lastCol, b.lastCol);
      if (firstCol <= lastCol) g.connectors.push({ row: a.row, firstCol, lastCol });
    }
  }

  return { placeOfSlot, groups, runs };
}
