// state.js: the default state, reading state.json (current and pre-profile
// shapes, broken files), its version and the step from unversioned files,
// writing it, findDesk() by id across both profiles, and conversationOf().
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const State = require('../state');

const HOME = '/home/tester';
// Only the keys of main's PROFILES table are used.
const PROFILES = { personal: { label: 'Personal' }, work: { label: 'Work' } };
const EMPTY = { desks: Array(15).fill(null), recentDirs: [HOME], projectDefaults: {}, memo: {}, places: null };
const DEFAULT = { version: 1, active: 'personal', profiles: { personal: EMPTY, work: EMPTY }, templates: [] };
const load = (value) => State.stateFromJson(typeof value === 'string' ? value : JSON.stringify(value), PROFILES, HOME);
const desk = (id, extra = {}) => ({ id, name: 'Desk ' + id, role: 'assistant', color: '#D97757', cwd: '/w', createdAt: 1, ...extra });
const pad = (list) => Array.from({ length: 15 }, (_, i) => list[i] ?? null);

group('default state', () => {
  test('two empty profiles of 15 desks, personal active', () => {
    assert.equal(State.DESK_COUNT, 15);
    assert.deepEqual(State.defaultState(HOME), DEFAULT);
  });

  test('profiles never share arrays or objects', () => {
    const s = State.defaultState(HOME);
    assert.notEqual(s.profiles.personal.desks, s.profiles.work.desks);
    assert.notEqual(s.profiles.personal.recentDirs, s.profiles.work.recentDirs);
    assert.notEqual(s.profiles.personal.memo, s.profiles.work.memo);
    assert.notEqual(State.emptyProfile(HOME).projectDefaults, State.emptyProfile(HOME).projectDefaults);
  });
});

