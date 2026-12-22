// desks.js: which desk a new session takes, its colour, and putting a desk in
// its slot (the session:new and session:openExisting handlers in main.js).
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const State = require('../state');
const Desks = require('../desks');

const HOME = '/home/tester';
const { PALETTE } = Desks;
const desk = (id, extra = {}) => ({ id, name: 'Desk ' + id, color: PALETTE[0], createdAt: 100, ...extra });
// A state whose active profile has these desks (by slot).
function stateWith(list, { active = 'personal' } = {}) {
  const s = State.defaultState(HOME);
  s.active = active;
  list.forEach((d, i) => { s.profiles[active].desks[i] = d; });
  return s;
}
const full = () => Array.from({ length: 15 }, (_, i) => desk('d' + i, { color: PALETTE[i], createdAt: 1000 + i }));
const first = () => 0;          // random() that picks the first colour of the pool
const last = () => 0.999999;    // ... and the last one

group('pickDesk()', () => {
  test('a desk number 0–14 asked for is used as it is, even if taken', () => {
    const s = stateWith(full());
    for (const n of [0, 9, 14]) assert.equal(Desks.pickDesk(s, n), n);
  });

  test('else the first empty desk', () => {
    assert.equal(Desks.pickDesk(stateWith([]), null), 0);
    assert.equal(Desks.pickDesk(stateWith([desk('a'), desk('b'), null, desk('d')]), undefined), 2);
  });

  test('a number that is not a desk is ignored', () => {
    const s = stateWith([desk('a'), desk('b')]);
    for (const n of [-1, 15, 1.5, '3', NaN, null, undefined, {}]) assert.equal(Desks.pickDesk(s, n), 2, String(n));
  });

  test('all desks taken: the oldest session, the first one on a tie', () => {
    const list = full();
    assert.equal(Desks.pickDesk(stateWith(list), null), 0);
    list[6].createdAt = 5;
    assert.equal(Desks.pickDesk(stateWith(list), null), 6);
    list[3].createdAt = 5;
    assert.equal(Desks.pickDesk(stateWith(list), null), 3);
  });

  test('all desks taken: a desk to keep is passed over, unless every desk is one', () => {
    const list = full();
    assert.equal(Desks.pickDesk(stateWith(list), null, new Set(['d0'])), 1);
    list[6].createdAt = 5;
    assert.equal(Desks.pickDesk(stateWith(list), null, new Set(['d6', 'd0'])), 1);
    assert.equal(Desks.pickDesk(stateWith(list), null, new Set(list.map((d) => d.id))), 6);
    // Only when none is empty, and never instead of a number asked for.
    assert.equal(Desks.pickDesk(stateWith([desk('a'), null]), null, new Set(['a'])), 1);
    assert.equal(Desks.pickDesk(stateWith(list), 6, new Set(['d6'])), 6);
  });

  test('all desks taken: a pinned desk is passed over while another can go', () => {
    const list = full();
    list[0].pinnedAt = 1;
    assert.equal(Desks.pickDesk(stateWith(list), null), 1);
    // Neither pinned nor to keep; then not to keep; then any.
    assert.equal(Desks.pickDesk(stateWith(list), null, new Set(['d1'])), 2);
    for (const d of list) if (d.id !== 'd5') d.pinnedAt = 1;
    assert.equal(Desks.pickDesk(stateWith(list), null), 5);
    assert.equal(Desks.pickDesk(stateWith(list), null, new Set(['d5', 'd0'])), 1, 'pinned rather than one to keep');
    assert.equal(Desks.pickDesk(stateWith(list), null, new Set(list.map((d) => d.id))), 0);
    // A desk asked for is used even if it is pinned; a broken pin is none.
    assert.equal(Desks.pickDesk(stateWith(list), 3), 3);
    list[0].pinnedAt = 'yes';
    assert.equal(Desks.pickDesk(stateWith(list), null), 0);
  });

  test('all desks taken: an important desk is passed over like a pinned one', () => {
    const list = full();
    list[0].starred = true;
    list[1].pinnedAt = 1;
    assert.equal(Desks.pickDesk(stateWith(list), null), 2);
    assert.equal(Desks.pickDesk(stateWith(list), null, new Set(['d2'])), 3);
    for (const d of list) d.starred = true;
    assert.equal(Desks.pickDesk(stateWith(list), null), 0, 'all are marked: the oldest');
    list[4].starred = 'yes';
    assert.equal(Desks.pickDesk(stateWith(list), null), 4, 'only true is a star');
  });

  test('only the active profile counts', () => {
    const s = stateWith([desk('w0')], { active: 'work' });
    s.profiles.personal.desks = full();
    assert.equal(Desks.pickDesk(s, null), 1);
  });
});

