// renderer/office-layout.js: which desk stands on which place, so desks of one
// project folder stand together, plus the mats' runs, colours and label names.
// Pure: loading the module runs nothing of the page.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/office-layout.js');
const HOME = '/home/f';

// A desk as officeLayout() needs it.
const d = (cwd, name = 'x') => ({ cwd, name });
// All slots from a short list; the rest free.
const slots = (...list) => Array.from({ length: 15 }, (_, i) => list[i] ?? null);
// The slots in place order.
const byPlace = (placeOfSlot) => placeOfSlot.map((p, s) => [p, s]).sort((a, b) => a[0] - b[0]).map(([, s]) => s);
const cols = (r) => [r.row, r.firstCol, r.lastCol, r.group];

group('places', () => {
  test('a snake from the front: left to right, right to left, left to right', async () => {
    const { placeCell, PLACES } = await load();
    const cells = Array.from({ length: PLACES }, (_, p) => placeCell(p));
    assert.deepEqual(cells.map((c) => c.row), [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2]);
    assert.deepEqual(cells.map((c) => c.col), [0, 1, 2, 3, 4, 4, 3, 2, 1, 0, 0, 1, 2, 3, 4]);
  });

  test('as many places as the saved state has desks', async () => {
    assert.equal((await load()).PLACES, require('../state').DESK_COUNT);
  });

  test('groups in order of their lowest slot, by slot inside, free desks last', async () => {
    const { officeLayout } = await load();
    const L = officeLayout([
      d('/p/shop', 'A'), d('/p/office', 'B'), null, d('/p/shop', 'C'), null,
      d('/p/office', 'D'), d(HOME, 'E'), null, d('/p/shop', 'F'), null, null, null, null, null, null,
    ], HOME);
    assert.deepEqual(L.groups.map((g) => [g.key, g.slots, g.names]), [
      ['/p/shop', [0, 3, 8], ['A', 'C', 'F']],
      ['/p/office', [1, 5], ['B', 'D']],
      [HOME, [6], ['E']],
    ]);
    assert.deepEqual(byPlace(L.placeOfSlot), [0, 3, 8, 1, 5, 6, 2, 4, 7, 9, 10, 11, 12, 13, 14]);
    assert.deepEqual(L.runs.map(cols), [
      [0, 0, 2, 0],   // shop: places 0..2
      [0, 3, 4, 1],   // office: places 3, 4
      [1, 4, 4, 2],   // ~: place 5 (middle right)
      [1, 0, 3, null], // free: places 6..9
      [2, 0, 4, null], // free: places 10..14
    ]);
    assert.deepEqual(L.runs.map((r) => r.leftSlot), [0, 1, 6, 9, 10]);
  });

  test('slot order when every desk is in its own folder in slot order', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(Array.from({ length: 15 }, (_, i) => d(`/p/${i}`)), HOME);
    assert.deepEqual(L.placeOfSlot, Array.from({ length: 15 }, (_, i) => i));
  });
});