group('stateFromJson()', () => {
  test('text that is not usable JSON keeps the defaults', () => {
    for (const text of ['', '{', 'not json', 'null', '5', '"text"', '[]', 'true']) {
      assert.deepEqual(load(text), DEFAULT, JSON.stringify(text));
    }
  });

  test('the current shape: both profiles, active profile, templates', () => {
    const tpl = { id: 't1', name: 'Mine', workflow: { preset: 'solo' }, createdAt: 5 };
    const s = load({
      active: 'work',
      profiles: {
        work: { desks: [null, desk('w1')], recentDirs: ['/w'], projectDefaults: { '/w': { preset: 'plan' } }, memo: { c1: { role: 'mentor', t: 1 } } },
        personal: { desks: [desk('p1')], recentDirs: ['/p', '/q'] },
        extra: { desks: [desk('x1')] },
      },
      templates: [tpl],
    });
    assert.deepEqual(s, {
      version: 1,
      active: 'work',
      profiles: {
        personal: { desks: pad([desk('p1')]), recentDirs: ['/p', '/q'], projectDefaults: {}, memo: {}, places: null },
        work: { desks: pad([null, desk('w1')]), recentDirs: ['/w'], projectDefaults: { '/w': { preset: 'plan' } }, memo: { c1: { role: 'mentor', t: 1 } }, places: null },
      },
      templates: [tpl],
    });
    assert.deepEqual(Object.keys(s.profiles), ['personal', 'work'], 'profile order does not follow the file');
  });

  test('the pre-profile shape becomes the personal profile', () => {
    const s = load({
      desks: [desk('a'), null, desk('c')], recentDirs: ['/a', '/b'], projectDefaults: { '/a': { preset: 'review' } }, memo: { m: { t: 2 } },
      // pins current behaviour: in this shape "active" and "templates" are not read.
      active: 'work', templates: [{ id: 'old' }],
    });
    assert.deepEqual(s, {
      version: 1,
      active: 'personal',
      profiles: {
        personal: { desks: pad([desk('a'), null, desk('c')]), recentDirs: ['/a', '/b'], projectDefaults: { '/a': { preset: 'review' } }, memo: { m: { t: 2 } }, places: null },
        work: EMPTY,
      },
      templates: [],
    });
  });

  test('desk lists are cut or filled to 15; empty entries become null', () => {
    const many = Array.from({ length: 17 }, (_, i) => desk('d' + i));
    assert.deepEqual(load({ desks: many }).profiles.personal.desks, many.slice(0, 15));
    // a file from when an office had 10 desks: all stay on their numbers
    const ten = many.slice(0, 10);
    assert.deepEqual(load({ version: 1, profiles: { personal: { desks: ten } } }).profiles.personal.desks, pad(ten));
    assert.deepEqual(load({ desks: [0, '', false, desk('x')] }).profiles.personal.desks, pad([null, null, null, desk('x')]));
  });

  test('bad profile fields fall back to their defaults', () => {
    const p = load({ profiles: { personal: { desks: 'x', recentDirs: [], projectDefaults: null, memo: 'm' }, work: 7 } }).profiles;
    assert.deepEqual(p, { personal: EMPTY, work: EMPTY });
    assert.deepEqual(load({ desks: {}, recentDirs: 'a', projectDefaults: 3, memo: false }).profiles.personal, EMPTY);
    // A list is not a table: new entries in it would not be saved.
    assert.deepEqual(load({ projectDefaults: [1], memo: [2] }).profiles.personal, EMPTY);
    assert.deepEqual(load({ profiles: { work: { projectDefaults: [], memo: [] } } }).profiles.work, EMPTY);
  });

  test('places: kept when every desk has its own, else dropped', () => {
    const places = Array.from({ length: 15 }, (_, i) => 14 - i);
    const read = (v) => load({ profiles: { personal: { places: v } } }).profiles.personal.places;
    assert.deepEqual(read(places), places);
    for (const bad of [places.slice(1), [...places, 15], [13, ...places.slice(1)], [15, ...places.slice(1)], [-1, ...places.slice(1)],
      [0.5, ...places.slice(1)], places.map(String), 'x', { length: 15 }, null]) {
      assert.equal(read(bad), null, JSON.stringify(bad));
    }
  });

  test('an unknown active profile or bad templates keep the defaults', () => {
    assert.equal(load({ profiles: {}, active: 'boss' }).active, 'personal');
    assert.deepEqual(load({ profiles: {}, templates: { a: 1 } }).templates, []);
    assert.deepEqual(load({ profiles: true }), DEFAULT);
  });

  test('an inherited key as active profile falls back to personal (BUGS.md #8)', () => {
    for (const active of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      assert.equal(load({ profiles: {}, active }).active, 'personal', active);
    }
    assert.equal(load({ profiles: {}, active: 'work' }).active, 'work');
  });
});

group('findDesk()', () => {
  const state = () => {
    const s = State.defaultState(HOME);
    s.profiles.personal.desks[3] = desk('p3');
    s.profiles.work.desks[0] = desk('w0');
    s.profiles.work.desks[3] = desk('shared');
    s.profiles.personal.desks[7] = desk('shared');
    s.profiles.work.desks[5] = { name: 'no id' };
    return s;
  };

  test('finds a desk by id in either profile, whichever is active', () => {
    const s = state();
    s.active = 'work';
    assert.deepEqual(State.findDesk(s, 'p3'), { key: 'personal', slot: 3, desk: desk('p3') });
    assert.deepEqual(State.findDesk(s, 'w0'), { key: 'work', slot: 0, desk: desk('w0') });
    assert.equal(State.findDesk(s, 'p3').desk, s.profiles.personal.desks[3], 'the same object, not a copy');
  });

  test('slot numbers do not identify a desk', () => {
    const s = state();
    // Slot 3 holds different desks in the two profiles.
    assert.equal(State.findDesk(s, 'p3').key, 'personal');
    assert.equal(State.findDesk(s, 3), null);
    assert.equal(State.findDesk(s, '3'), null);
  });

  test('the same id in both profiles: personal comes first', () => {
    assert.deepEqual(State.findDesk(state(), 'shared'), { key: 'personal', slot: 7, desk: desk('shared') });
  });

  test('a missing or empty id finds nothing, even a desk without an id', () => {
    const s = state();
    for (const id of ['nope', undefined, null, '', 0]) assert.equal(State.findDesk(s, id), null, String(id));
  });
});