group('markDesk()', () => {
  test('pin and unpin; a desk that is pinned already keeps its time', () => {
    const d = desk('a');
    assert.equal(Desks.markDesk(d, { pinned: true }, 500), true);
    assert.equal(d.pinnedAt, 500);
    assert.equal(Desks.markDesk(d, { pinned: true }, 900), true);
    assert.equal(d.pinnedAt, 500);
    assert.equal(Desks.markDesk(d, { pinned: false }, 950), true);
    assert.deepEqual(d, desk('a'), 'nothing is left of it');
    d.pinnedAt = 'broken';
    Desks.markDesk(d, { pinned: true }, 1000);
    assert.equal(d.pinnedAt, 1000);
  });

  test('star and unstar; one mark leaves the other as it is', () => {
    const d = desk('a');
    assert.equal(Desks.markDesk(d, { starred: true }, 500), true);
    assert.deepEqual(d, desk('a', { starred: true }));
    assert.equal(Desks.markDesk(d, { pinned: true }, 600), true);
    assert.deepEqual(d, desk('a', { starred: true, pinnedAt: 600 }));
    assert.equal(Desks.markDesk(d, { starred: false }, 700), true);
    assert.deepEqual(d, desk('a', { pinnedAt: 600 }));
    assert.equal(Desks.markDesk(d, { starred: true, pinned: false }, 800), true);
    assert.deepEqual(d, desk('a', { starred: true }));
  });

  test('anything else is refused and changes nothing', () => {
    const d = desk('a', { pinnedAt: 5 });
    for (const bad of [undefined, null, 'pinned', 1, [], {}, { pinned: 0 }, { pinned: 'false' }, { pinned: null }, { other: true },
      { starred: 1 }, { starred: true, pinned: 'no' }, { starred: null, pinned: false }]) {
      assert.equal(Desks.markDesk(d, bad, 9), false, JSON.stringify(bad));
    }
    assert.deepEqual(d, desk('a', { pinnedAt: 5 }));
  });
});

group('pickColor()', () => {
  test('a colour no other desk wears', () => {
    const s = stateWith([desk('a', { color: PALETTE[0] }), desk('b', { color: PALETTE[1] })]);
    assert.equal(Desks.pickColor(s, 2, first), PALETTE[2]);
    assert.equal(Desks.pickColor(s, 2, last), PALETTE[15]);
  });

  test('random() picks from the free colours, in palette order', () => {
    const s = stateWith([desk('a', { color: PALETTE[0] }), desk('b', { color: PALETTE[2] })]);
    // free: 1, 3, 4, … 15 (14 colours)
    assert.equal(Desks.pickColor(s, 5, () => 0.1), PALETTE[3]);
    assert.equal(Desks.pickColor(s, 5, () => 0.5), PALETTE[9]);
  });

  test('never the colour the desk in that slot has now', () => {
    const s = stateWith([desk('a', { color: PALETTE[0] })]);
    assert.equal(Desks.pickColor(s, 0, first), PALETTE[1]);
    // its own colour does not count as used by another desk
    assert.equal(Desks.pickColor(stateWith([desk('a', { color: PALETTE[5] })]), 0, first), PALETTE[0]);
  });

  test('15 desks, 16 colours: there is always a free colour', () => {
    // So the "every colour is worn" fallback cannot be reached today.
    const list = Array.from({ length: 15 }, (_, i) => desk('d' + i, { color: PALETTE[i] }));
    const s = stateWith(list);
    assert.equal(Desks.pickColor(s, 0, first), PALETTE[15]);
    assert.equal(Desks.pickColor(s, 0, last), PALETTE[15]);
    for (const d of s.profiles.personal.desks) d.color = PALETTE[3];
    // all wear the same colour: any colour but that one
    assert.equal(Desks.pickColor(s, 0, first), PALETTE[0]);
    assert.equal(Desks.pickColor(s, 3, last), PALETTE[15]);
    assert.equal(Desks.pickColor(s, 3, () => 0.15), PALETTE[2]);
    assert.equal(Desks.pickColor(s, 3, () => 0.21), PALETTE[4]);
  });

  test('the other profile\'s colours do not count', () => {
    const s = stateWith([]);
    s.profiles.work.desks[0] = desk('w', { color: PALETTE[0] });
    assert.equal(Desks.pickColor(s, 0, first), PALETTE[0]);
  });
});