group('runs and connectors', () => {
  test('a group past the end of the front row goes on at the right of the middle row', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(slots(d('/a'), d('/a'), d('/b'), d('/b'), d('/b'), d('/b'), null, d('/c')), HOME);
    // /a: places 0, 1; /b: places 2..5 (5 = middle right); /c: place 6; free 7..14
    assert.deepEqual(L.runs.map(cols), [[0, 0, 1, 0], [0, 2, 4, 1], [1, 4, 4, 1], [1, 3, 3, 2], [1, 0, 2, null], [2, 0, 4, null]]);
    const b = L.groups[1];
    assert.equal(b.runs.length, 2);
    assert.deepEqual(b.runs.map(cols), [[0, 2, 4, 1], [1, 4, 4, 1]]);
    assert.deepEqual(b.connectors, [{ row: 0, firstCol: 4, lastCol: 4 }]);
    assert.deepEqual(L.groups[0].connectors, []);
    assert.deepEqual(L.groups[2].connectors, []);
  });

  test('the connector is the overlap of the two runs', async () => {
    const { officeLayout } = await load();
    // /a takes place 0, /b places 1..7: front cols 1..4, middle cols 2..4
    const L = officeLayout(slots(d('/a'), ...Array.from({ length: 7 }, () => d('/b'))), HOME);
    assert.deepEqual(L.groups[1].runs.map(cols), [[0, 1, 4, 1], [1, 2, 4, 1]]);
    assert.deepEqual(L.groups[1].connectors, [{ row: 0, firstCol: 2, lastCol: 4 }]);
    assert.equal(L.groups[1].runs[1].leftSlot, 7, 'middle row: the last place is the leftmost');
  });

  test('a group over three rows has two connectors, each where its rows overlap', async () => {
    const { officeLayout } = await load();
    // /a: places 0..3; /b: places 4..11: front col 4, the whole middle row, back cols 0..1
    const L = officeLayout(slots(...Array.from({ length: 4 }, () => d('/a')), ...Array.from({ length: 8 }, () => d('/b'))), HOME);
    const b = L.groups[1];
    assert.deepEqual(b.runs.map(cols), [[0, 4, 4, 1], [1, 0, 4, 1], [2, 0, 1, 1]]);
    assert.deepEqual(b.connectors, [{ row: 0, firstCol: 4, lastCol: 4 }, { row: 1, firstCol: 0, lastCol: 1 }]);
    assert.deepEqual(b.runs.map((r) => r.leftSlot), [4, 9, 10]);
    assert.equal(b.labelSlot, 9, 'the label stands where most of the group is');
    const even = officeLayout(slots(...Array.from({ length: 3 }, () => d('/a')), ...Array.from({ length: 4 }, () => d('/b'))), HOME);
    assert.equal(even.groups[1].labelSlot, 3, 'two equal rows: the front one');
  });

  test('1 group of 15: one mat under everything (three rows and two connectors)', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(Array.from({ length: 15 }, (_, i) => d('/p/shop', `n${i}`)), HOME);
    assert.equal(L.groups.length, 1);
    assert.deepEqual(L.runs.map(cols), [[0, 0, 4, 0], [1, 0, 4, 0], [2, 0, 4, 0]]);
    assert.deepEqual(L.groups[0].connectors, [{ row: 0, firstCol: 0, lastCol: 4 }, { row: 1, firstCol: 0, lastCol: 4 }]);
    assert.equal(L.groups[0].text, 'shop · 15');
  });

  test('15 groups of 1: single mats, all in different colours', async () => {
    const { officeLayout, fnv1a, OWN_COLORS } = await load();
    const L = officeLayout(Array.from({ length: 15 }, (_, i) => d(`/p/proj${i}`)), HOME);
    assert.equal(L.groups.length, 15);
    assert.equal(L.runs.length, 15);
    assert.ok(L.runs.every((r) => r.firstCol === r.lastCol && r.group !== null));
    assert.equal(new Set(L.groups.map((g) => g.color)).size, 15);
    assert.ok(L.groups.every((g) => g.connectors.length === 0));
    // the spare colours only when all own ones are worn
    assert.equal(L.groups[0].color, fnv1a('/p/proj0') % OWN_COLORS);
    assert.ok(L.groups.slice(0, 10).every((g) => g.color < OWN_COLORS));
    assert.deepEqual(L.groups.slice(10).map((g) => g.color), [10, 11, 12, 13, 14]);
  });

  test('0 sessions: only free mats, desks in snake order', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(slots(), HOME);
    assert.deepEqual(L.groups, []);
    assert.deepEqual(L.runs.map(cols), [[0, 0, 4, null], [1, 0, 4, null], [2, 0, 4, null]]);
    assert.deepEqual(L.placeOfSlot, Array.from({ length: 15 }, (_, i) => i));
  });

  test('a trailing "/" is the same folder; "/" stays "/"', async () => {
    const { officeLayout, groupKey } = await load();
    assert.equal(groupKey('/p/shop/'), '/p/shop');
    assert.equal(groupKey('/p/shop//'), '/p/shop');
    assert.equal(groupKey('/'), '/');
    const L = officeLayout(slots(d('/p/shop'), d('/x'), d('/p/shop/')), HOME);
    assert.deepEqual(L.groups.map((g) => [g.key, g.slots]), [['/p/shop', [0, 2]], ['/x', [1]]]);
  });
});

