// The marks you can put on a session: a button for each on its name tag and in
// the header of its terminal. Pure (no DOM), so test/marks.test.js runs it in
// Node. scene.js createTagMarks() reads the presses on the tag.
import { isPinned } from './office-layout.js';

/** @typedef {{ pinnedAt?: unknown, starred?: unknown }} Marked The fields of a desk that hold its marks. */
/**
 * @typedef {object} Mark
 * @property {string} icon
 * @property {string} on The button's tooltip while the desk has the mark.
 * @property {string} off ... and while it does not.
 * @property {(d: Marked) => boolean} has
 * @property {(d: Marked) => import('../types.js').DeskMarks} toggled What to ask main for.
 */

/** @param {string} body */
const svg = (body) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

/** @param {Marked} d */
export const isStarred = (d) => d.starred === true;

/** @type {{ pin: Mark, star: Mark }} */
export const MARKS = {
  pin: {
    icon: svg('<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>'),
    on: 'Unpin',
    off: 'Pin to the front',
    has: isPinned,
    toggled: (d) => ({ pinned: !isPinned(d) }),
  },
  star: {
    icon: svg('<path d="m12 2.6 2.9 5.9 6.5.95-4.7 4.6 1.1 6.45-5.8-3.05-5.8 3.05 1.1-6.45-4.7-4.6 6.5-.95z"/>'),
    on: 'Remove the important mark',
    off: 'Mark as important',
    has: isStarred,
    toggled: (d) => ({ starred: !isStarred(d) }),
  },
};
/** @typedef {keyof typeof MARKS} MarkKey */
export const MARK_KEYS = /** @type {MarkKey[]} */ (Object.keys(MARKS));

// The buttons on a name tag. Not <button>: like the grip they are drawn anew
// whenever the tag changes, and must not take the keyboard from the office.
/** @param {Marked} d */
export function markButtons(d) {
  return `<span class="tag-marks">${MARK_KEYS.map((key) => {
    const m = MARKS[key], on = m.has(d);
    return `<span class="tag-mark ${key}${on ? ' on' : ''}" data-mark="${key}" title="${on ? m.on : m.off}">${m.icon}</span>`;
  }).join('')}</span>`;
}
