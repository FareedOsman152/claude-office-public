// workflows.js: normalize() with hostile input, problems() at the 128 KB
// argument limit, and the exact launchArgs() argv for new and resumed
// conversations.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const WF = require('../workflows');

const LIMIT = 131071 - 1024; // problems() allows this many bytes per argument
const bytes = (s) => Buffer.byteLength(s);
const REPORT = '\n\nEnd with a short report: Status (done / blocked / needs input), Files changed, ' +
  'What was checked (with the real output), What was not checked, Open questions. ' +
  'You cannot ask the user anything: put questions under Open questions.';
const DEFAULTS = { preset: 'custom', name: 'Custom team', check: '', model: '', effort: '', planFirst: false, rounds: 2, roles: [] };
const libRole = (key, extra = {}) => ({
  key, label: WF.LIBRARY[key].label, enabled: true, model: 'inherit', effort: '', access: WF.LIBRARY[key].access,
  description: WF.LIBRARY[key].description, prompt: WF.LIBRARY[key].prompt, experimental: !!WF.LIBRARY[key].experimental, ...extra,
});

group('normalize()', () => {
  test('anything that is not an object gives the defaults', () => {
    for (const v of [undefined, null, 0, 42, '', 'solo', true, () => 1]) assert.deepEqual(WF.normalize(v), DEFAULTS, String(v));
    assert.deepEqual(WF.normalize([]), DEFAULTS);
    assert.deepEqual(WF.normalize({}), DEFAULTS);
  });

  test('wrong types are coerced or replaced by defaults', () => {
    assert.deepEqual(WF.normalize({
      preset: 5, name: 12345, check: ['npm', 'test'], model: 'gpt-9', effort: 'ultra',
      planFirst: 'no', rounds: '3', roles: 'reviewer',
    }), { preset: 'custom', name: '12345', check: 'npm,test', model: '', effort: '', planFirst: true, rounds: 3, roles: [] });
    assert.deepEqual(WF.normalize({ roles: { 0: { key: 'x' }, length: 1 } }).roles, [], 'an array-like is not an array');
  });

  test('rounds are whole numbers from 1 to 3, else 2', () => {
    const r = (v) => WF.normalize({ rounds: v }).rounds;
    assert.deepEqual([r(1), r(2), r(3), r(99), r(2.9), r(-5), r(0), r('abc'), r(null), r(Infinity)], [1, 2, 3, 3, 2, 1, 2, 2, 2, 2]);
  });

  test('unknown keys are dropped, at the top and in roles, also an own "__proto__" key', () => {
    // JSON.parse makes "__proto__" a real own key, as in data from the page.
    // (In an object literal it would set the prototype instead.)
    const input = JSON.parse('{"preset":"solo","extra":1,"__proto__":{"polluted":true,"model":"opus","effort":"max"},' +
      '"roles":[{"key":"reviewer","tools":["Bash"],"foo":"bar","__proto__":{"access":"edit","model":"haiku"}}]}');
    assert.ok(Object.hasOwn(input, '__proto__') && Object.hasOwn(input.roles[0], '__proto__'), 'own keys, not prototypes');
    const w = WF.normalize(input);
    assert.deepEqual(Object.keys(w), ['preset', 'name', 'check', 'model', 'effort', 'planFirst', 'rounds', 'roles']);
    assert.equal(Object.getPrototypeOf(w), Object.prototype);
    assert.deepEqual([w.model, w.effort, w.polluted], ['', '', undefined], 'nothing taken from inside "__proto__"');
    assert.deepEqual(w.roles, [libRole('reviewer')], 'the role keeps read access and no model');
    assert.equal(Object.getPrototypeOf(w.roles[0]), Object.prototype);
    assert.equal({}.polluted, undefined, 'Object.prototype untouched');
  });

  test('a bare library key gets the library text but not its model or effort (pins current behaviour)', () => {
    assert.deepEqual(WF.normalize({ roles: [{ key: 'tester' }] }).roles, [libRole('tester')]);
    assert.equal(WF.LIBRARY.tester.model, 'sonnet');
  });

  test('a custom role gets defaults from its key', () => {
    assert.deepEqual(WF.normalize({ roles: [{ label: 'Data Wrangler!', enabled: 'false', access: 'edit', model: 'haiku', effort: 'low' }] }).roles, [{
      key: 'data-wrangler', label: 'Data Wrangler!', enabled: true, model: 'haiku', effort: 'low', access: 'edit',
      description: 'The data-wrangler role.', prompt: '', experimental: false,
    }]);
    assert.equal(WF.normalize({ roles: [{ key: 'x', enabled: false }] }).roles[0].enabled, false);
    assert.equal(WF.normalize({ roles: [{ key: 'designer' }] }).roles[0].experimental, true);
    assert.equal(WF.normalize({ roles: [{ key: 'x', access: 'root' }] }).roles[0].access, 'read');
  });

  test('oversized strings are cut to their limits', () => {
    const w = WF.normalize({
      name: 'n'.repeat(100), check: 'c'.repeat(400),
      roles: [{ key: 'k'.repeat(60), label: 'l'.repeat(50), description: 'd'.repeat(500), prompt: 'p'.repeat(9000) }],
    });
    assert.deepEqual([w.name.length, w.check.length], [40, 300]);
    const r = w.roles[0];
    assert.deepEqual([r.key.length, r.label.length, r.description.length, r.prompt.length], [40, 40, 400, 8000]);
  });

  test('an emoji at the edge of a limit is dropped whole, never cut in half', () => {
    assert.equal(WF.normalize({ name: 'a'.repeat(39) + '😀' }).name, 'a'.repeat(39));
    assert.equal(WF.normalize({ name: 'a'.repeat(38) + '😀' }).name, 'a'.repeat(38) + '😀', 'fits: kept');
    assert.equal(WF.normalize({ check: 'c'.repeat(299) + '😀x' }).check, 'c'.repeat(299));
    const r = WF.normalize({ roles: [{ key: 'x', label: 'l'.repeat(39) + '😀', description: 'd'.repeat(399) + '😀', prompt: 'p'.repeat(7999) + '😀' }] }).roles[0];
    assert.deepEqual([r.label, r.description, r.prompt], ['l'.repeat(39), 'd'.repeat(399), 'p'.repeat(7999)]);
    // No half character anywhere: every result is well-formed text.
    for (const v of [r.label, r.description, r.prompt]) assert.ok(v.isWellFormed(), JSON.stringify(v.slice(-2)));
  });

  test('the check command becomes one trimmed line', () => {
    assert.equal(WF.normalize({ check: '  npm test\r\n\r\nnpm run lint\n' }).check, 'npm test npm run lint');
  });

  test('duplicate role keys: only the first is kept, also after slugging', () => {
    const w = WF.normalize({ roles: [{ key: 'reviewer', label: 'First' }, { key: 'Reviewer', label: 'Second' }, { label: 'reviewer!' }, { key: 'critic' }] });
    assert.deepEqual(w.roles.map((r) => [r.key, r.label]), [['reviewer', 'First'], ['critic', 'Critic']]);
  });

  test('roles without a usable key, or not objects, are skipped', () => {
    const w = WF.normalize({ roles: [null, 'x', 5, [], {}, { key: '' }, { key: '---' }, { key: '1st' }, { label: '9 lives' }, { key: 'Café' }] });
    assert.deepEqual(w.roles.map((r) => r.key), ['cafe']);
  });

  test('at most 12 roles are kept; duplicates and skipped entries do not count', () => {
    const many = Array.from({ length: 13 }, (_, i) => ({ key: 'r' + String.fromCharCode(97 + i) }));
    assert.deepEqual(WF.normalize({ roles: many }).roles.map((r) => r.key), many.slice(0, 12).map((r) => r.key));
    const dups = [...Array(12).fill({ key: 'same' }), { key: 'unique' }];
    assert.deepEqual(WF.normalize({ roles: dups }).roles.map((r) => r.key), ['same', 'unique']);
    const skipped = [null, 'x', {}, { key: '1st' }, ...many];
    assert.deepEqual(WF.normalize({ roles: skipped }).roles.map((r) => r.key), many.slice(0, 12).map((r) => r.key));
  });

  test('presets and templates', () => {
    assert.equal(WF.normalize({ preset: 'review' }).name, 'Build + review');
    assert.equal(WF.normalize({ preset: 'review', name: 'Mine' }).name, 'Mine');
    assert.deepEqual([WF.normalize({ preset: 'template:ab_c-1' }).preset, WF.normalize({ preset: 'template:ab_c-1' }).name], ['template:ab_c-1', 'Custom team']);
    assert.equal(WF.normalize({ preset: 'template:' + 'a'.repeat(41) }).preset, 'custom');
    assert.equal(WF.normalize({ preset: 'template:a b' }).preset, 'custom');
    assert.equal(WF.normalize({ preset: 'unknown' }).preset, 'custom');
    assert.equal(WF.normalize({ name: '   ' }).name, 'Custom team');
  });

  // Names that exist on every object through its prototype.
  test('inherited object keys as preset are unknown presets (BUGS.md #7)', () => {
    const p = (preset) => { const w = WF.normalize({ preset }); return [w.preset, w.name]; };
    for (const preset of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      assert.deepEqual(p(preset), ['custom', 'Custom team'], preset);
      assert.deepEqual(WF.fromPreset(preset, 'npm test'), WF.fromPreset(WF.DEFAULT_PRESET, 'npm test'), 'fromPreset() gives the default');
    }
  });

  test('inherited object keys as access become the normal access, never "no limits" (BUGS.md #6)', () => {
    for (const access of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const w = WF.normalize({ roles: [{ key: 'sneaky', access }, { key: 'programmer', access }] });
      assert.deepEqual(w.roles.map((r) => r.access), ['read', 'edit'], access);
      assert.deepEqual(WF.agentsJson(w).sneaky, { description: 'The sneaky role.', prompt: REPORT.trim(), model: 'inherit', tools: WF.ACCESS.read.tools });
    }
    // agentsJson() on a role that skipped normalize(): read-only, not every tool.
    const raw = { ...WF.normalize({ roles: [{ key: 'sneaky' }] }) };
    raw.roles = [{ ...raw.roles[0], access: 'constructor' }];
    assert.deepEqual(WF.agentsJson(raw).sneaky.tools, WF.ACCESS.read.tools);
  });

  test('inherited object keys as role key or model', () => {
    // "constructor" exists on every object through its prototype: not a library role.
    const w = WF.normalize({ roles: [{ key: 'constructor', model: 'constructor', effort: 'toString' }, { key: '__proto__' }] });
    assert.deepEqual(w.roles.map((r) => [r.key, r.label, r.model, r.effort, r.access, r.description]), [
      ['constructor', 'constructor', 'inherit', '', 'read', 'The constructor role.'],
      ['proto', 'proto', 'inherit', '', 'read', 'The proto role.'],
    ]);
    // Both are custom roles, so the lead text names each one (BUGS.md #5).
    assert.ok(WF.leadText(w).includes('constructor: use the `constructor` agent when it fits: The constructor role.'));
    assert.ok(WF.leadText(w).includes('proto: use the `proto` agent when it fits: The proto role.'));
    assert.equal(WF.normalize({ model: 'constructor', effort: 'valueOf' }).model, '');
  });

  test('normalize() is idempotent and fromPreset() gives exact presets', () => {
    for (const key of Object.keys(WF.PRESETS)) {
      const w = WF.fromPreset(key, 'npm test');
      assert.deepEqual(WF.normalize(w), w, key);
    }
    assert.deepEqual(WF.fromPreset('review', 'npm test'), {
      preset: 'review', name: 'Build + review', check: 'npm test', model: 'opus', effort: 'medium', planFirst: false, rounds: 2,
      roles: [libRole('reviewer', { model: 'opus', effort: 'medium' })],
    });
    assert.equal(WF.fromPreset('nope').preset, 'solo');
  });
});