group('desks moved by hand', () => {
  const at = Array.from({ length: 15 }, (_, i) => i);

  test('the desk and the one on its new place swap, all others stay', async () => {
    const { swapPlaces } = await load();
    const before = [3, 0, 1, 2, ...at.slice(4)];
    assert.deepEqual(swapPlaces(before, 0, 12), [12, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 3, 13, 14]);
    assert.deepEqual(swapPlaces(before, 0, 3), before, 'its own place changes nothing');
    assert.deepEqual(before, [3, 0, 1, 2, ...at.slice(4)], 'the old places are left as they were');
  });

  test('desks stand on the places given, not grouped; a group split in one row has a mat for each part', async () => {
    const { officeLayout, swapPlaces } = await load();
    const list = slots(d('/a'), d('/a'), d('/a'), d('/b'));
    // The second /a desk and the free desk on place 4 swap.
    const places = swapPlaces(officeLayout(list, HOME).placeOfSlot, 1, 4);
    const L = officeLayout(list, HOME, places);
    assert.deepEqual(L.placeOfSlot, places);
    assert.deepEqual(L.runs.map(cols), [[0, 0, 0, 0], [0, 1, 1, null], [0, 2, 2, 0], [0, 3, 3, 1], [0, 4, 4, 0], [1, 0, 4, null], [2, 0, 4, null]]);
    assert.deepEqual(L.groups[0].connectors, []);
    assert.equal(L.groups[0].text, 'a · 3');
    assert.equal(L.groups[0].labelSlot, 0);
  });

  test('a freed desk moves nobody, and a new one stands where the free desk stood', async () => {
    const { officeLayout, swapPlaces } = await load();
    const places = swapPlaces(at, 0, 9);
    assert.deepEqual(officeLayout(slots(d('/a'), d('/b'), d('/a')), HOME, places).placeOfSlot, places);
    assert.deepEqual(officeLayout(slots(null, d('/b'), d('/a'), d('/b')), HOME, places).placeOfSlot, places);
  });

  test('strips join only parts in neighbouring rows that overlap', async () => {
    const { officeLayout } = await load();
    // /a on places 0, 2 (front, columns 0 and 2), 7 (middle, column 2) and 12 (back, column 2).
    const list = slots(d('/a'), d('/a'), d('/a'), d('/a'));
    const rest = at.filter((p) => ![0, 2, 7, 12].includes(p));
    const L = officeLayout(list, HOME, [0, 2, 7, 12, ...rest]);
    assert.deepEqual(L.groups[0].connectors, [{ row: 0, firstCol: 2, lastCol: 2 }, { row: 1, firstCol: 2, lastCol: 2 }]);
    // Front and back row, nothing between: no strip.
    const far = officeLayout(slots(d('/a'), d('/a')), HOME, [2, 12, ...at.filter((p) => p !== 2 && p !== 12)]);
    assert.deepEqual(far.groups[0].connectors, []);
  });
});

