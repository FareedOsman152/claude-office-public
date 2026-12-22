// renderer/desk-keys.js: which desk a shortcut opens, and its name in a tooltip.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/desk-keys.js');
const press = (digit, more = {}) => ({ altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, code: 'Digit' + digit, key: String(digit), ...more });

test('Alt+1 … Alt+0 are desks 1 to 10, Ctrl+Alt+1 … 5 desks 11 to 15', async () => {
  const { deskOfKey } = await load();
  assert.deepEqual([1, 2, 9, 0].map((n) => deskOfKey(press(n))), [0, 1, 8, 9]);
  assert.deepEqual([1, 5].map((n) => deskOfKey(press(n, { ctrlKey: true }))), [10, 14]);
  assert.equal(deskOfKey(press(6, { ctrlKey: true })), null, 'there is no desk 16');
});

test('the name of a shortcut is the one that opens the desk', async () => {
  const { deskOfKey, deskKeys } = await load();
  const { PLACES } = await import('../renderer/office-layout.js');
  for (let slot = 0; slot < PLACES; slot++) {
    const name = deskKeys(slot);
    assert.equal(deskOfKey(press(name.at(-1), { ctrlKey: name.startsWith('Ctrl+') })), slot, name);
  }
});

test('another layout or the number pad works; other keys and modifiers do nothing', async () => {
  const { deskOfKey } = await load();
  assert.equal(deskOfKey(press(3, { key: '٣' })), 2);
  assert.equal(deskOfKey(press(3, { code: 'Numpad3' })), 2);
  assert.equal(deskOfKey(press(3, { code: 'KeyE', key: 'e' })), null);
  assert.equal(deskOfKey(press(3, { altKey: false })), null);
  assert.equal(deskOfKey(press(3, { shiftKey: true })), null);
  assert.equal(deskOfKey(press(3, { metaKey: true })), null);
});