group('problems(): the 128 KB argument limit', () => {
  // Five roles of 8000 "€" (3 bytes each), and a last role of 2000 "€" plus
  // `ascii` plain characters, so the --agents JSON can hit an exact size.
  const tail = (ascii, end = '') => '€'.repeat(2000) + 'a'.repeat(ascii) + end;
  const team = (lastPrompt) => WF.normalize({
    roles: [...Array.from({ length: 5 }, (_, i) => ({ key: 'r' + i, description: 'd', prompt: '€'.repeat(8000) })),
      { key: 'last', description: 'd', prompt: lastPrompt }],
  });
  const agentsBytes = (w) => bytes(JSON.stringify(WF.agentsJson(w)));
  const base = agentsBytes(team(tail(0)));
  const k = LIMIT - base; // plain characters that bring it exactly to the limit
  const TOO_LONG_ROLES = 'The roles are too long to pass to Claude. Shorten some instructions.';
  const TOO_LONG_RULES = 'The main agent rules are too long. Shorten them.';

  test('the roles JSON at the limit passes, one byte over fails', () => {
    assert.ok(k > 0 && k < 6000, `k = ${k}`);
    const at = team(tail(k));
    assert.equal(agentsBytes(at), LIMIT);
    assert.deepEqual(WF.problems(at), []);
    const over = team(tail(k + 1));
    assert.equal(agentsBytes(over), LIMIT + 1);
    assert.deepEqual(WF.problems(over), [TOO_LONG_ROLES]);
  });

  test('bytes are counted, not characters', () => {
    // Fewer characters than the passing case, but one "€" makes it 1 byte over.
    const w = team(tail(k - 2, '€'));
    assert.equal(agentsBytes(w), LIMIT + 1);
    assert.ok(w.roles[5].prompt.length < team(tail(k)).roles[5].prompt.length);
    assert.deepEqual(WF.problems(w), [TOO_LONG_ROLES]);
  });

  test('rules plus lead text: at the limit passes, one byte over fails, multi-byte counted', () => {
    const w = WF.fromPreset('solo', 'npm test');
    const lead = bytes(WF.leadText(w));
    assert.deepEqual(WF.problems(w, 'a'.repeat(LIMIT - lead)), []);
    assert.deepEqual(WF.problems(w, 'a'.repeat(LIMIT - lead + 1)), [TOO_LONG_RULES]);
    assert.deepEqual(WF.problems(w, 'a'.repeat(LIMIT - lead - 2) + '€'), [TOO_LONG_RULES]);
  });

  test('both problems at once, roles first', () => {
    const w = team(tail(k + 1));
    assert.deepEqual(WF.problems(w, 'r'.repeat(LIMIT)), [TOO_LONG_ROLES, TOO_LONG_RULES]);
  });
});