group('pinned desks', () => {
  const at = Array.from({ length: 15 }, (_, i) => i);
  const pin = (cwd, pinnedAt, name) => ({ ...d(cwd, name), pinnedAt });

  test('grouped: pinned desks first, the earliest pinned in front, ties by slot; then the groups as before', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(slots(d('/a'), d('/b'), d('/a'), pin('/b', 200), null, pin('/c', 100), pin('/a', 200)), HOME);
    assert.deepEqual(byPlace(L.placeOfSlot), [5, 3, 6, 0, 2, 1, 4, 7, 8, 9, 10, 11, 12, 13, 14]);
  });

  test('a pin changes no colour, label name or count', async () => {
    const { officeLayout } = await load();
    const look = (L) => L.groups.map((g) => [g.key, g.color, g.name, g.text, g.slots, g.names]);
    const list = slots(d('/x/shop', 'A'), d('/y/shop', 'B'), d('/x/shop', 'C'), d('/c', 'D'));
    const pinned = list.map((x, i) => (i === 2 || i === 3 ? { ...x, pinnedAt: 10 - i } : x));
    assert.deepEqual(look(officeLayout(pinned, HOME)), look(officeLayout(list, HOME)));
    assert.deepEqual(look(officeLayout(pinned, HOME, at)), look(officeLayout(list, HOME, at)));
  });

  test('a pinned desk apart from its group: a mat of its own, a strip where the rows overlap, the label over the others', async () => {
    const { officeLayout } = await load();
    // /b's last desk is pinned: place 0. /a: 1..4 (front). /b's others: 5..9, the whole middle row.
    const list = slots(...Array.from({ length: 4 }, () => d('/a')), ...Array.from({ length: 5 }, () => d('/b')), pin('/b', 1));
    const L = officeLayout(list, HOME);
    assert.deepEqual(L.runs.map(cols), [[0, 0, 0, 1], [0, 1, 4, 0], [1, 0, 4, 1], [2, 0, 4, null]]);
    const b = L.groups[1];
    assert.deepEqual(b.runs.map(cols), [[0, 0, 0, 1], [1, 0, 4, 1]]);
    assert.deepEqual(b.runs.map((r) => r.leftSlot), [9, 8]);
    assert.deepEqual(b.connectors, [{ row: 0, firstCol: 0, lastCol: 0 }]);
    assert.equal(b.labelSlot, 8, 'where most of the group stands');
    assert.equal(b.text, 'b · 6');
  });

  test('places set by hand: only the desk on the pinned one\'s new place makes way, and the saved places stay', async () => {
    const { officeLayout } = await load();
    const places = [3, 0, 1, 2, ...at.slice(4)];
    const before = [...places];
    const list = slots(d('/a'), d('/b'), d('/c'), d('/d'), d('/e'), pin('/f', 1));
    assert.deepEqual(officeLayout(list, HOME, places).placeOfSlot, [3, 5, 1, 2, 4, 0, ...at.slice(6)]);
    // A second pin, later: place 1.
    list[3] = pin('/d', 2);
    assert.deepEqual(officeLayout(list, HOME, places).placeOfSlot, [3, 5, 2, 1, 4, 0, ...at.slice(6)]);
    assert.deepEqual(places, before);
    // Unpinned again: everybody is back.
    assert.deepEqual(officeLayout(slots(d('/a'), d('/b'), d('/c'), d('/d'), d('/e'), d('/f')), HOME, places).placeOfSlot, places);
  });

  test('a saved pinnedAt that is not a finite number is not a pin', async () => {
    const { officeLayout, isPinned } = await load();
    for (const bad of [undefined, null, '5', true, NaN, Infinity, {}]) {
      assert.equal(isPinned({ pinnedAt: bad }), false, String(bad));
      assert.deepEqual(officeLayout(slots(d('/a'), pin('/b', bad)), HOME).placeOfSlot, at, String(bad));
    }
    assert.equal(isPinned({ pinnedAt: 5 }), true);
    assert.equal(isPinned(null), false);
  });

  test('a desk let go while others are pinned: the places saved are what was on screen, with only the two swapped', async () => {
    const { officeLayout, dropDeskOn, swapPlaces } = await load();
    const list = slots(d('/a'), d('/b'), d('/a'), pin('/b', 1), d('/c'), pin('/c', 2));
    for (const saved of [null, [4, 0, 1, 2, 3, ...at.slice(5)]]) { // grouped, and set by hand
      const seen = officeLayout(list, HOME, saved).placeOfSlot;
      const to = seen[4] === 9 ? 10 : 9;
      const drop = dropDeskOn(list, seen, 4, to);
      const expected = swapPlaces(seen, 4, to);
      assert.deepEqual(drop, { places: expected });
      assert.deepEqual(officeLayout(list, HOME, drop.places).placeOfSlot, expected, 'nobody else jumps');
      const unpinned = list.map((x) => x && d(x.cwd));
      assert.deepEqual(officeLayout(unpinned, HOME, drop.places).placeOfSlot, expected, 'nor when they are unpinned');
    }
  });

  test('a place held by a pinned desk is refused, and so is moving a pinned desk', async () => {
    const { officeLayout, dropDeskOn } = await load();
    const list = slots(d('/a'), d('/b'), pin('/c', 1));
    const seen = officeLayout(list, HOME).placeOfSlot;
    assert.equal(seen[2], 0);
    assert.deepEqual(dropDeskOn(list, seen, 0, 0), { heldBy: 2 });
    assert.deepEqual(dropDeskOn(list, seen, 2, 7), { heldBy: 2 });
    assert.equal(dropDeskOn(list, seen, 0, seen[0]), null, 'its own place: nothing to save');
  });
});

