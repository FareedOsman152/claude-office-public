// renderer/marks.js: the mark buttons on a name tag, and what a press asks
// main.js for. Pure: loading the module runs nothing of the page.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const Desks = require('../desks');

const load = () => import('../renderer/marks.js');
// The buttons in the HTML of a tag: [mark, is it on, tooltip].
const buttons = (html) => [...html.matchAll(/class="tag-mark (\w+)( on)?" data-mark="(\w+)" title="([^"]*)"/g)]
  .map(([, cls, on, mark, title]) => { assert.equal(cls, mark); return [mark, !!on, title]; });

group('the pin', () => {
  test('its button says what a press does', async () => {
    const { markButtons } = await load();
    assert.deepEqual(buttons(markButtons({}))[0], ['pin', false, 'Pin to the front']);
    assert.deepEqual(buttons(markButtons({ pinnedAt: 5 }))[0], ['pin', true, 'Unpin']);
    assert.deepEqual(buttons(markButtons({ pinnedAt: 'x' }))[0], ['pin', false, 'Pin to the front']);
  });
});

group('the star', () => {
  test('its button says what a press does; the two marks are told apart', async () => {
    const { markButtons } = await load();
    assert.deepEqual(buttons(markButtons({})), [['pin', false, 'Pin to the front'], ['star', false, 'Mark as important']]);
    assert.deepEqual(buttons(markButtons({ starred: true })), [['pin', false, 'Pin to the front'], ['star', true, 'Remove the important mark']]);
    assert.deepEqual(buttons(markButtons({ starred: 'yes' }))[1], ['star', false, 'Mark as important']);
  });
});

test('a press asks for what desks.js markDesk() takes, and the next press takes it back', async () => {
  const { MARKS, MARK_KEYS } = await load();
  for (const key of MARK_KEYS) {
    const m = MARKS[key], desk = {};
    for (const on of [true, false]) {
      assert.equal(Desks.markDesk(desk, m.toggled(desk), 7), true, key);
      assert.equal(m.has(desk), on, key);
    }
    assert.deepEqual(desk, {});
  }
});