group('conversationOf()', () => {
  test('a desk holds its resumeId once it has one, else its own id', () => {
    assert.equal(State.conversationOf({ id: 'desk' }), 'desk');
    assert.equal(State.conversationOf({ id: 'desk', resumeId: undefined }), 'desk');
    assert.equal(State.conversationOf({ id: 'desk', resumeId: 'after-clear' }), 'after-clear');
  });
});

group('a desk without a name or a colour (state.json edited by hand)', () => {
  const desks = (value) => load(value).profiles.personal.desks;
  const { PALETTE } = State;

  test('BUGS.md: no name, or a name that is not text, becomes "Session", as for a new desk', () => {
    const list = desks({ desks: [desk('a', { name: undefined }), desk('b', { name: '' }), desk('c', { name: '  ' }), desk('d', { name: 7 }), desk('e', { name: null })] });
    assert.deepEqual(list.slice(0, 5).map((d) => d.name), ['Session', 'Session', 'Session', 'Session', 'Session']);
  });

  test('BUGS.md: no colour gets one from the palette that no other desk of the profile wears', () => {
    const list = desks({ desks: [desk('a', { color: PALETTE[0] }), desk('b', { color: undefined }), desk('c', { color: PALETTE[1] }), desk('d', { color: '' }), desk('e', { color: 5 })] });
    assert.deepEqual(list.slice(0, 5).map((d) => d.color), [PALETTE[0], PALETTE[2], PALETTE[1], PALETTE[3], PALETTE[4]]);
  });

  test('each profile is filled on its own', () => {
    const s = load({ profiles: { personal: { desks: [desk('p', { color: undefined })] }, work: { desks: [desk('w', { color: undefined })] } } });
    assert.equal(s.profiles.personal.desks[0].color, PALETTE[0]);
    assert.equal(s.profiles.work.desks[0].color, PALETTE[0]);
  });

  test('the first free colour in palette order (15 desks, 16 colours: one is always free)', () => {
    const list = Array.from({ length: 15 }, (_, i) => desk('d' + i, { color: PALETTE[i] }));
    list[3] = desk('x', { color: undefined });
    const out = desks({ desks: list });
    assert.equal(out[3].color, PALETTE[3]);
    for (let i = 0; i < 15; i++) list[i] = desk('d' + i, { color: i === 14 ? undefined : PALETTE[0] });
    assert.equal(desks({ desks: list })[14].color, PALETTE[1]);
  });

  test('a desk with both keeps them, and the other fields stay as they are', () => {
    const d = desk('a', { name: 'Mine', color: 'tomato', roleLabel: 'X', extra: 1 });
    assert.deepEqual(desks({ desks: [d] })[0], d);
    assert.deepEqual(desks({ desks: [desk('b', { name: undefined, color: undefined })] })[0], { ...desk('b'), name: 'Session', color: PALETTE[0] });
  });
});