group('colours', () => {
  test('FNV-1a 32 bit', async () => {
    const { fnv1a } = await load();
    assert.equal(fnv1a(''), 0x811c9dc5);
    assert.equal(fnv1a('a'), 0xe40c292c);
    assert.equal(fnv1a('foobar'), 0xbf9cf968);
  });

  test('a folder keeps its colour in another arrangement when nothing collides', async () => {
    const { officeLayout, fnv1a, OWN_COLORS } = await load();
    const own = (k) => fnv1a(k) % OWN_COLORS;
    // three folders with three different own colours
    const keys = [];
    for (let i = 0; keys.length < 3; i++) {
      const k = `/p/f${i}`;
      if (!keys.some((o) => own(o) === own(k))) keys.push(k);
    }
    const colorOf = (L, k) => L.groups.find((g) => g.key === k).color;
    const one = officeLayout(slots(d(keys[0]), d(keys[1]), d(keys[2])), HOME);
    const two = officeLayout(slots(null, d(keys[2]), null, d(keys[0]), d(keys[0]), null, d(keys[1])), HOME);
    for (const k of keys) {
      assert.equal(colorOf(one, k), own(k));
      assert.equal(colorOf(two, k), own(k));
    }
  });

  test('a collision takes the next free index, wrapping', async () => {
    const { officeLayout, fnv1a, OWN_COLORS } = await load();
    const own = (k) => fnv1a(k) % OWN_COLORS;
    // two folders that want the same colour
    let a, b;
    for (let i = 0; !b; i++) {
      const k = `/p/c${i}`;
      if (!a) a = k; else if (own(k) === own(a)) b = k;
    }
    const L = officeLayout(slots(d(a), d(b)), HOME);
    assert.equal(L.groups[0].color, own(a), 'the first group (lowest slot) gets its own colour');
    assert.equal(L.groups[1].color, (own(a) + 1) % OWN_COLORS, 'the second takes the next one');
    const swapped = officeLayout(slots(d(b), d(a)), HOME);
    assert.equal(swapped.groups[0].color, own(b));
    assert.equal(swapped.groups[1].color, (own(b) + 1) % OWN_COLORS);
    // two folders that want the last colour: the second wraps to 0
    const nines = [];
    for (let i = 0; nines.length < 2; i++) if (own(`/p/w${i}`) === 9) nines.push(`/p/w${i}`);
    const W = officeLayout(slots(d(nines[0]), d(nines[1])), HOME);
    assert.deepEqual(W.groups.map((g) => g.color), [9, 0]);
  });

  test('the palette has a floor and a chip colour for every desk', async () => {
    const { PALETTE, PLACES } = await load();
    assert.equal(PALETTE.length, PLACES);
    assert.equal(new Set(PALETTE.map((p) => p.chip)).size, PLACES);
    assert.ok(PALETTE.every((p) => typeof p.floor === 'number' && /^#[0-9a-f]{6}$/.test(p.chip)));
  });
});

group('labels', () => {
  test('names: "~" for home, "/" for root, else the last part', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(slots(d(HOME), d('/'), d('/home/f/Projects/claude-office'), d(`${HOME}/`)), HOME);
    assert.deepEqual(L.groups.map((g) => g.name), ['~', '/', 'claude-office']);
  });

  test('two groups with the same last part both show "parent/name"', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(slots(d('/home/f/work/shop'), d('/srv/shop'), d('/home/f/other')), HOME);
    assert.deepEqual(L.groups.map((g) => g.name), ['work/shop', 'srv/shop', 'other']);
    const top = officeLayout(slots(d('/shop'), d('/srv/shop')), HOME);
    assert.deepEqual(top.groups.map((g) => g.name), ['/shop', 'srv/shop']);
  });

  test('the home folder\'s last part does not count as a clash', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(slots(d(HOME), d('/srv/f')), HOME);
    assert.deepEqual(L.groups.map((g) => g.name), ['~', 'f']);
  });

  test('" · N" only for more than one desk', async () => {
    const { officeLayout } = await load();
    const L = officeLayout(slots(d('/p/shop'), d(HOME), d('/p/shop'), d('/p/shop')), HOME);
    assert.deepEqual(L.groups.map((g) => g.text), ['shop · 3', '~']);
  });

  test('the title\'s second line', async () => {
    const { membersLine } = await load();
    assert.equal(membersLine(['Ali', 'Sara', 'Omar']), '3 desks: Ali, Sara, Omar');
    assert.equal(membersLine(['Ali']), '1 desk: Ali');
  });
});