group('placeDesk()', () => {
  const NEW = { name: 'Fresh', role: 'assistant', roleLabel: 'General Assistant', customPrompt: '', workflow: null };

  test('a new desk in an empty slot: saved fields in order, nothing evicted', () => {
    const s = stateWith([desk('a', { color: PALETTE[0] })]);
    const r = Desks.placeDesk(s, { slot: 1, id: 'new-id', fields: NEW, cwd: '/w', now: 5000, random: first });
    assert.deepEqual(r, { slot: 1, id: 'new-id', evicted: null });
    const d = s.profiles.personal.desks[1];
    assert.deepEqual(d, { id: 'new-id', ...NEW, color: PALETTE[1], cwd: '/w', createdAt: 5000, lastOpenedAt: null });
    assert.deepEqual(Object.keys(d), ['id', 'name', 'role', 'roleLabel', 'customPrompt', 'workflow', 'color', 'cwd', 'createdAt', 'lastOpenedAt']);
  });

  test('an existing conversation: resumeId comes second', () => {
    const s = stateWith([]);
    const fields = { resumeId: 'conv', name: 'Old talk', role: 'mentor', roleLabel: 'Mentor', customPrompt: '', workflow: null };
    Desks.placeDesk(s, { slot: 0, id: 'desk-id', fields, cwd: '/p', now: 7, random: first });
    assert.deepEqual(Object.keys(s.profiles.personal.desks[0]),
      ['id', 'resumeId', 'name', 'role', 'roleLabel', 'customPrompt', 'workflow', 'color', 'cwd', 'createdAt', 'lastOpenedAt']);
    assert.equal(s.profiles.personal.desks[0].resumeId, 'conv');
  });

  test('a taken slot: the old desk is returned, and the new colour is not its colour', () => {
    const old = desk('old', { color: PALETTE[0] });
    const s = stateWith([old]);
    const r = Desks.placeDesk(s, { slot: 0, id: 'n', fields: NEW, cwd: '/w', now: 1, random: first });
    assert.equal(r.evicted, old, 'the same object');
    assert.equal(s.profiles.personal.desks[0].color, PALETTE[1]);
  });

  test('only the active profile changes', () => {
    const s = stateWith([], { active: 'work' });
    const before = JSON.stringify(s.profiles.personal);
    Desks.placeDesk(s, { slot: 0, id: 'n', fields: NEW, cwd: '/w', now: 1, random: first });
    assert.equal(s.profiles.work.desks[0].id, 'n');
    assert.equal(JSON.stringify(s.profiles.personal), before);
  });

  test('the folder goes first in the recent folders, once, at most 8', () => {
    const s = stateWith([]);
    const p = s.profiles.personal;
    assert.deepEqual(p.recentDirs, [HOME]);
    Desks.placeDesk(s, { slot: 0, id: 'a', fields: NEW, cwd: '/a', now: 1, random: first });
    assert.deepEqual(p.recentDirs, ['/a', HOME]);
    Desks.placeDesk(s, { slot: 1, id: 'b', fields: NEW, cwd: HOME, now: 1, random: first });
    assert.deepEqual(p.recentDirs, [HOME, '/a']);
    p.recentDirs = ['/1', '/2', '/3', '/4', '/5', '/6', '/7', '/8'];
    Desks.placeDesk(s, { slot: 2, id: 'c', fields: NEW, cwd: '/new', now: 1, random: first });
    assert.deepEqual(p.recentDirs, ['/new', '/1', '/2', '/3', '/4', '/5', '/6', '/7']);
    Desks.placeDesk(s, { slot: 3, id: 'd', fields: NEW, cwd: '/5', now: 1, random: first });
    assert.deepEqual(p.recentDirs, ['/5', '/new', '/1', '/2', '/3', '/4', '/6', '/7']);
  });
});