group('state.json version', () => {
  // load() with the warnings collected instead of logged.
  function read(value) {
    const warnings = [];
    const state = State.stateFromJson(typeof value === 'string' ? value : JSON.stringify(value), PROFILES, HOME, { warn: (m) => warnings.push(m) });
    return { state, warnings };
  }
  const PROFILE_FILE = {
    active: 'work',
    profiles: { personal: { desks: [desk('p1')], recentDirs: ['/p'] }, work: { desks: [null, desk('w1')], recentDirs: ['/w'] } },
    templates: [{ id: 't', name: 'T', workflow: {} }],
  };
  const PROFILE_STATE = {
    version: 1, active: 'work',
    profiles: {
      personal: { ...EMPTY, desks: pad([desk('p1')]), recentDirs: ['/p'] },
      work: { ...EMPTY, desks: pad([null, desk('w1')]), recentDirs: ['/w'] },
    },
    templates: [{ id: 't', name: 'T', workflow: {} }],
  };
  const OLD_FILE = { desks: [desk('a'), null, desk('c')], recentDirs: ['/a'], memo: { m: { t: 2 } } };
  const OLD_STATE = { ...DEFAULT, profiles: { personal: { ...EMPTY, desks: pad([desk('a'), null, desk('c')]), recentDirs: ['/a'], memo: { m: { t: 2 } } }, work: EMPTY } };

  test('this app writes version 1; the default state has it, as the first key', () => {
    assert.equal(State.STATE_VERSION, 1);
    assert.deepEqual(Object.keys(State.defaultState(HOME)), ['version', 'active', 'profiles', 'templates']);
  });

  test('a file without a version, with profiles, is read as before and becomes version 1', () => {
    const { state, warnings } = read(PROFILE_FILE);
    assert.deepEqual(state, PROFILE_STATE);
    assert.deepEqual(warnings, []);
  });

  test('a file without a version, from before profiles, becomes the personal profile', () => {
    const { state, warnings } = read(OLD_FILE);
    assert.deepEqual(state, OLD_STATE);
    assert.deepEqual(warnings, []);
  });

  test('the step from 0 to 1 on its own, for both shapes', () => {
    assert.equal(State.MIGRATIONS.length, State.STATE_VERSION);
    assert.deepEqual(State.MIGRATIONS[0]({ profiles: { work: {} }, active: 'work', x: 1 }), { profiles: { work: {} }, active: 'work', x: 1, version: 1 });
    assert.deepEqual(State.MIGRATIONS[0](OLD_FILE), { version: 1, profiles: { personal: OLD_FILE } });
  });

  test('version 1 round trip: the saved text reads back as the same state, and writes the same text', () => {
    const { state } = read(PROFILE_FILE);
    state.profiles.work.projectDefaults['/w'] = { preset: 'plan' };
    state.profiles.personal.memo.c = { role: 'mentor', t: 3 };
    const text = State.stateToJson(state);
    assert.equal(text, JSON.stringify(state, null, 2), 'two-space JSON, as before');
    assert.equal(JSON.parse(text).version, 1);
    assert.deepEqual(Object.keys(JSON.parse(text))[0], 'version');
    const again = read(text);
    assert.deepEqual(again.state, state);
    assert.deepEqual(again.warnings, []);
    assert.equal(State.stateToJson(again.state), text);
  });

  test('saving always writes this app\'s version, also for a state without one', () => {
    const { version, ...noVersion } = State.defaultState(HOME);
    assert.equal(JSON.parse(State.stateToJson(noVersion)).version, 1);
    assert.equal(JSON.parse(State.stateToJson({ ...noVersion, version: 7 })).version, 1);
  });

  test('a newer version: read what we can, keep every desk, and warn', () => {
    const { state, warnings } = read({ ...PROFILE_FILE, version: 2, newField: { x: 1 } });
    assert.deepEqual(state, PROFILE_STATE);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /version 2/);
    // a newer file without profiles: its desks are still kept, as personal
    const old = read({ ...OLD_FILE, version: 9 });
    assert.deepEqual(old.state, OLD_STATE);
    assert.equal(old.warnings.length, 1);
  });

  test('a broken version value: read by its shape, and warn', () => {
    for (const version of ['1', null, 1.5, 0, -1, true, {}, []]) {
      const a = read({ ...PROFILE_FILE, version });
      assert.deepEqual(a.state, PROFILE_STATE, JSON.stringify(version));
      assert.equal(a.warnings.length, 1, JSON.stringify(version));
      assert.match(a.warnings[0], /broken version/);
      const b = read({ ...OLD_FILE, version });
      assert.deepEqual(b.state, OLD_STATE, JSON.stringify(version));
      assert.equal(b.warnings.length, 1);
    }
  });

  test('version 1 is read as profiles only (this app never writes it without them)', () => {
    const { state, warnings } = read({ ...OLD_FILE, version: 1 });
    assert.deepEqual(state, DEFAULT);
    assert.deepEqual(warnings, []);
  });

  test('a file that is not an object: the defaults, no warning', () => {
    for (const text of ['null', '5', '"text"', '[]', 'true', '{']) {
      const { state, warnings } = read(text);
      assert.deepEqual(state, DEFAULT, text);
      assert.deepEqual(warnings, [], text);
    }
  });
});

