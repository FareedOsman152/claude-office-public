// The shortcuts that open a desk by its number: Alt+1 … Alt+0 for desks 1 to
// 10, Ctrl+Alt+1 … Ctrl+Alt+5 for 11 to 15. (Not Alt+Shift: many systems
// switch the keyboard layout with it.) Pure, so test/desk-keys.test.js runs it
// in Node.
import { PLACES } from './office-layout.js';

/** @param {number} slot */
export const deskKeys = (slot) => `${slot < 10 ? 'Alt' : 'Ctrl+Alt'}+${(slot + 1) % 10}`;

// The desk (slot) a key press asks for, else null. By the physical key first,
// so it also works on a layout whose number row types other signs.
/** @param {Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'code' | 'key'>} e @returns {number | null} */
export function deskOfKey(e) {
  if (!e.altKey || e.shiftKey || e.metaKey) return null;
  const digit = /^Digit([0-9])$/.exec(e.code)?.[1] ?? (/^[0-9]$/.test(e.key) ? e.key : null);
  if (digit === null) return null;
  const slot = (digit === '0' ? 9 : Number(digit) - 1) + (e.ctrlKey ? 10 : 0);
  return slot < PLACES ? slot : null;
}