group('pickWorkflow(): the workflow of a new desk', () => {
  const WF = require('../workflows');
  const DEF = { preset: 'review', name: 'Build + review', check: 'make check', model: 'opus', effort: 'high', roles: [{ key: 'reviewer' }] };
  const TPL = { id: 't1', name: 'My team', workflow: { preset: 'custom', name: 'ignored', check: 'tpl check', roles: [{ key: 'tester' }] } };
  function st({ active = 'personal', def = true } = {}) {
    const s = State.defaultState(HOME);
    s.active = active;
    if (def) s.profiles[active].projectDefaults['/p'] = JSON.parse(JSON.stringify(DEF));
    s.templates = [JSON.parse(JSON.stringify(TPL))];
    return s;
  }
  const pick = (s, choice, cwd = '/p', check) => Desks.pickWorkflow(s, choice, cwd, check);

  test('"none" is Normal Claude, even with a folder default and a check', () => {
    assert.equal(pick(st(), 'none', '/p', 'npm test'), null);
  });

  test('a preset key gives that preset', () => {
    assert.deepEqual(pick(st(), 'plan'), WF.fromPreset('plan'));
    assert.deepEqual(pick(st({ def: false }), 'solo', '/elsewhere'), WF.fromPreset('solo'));
  });

  test('a check command replaces the workflow\'s own, cleaned like normalize()', () => {
    assert.equal(pick(st(), 'plan', '/p', 'npm test').check, 'npm test');
    assert.equal(pick(st(), 'plan', '/p', '  a\nb  ').check, 'a b');
    assert.equal(pick(st(), 'plan', '/p', 'x'.repeat(400)).check, 'x'.repeat(300));
    assert.equal(pick(st(), 'project', '/p', 'npm test').check, 'npm test');
    assert.equal(pick(st(), 'template:t1', '/p', 'npm test').check, 'npm test');
  });

  test('a blank or non-text check keeps the workflow\'s own', () => {
    for (const check of ['', '   ', 5, null, undefined, ['npm test']]) {
      assert.equal(pick(st(), 'project', '/p', check).check, 'make check', JSON.stringify(check));
      assert.equal(pick(st(), 'plan', '/p', check).check, '', JSON.stringify(check));
    }
  });

  test('"template:<id>": the template, with its own name and that preset key', () => {
    const w = pick(st(), 'template:t1');
    assert.deepEqual(w, WF.normalize({ ...TPL.workflow, preset: 'template:t1', name: 'My team' }));
    assert.equal(w.name, 'My team');
    assert.equal(w.preset, 'template:t1');
    assert.equal(w.check, 'tpl check');
  });

  test('templates are shared: found from the work profile too', () => {
    assert.equal(pick(st({ active: 'work' }), 'template:t1').name, 'My team');
  });

  test('"project": the folder\'s default', () => {
    assert.deepEqual(pick(st(), 'project'), WF.normalize(DEF));
    assert.equal(pick(st({ def: false }), 'project'), null);
    assert.equal(pick(st(), 'project', '/other'), null);
  });

  test('an unknown or missing choice: the folder\'s default, else Normal Claude', () => {
    for (const choice of [undefined, null, '', 'nope', 'template:gone', 5]) {
      assert.deepEqual(pick(st(), choice), WF.normalize(DEF), String(choice));
      assert.equal(pick(st({ def: false }), choice), null, String(choice));
    }
  });

  test('only the active profile\'s folder defaults count', () => {
    const s = st({ active: 'work', def: false });
    s.profiles.personal.projectDefaults['/p'] = DEF;
    assert.equal(pick(s, 'project'), null);
    assert.equal(pick(s, undefined), null);
  });

  test('the result is a copy: the saved default is not changed', () => {
    const s = st();
    const w = pick(s, 'project', '/p', 'npm test');
    w.roles.length = 0;
    assert.deepEqual(s.profiles.personal.projectDefaults['/p'], DEF);
  });

  test('an inherited key as preset is an unknown choice (BUGS.md #7)', () => {
    for (const choice of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      assert.deepEqual(pick(st(), choice), WF.normalize(DEF), choice);
      assert.equal(pick(st({ def: false }), choice), null, choice);
    }
  });
});