group('when to remake the layout', () => {
  test('the key changes with folders and names, not with other fields', async () => {
    const { layoutKey } = await load();
    const base = layoutKey(slots({ cwd: '/p', name: 'A', running: false }));
    assert.equal(layoutKey(slots({ cwd: '/p', name: 'A', running: true })), base);
    assert.equal(layoutKey(slots({ cwd: '/p/', name: 'A' })), base, 'a trailing "/" is the same folder');
    assert.notEqual(layoutKey(slots({ cwd: '/q', name: 'A' })), base);
    assert.notEqual(layoutKey(slots({ cwd: '/p', name: 'B' })), base);
    assert.notEqual(layoutKey(slots(null, { cwd: '/p', name: 'A' })), base);
    assert.notEqual(layoutKey(slots({ cwd: '/p', name: 'A' }), [1, 0]), base, 'a desk moved by hand');
    const pinned = layoutKey(slots({ cwd: '/p', name: 'A', pinnedAt: 5 }));
    assert.notEqual(pinned, base, 'a pinned desk');
    assert.equal(layoutKey(slots({ cwd: '/p', name: 'A', pinnedAt: 'x' })), base, 'not a pin');
    const two = (a, b) => layoutKey(slots({ cwd: '/p', name: 'A', pinnedAt: a }, { cwd: '/p', name: 'B', pinnedAt: b }));
    assert.notEqual(two(1, 2), two(2, 1), 'pinned in another order');
  });
});

group('Windows paths', () => {
  test('pathParts(): "\\" and "/" divide a Windows path; elsewhere only "/"', async () => {
    const { pathParts } = await load();
    assert.deepEqual(pathParts('C:\\Users\\me\\proj'), ['C:', 'Users', 'me', 'proj']);
    assert.deepEqual(pathParts('C:/Users\\me//proj\\'), ['C:', 'Users', 'me', 'proj']);
    assert.deepEqual(pathParts('\\\\server\\share\\proj'), ['server', 'share', 'proj']);
    assert.deepEqual(pathParts('/home/f/a\\b'), ['home', 'f', 'a\\b'], 'a Unix name may hold "\\"');
    assert.deepEqual(pathParts('/'), []);
    assert.deepEqual(pathParts(''), []);
  });

  test('groupKey(): a trailing "\\" goes; a drive\'s root keeps its "\\"', async () => {
    const { groupKey } = await load();
    assert.equal(groupKey('C:\\Users\\me\\proj'), 'C:\\Users\\me\\proj');
    assert.equal(groupKey('C:\\Users\\me\\proj\\'), 'C:\\Users\\me\\proj');
    assert.equal(groupKey('C:\\Users\\me\\proj\\\\'), 'C:\\Users\\me\\proj');
    assert.equal(groupKey('C:\\'), 'C:\\');
    assert.equal(groupKey('C:/'), 'C:\\');
    assert.equal(groupKey('/p/a\\'), '/p/a\\', 'a Unix path keeps a "\\" at its end');
  });

  test('a folder with and without its trailing "\\" is one group; names as on Unix', async () => {
    const { officeLayout } = await load();
    const home = 'C:\\Users\\me';
    const L = officeLayout(slots(d('C:\\Users\\me\\proj'), d('C:\\Users\\me\\proj\\'), d(home + '\\'), d('C:\\'), d('D:\\work\\proj')), home);
    assert.deepEqual(L.groups.map((g) => g.key), ['C:\\Users\\me\\proj', 'C:\\Users\\me', 'C:\\', 'D:\\work\\proj']);
    assert.deepEqual(L.groups.map((g) => g.name), ['me/proj', '~', 'C:', 'work/proj']);
    assert.deepEqual(L.groups.map((g) => g.text), ['me/proj · 2', '~', 'C:', 'work/proj']);
  });
});