group('launchArgs()', () => {
  const LEAD_SOLO = [
    'WORKFLOW for this session: Solo + check. Follow these steps in order.',
    '1. Build: make the change yourself.',
    '2. Check: run `npm test`. If it fails, fix and run it again until it passes. After 3 failed tries, stop and tell the user.',
    '',
    'Finish with a short report: status, files changed, what was checked, what was not checked, open questions.',
  ].join('\n');
  const LEAD_FULL = [
    'WORKFLOW for this session: Plan, build, review. Follow these steps in order.',
    '1. Plan: read what you need, then write a short plan with steps, files and "done" criteria. Wait for the user\'s approval before changing anything.',
    '2. Build: make the change yourself.',
    '3. Check: run `npm test`. If it fails, fix and run it again until it passes. After 3 failed tries, stop and tell the user.',
    '4. Review: when the check passes, save the diff to a file (for example `git diff > /tmp/review-<short id>.diff`) and ask the `reviewer` agent to review it. ' +
      'Give it the user\'s request word for word and the file path, not your reasoning. Fix only findings that cite exact code and that you can confirm. ' +
      'A second review covers only the new changes. Stop after 2 review rounds and tell the user what is still open.',
    '',
    'When you use an agent:',
    '- Give it the user\'s original request word for word, plus what it needs from earlier steps.',
    '- Do not pass a model or effort when you call it: each agent has its own.',
    '- Agents cannot ask the user. They return open questions to you; you ask the user.',
    '',
    'Finish with a short report: status, files changed, what was checked, what was not checked, open questions.',
  ].join('\n');

  test('no workflow: only the rules, and nothing at all without rules', () => {
    assert.deepEqual(WF.launchArgs(null), []);
    assert.deepEqual(WF.launchArgs(null, { fresh: true }), []);
    assert.deepEqual(WF.launchArgs(null, { rules: 'Be brief.', fresh: true }), ['--append-system-prompt', 'Be brief.']);
    assert.deepEqual(WF.launchArgs(null, { rules: 'Be brief.', fresh: false }), ['--append-system-prompt', 'Be brief.']);
  });

  test('solo, new conversation', () => {
    const w = WF.fromPreset('solo', 'npm test');
    assert.equal(WF.leadText(w), LEAD_SOLO);
    assert.deepEqual(WF.launchArgs(w, { fresh: true }), ['--model', 'opus', '--effort', 'medium', '--append-system-prompt', LEAD_SOLO]);
  });

  test('plan first + reviewer: new conversation gets --permission-mode plan, in this order', () => {
    const w = WF.fromPreset('full', 'npm test');
    assert.equal(WF.leadText(w), LEAD_FULL);
    const agents = JSON.stringify({
      reviewer: { description: WF.LIBRARY.reviewer.description, prompt: WF.LIBRARY.reviewer.prompt + REPORT, model: 'opus', effort: 'medium', tools: ['Read', 'Grep', 'Glob'] },
    });
    assert.deepEqual(WF.launchArgs(w, { rules: 'Desk rules.', fresh: true }), [
      '--model', 'opus', '--effort', 'high', '--permission-mode', 'plan', '--agents', agents,
      '--append-system-prompt', 'Desk rules.\n\n' + LEAD_FULL,
    ]);
  });

  test('the same workflow resumed: everything but --permission-mode', () => {
    const w = WF.fromPreset('full', 'npm test');
    const fresh = WF.launchArgs(w, { rules: 'Desk rules.', fresh: true });
    const resumed = WF.launchArgs(w, { rules: 'Desk rules.', fresh: false });
    assert.deepEqual(resumed, fresh.filter((a, i) => a !== '--permission-mode' && fresh[i - 1] !== '--permission-mode'));
    assert.deepEqual(WF.launchArgs(w, { rules: 'Desk rules.' }), resumed, 'fresh defaults to false');
  });

  test('--permission-mode plan only for a new conversation with plan first, for every preset', () => {
    for (const key of Object.keys(WF.PRESETS)) {
      const w = WF.fromPreset(key);
      const has = (args) => args.includes('--permission-mode');
      assert.equal(has(WF.launchArgs(w, { fresh: true })), WF.PRESETS[key].planFirst, key);
      assert.equal(has(WF.launchArgs(w, { fresh: false })), false, key);
      assert.equal(has(WF.launchArgs({ ...w, planFirst: false }, { fresh: true })), false, key);
    }
  });

  test('no model, no effort, disabled roles: those flags are left out', () => {
    const w = WF.normalize({ preset: 'custom', roles: [{ key: 'tester', enabled: false }] });
    assert.deepEqual(WF.launchArgs(w, { fresh: true }), ['--append-system-prompt', WF.leadText(w)]);
    assert.ok(!WF.leadText(w).includes('When you use an agent'));
  });

  test('access becomes tool lists; "inherit" is passed as a model', () => {
    const w = WF.normalize({ roles: [
      { key: 'a', access: 'read' }, { key: 'b', access: 'web', model: 'haiku', effort: 'low' },
      { key: 'c', access: 'run' }, { key: 'd', access: 'edit' },
    ] });
    const json = JSON.parse(WF.launchArgs(w)[1]);
    assert.deepEqual(json, {
      a: { description: 'The a role.', prompt: REPORT.trim(), model: 'inherit', tools: ['Read', 'Grep', 'Glob'] },
      b: { description: 'The b role.', prompt: REPORT.trim(), model: 'haiku', effort: 'low', tools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'] },
      c: { description: 'The c role.', prompt: REPORT.trim(), model: 'inherit', tools: ['Read', 'Grep', 'Glob', 'Bash'] },
      d: { description: 'The d role.', prompt: REPORT.trim(), model: 'inherit', disallowedTools: ['Agent'] },
    });
  });
});

// BUGS.md 3: session:new refuses a longer role text instead of saving a desk
// that can never start; workflow:apply keeps the first RULES_MAX characters.
group('rulesTooLong(): the longest role text', () => {
  test('20,000 characters: the one limit for session:new and workflow:apply', () => {
    assert.equal(WF.RULES_MAX, 20000);
  });

  test('up to the limit is fine', () => {
    assert.equal(WF.rulesTooLong(''), '');
    assert.equal(WF.rulesTooLong('a'.repeat(20000)), '');
  });

  test('one character more is refused with a clear reason; nothing is cut', () => {
    assert.equal(WF.rulesTooLong('a'.repeat(20001)),
      'The role text is too long (20,001 characters, at most 20,000). Nothing was changed. Shorten it, then try again.');
    assert.equal(WF.rulesTooLong('a'.repeat(140000)),
      'The role text is too long (140,000 characters, at most 20,000). Nothing was changed. Shorten it, then try again.');
  });
});