// BUGS.md 2 and the minor "newer version" entry: a state.json that cannot be
// used as it is gets an untouched copy before the first save, and the user is
// told once.
group('a state.json that cannot be used as it is', () => {
  const fs = require('fs');
  const path = require('path');
  const { tmpFor } = require('./helpers');
  const NOW = Date.UTC(2026, 11, 16, 20, 34, 5, 678);

  test('stateProblem(): broken text, not an object, a newer version, or nothing', () => {
    for (const text of ['{"profiles": {},}', '', 'null', '42', '"x"', 'true', '[]', '[{"desks": []}]']) {
      assert.equal(State.stateProblem(text), 'broken', text);
    }
    assert.equal(State.stateProblem('{"version": 2, "profiles": {}}'), 'v2');
    assert.equal(State.stateProblem('{"version": 1, "profiles": {}}'), '');
    assert.equal(State.stateProblem('{"desks": []}'), '', 'an old file without a version is read as before');
    assert.equal(State.stateProblem('{"version": "2"}'), '', 'a broken version is read by its shape, as before');
  });

  test('keepCopy(): an untouched copy next to the file, named by the problem and the time', (t) => {
    const file = path.join(tmpFor(t), 'state.json');
    fs.writeFileSync(file, '{"broken": ');
    const copy = State.keepCopy(file, 'broken', NOW);
    assert.equal(copy, file + '.broken-2026-12-16T20-34-05Z');
    assert.equal(fs.readFileSync(copy, 'utf8'), '{"broken": ');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"broken": ');
    assert.equal(State.keepCopy(file, 'v2', NOW), file + '.v2-2026-12-16T20-34-05Z');
  });

  test('keepCopy(): never over an older copy', (t) => {
    const file = path.join(tmpFor(t), 'state.json');
    fs.writeFileSync(file, 'new');
    fs.writeFileSync(file + '.broken-2026-12-16T20-34-05Z', 'old');
    const copy = State.keepCopy(file, 'broken', NOW);
    assert.equal(copy, file + '.broken-2026-12-16T20-34-05Z-2');
    assert.equal(fs.readFileSync(file + '.broken-2026-12-16T20-34-05Z', 'utf8'), 'old');
    assert.equal(fs.readFileSync(copy, 'utf8'), 'new');
  });

  test('keepCopy(): throws when no copy can be made', (t) => {
    const file = path.join(tmpFor(t), 'state.json');
    assert.throws(() => State.keepCopy(file, 'broken', NOW), { code: 'ENOENT' });
  });

  test('stateNotice(): what happened, that conversations are safe, and the copy', () => {
    const home = '/home/tester';
    const file = home + '/.config/Claude Office/state.json';
    assert.equal(State.stateNotice({ problem: 'broken', file, copy: file + '.broken-X', home }),
      'The saved desks could not be read, so the office starts empty. Conversations are not affected. ' +
      'The old file is kept, untouched, as ~/.config/Claude Office/state.json.broken-X.');
    assert.equal(State.stateNotice({ problem: 'v2', file, copy: file + '.v2-X', home }),
      'The saved desks are from a newer version of Claude Office. This version uses what it can read. Conversations are not affected. ' +
      'The file is kept, untouched, as ~/.config/Claude Office/state.json.v2-X.');
    assert.equal(State.stateNotice({ problem: 'broken', file, error: 'EACCES', home }),
      'The saved desks could not be read, so the office starts empty. Conversations are not affected. ' +
      'No copy of the file could be made (EACCES), so nothing is saved while the app runs: ~/.config/Claude Office/state.json stays as it is.');
  });
});
