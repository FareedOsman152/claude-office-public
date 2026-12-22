// agents.js: Tail, describe(), apply() and SessionWatch, against transcript
// fixtures in test/fixtures/. The expected tables below were written by hand
// from the code, record by record. They pin today's behaviour; rows marked
// "pins current behaviour" look odd but are what the code does now.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Tail, describe, apply, newAgent, SessionWatch, unrecognised } = require('../agents');
const { tmpFor, writeJsonl, appendJsonl, readFixture, fixturePath, T, advance, setMtime, line } = require('./helpers');
const { bigTranscript } = require('./fixtures/big-transcript');

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const BIG_FILE = 4 * 1024 * 1024;
const TAIL_BYTES = 1536 * 1024;
const QUIET_MS = 15 * 60e3;

const mockTime = (t, now = NOW) => t.mock.timers.enable({ apis: ['setInterval', 'Date'], now });

// The parts of an agent the tables check. hist has one letter per history
// entry: o = still open, d = done, x = done with an error.
const view = (ret, a) => ({
  ret, status: a.status, cur: [a.current.cat, a.current.label, a.current.detail, a.current.t],
  pending: [...a.pending.keys()], tools: a.toolCount, finished: a.finished, endedAt: a.endedAt,
  startedAt: a.startedAt, lastAt: a.lastAt, model: a.model,
  hist: a.history.map((h) => (h.done ? (h.error ? 'x' : 'd') : 'o')).join(''),
});
// One table row: S(return value, status, current [cat, label, detail, t],
// open call ids, toolCount, R(startedAt, lastAt, model, hist, finished, endedAt)).
const S = (ret, status, cur, pending, tools, more) => ({ ret, status, cur, pending, tools, ...more });
const R = (startedAt, lastAt, model, hist, finished = false, endedAt = null) => ({ startedAt, lastAt, model, hist, finished, endedAt });
const R0 = R(null, null, '', ''); // a new agent
const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const THINK = (s) => ['think', 'Thinking', '', T(s)];
const WAIT = (s) => ['idle', 'Waiting for you', '', T(s)];
const IDLE_NOW = ['idle', 'Waiting for you', '', NOW];

// Apply each record and compare the state after it with its table row.
function runTable(agent, recs, rows, session = null, extra = null) {
  assert.equal(recs.length, rows.length, 'one table row per record');
  recs.forEach((rec, i) => {
    const ret = apply(agent, rec, session);
    assert.deepEqual(view(ret, agent), rows[i], `state after record ${i}`);
    if (extra) extra(i);
  });
}

// ================================================================== Tail ====
group('Tail', () => {
  test('missing file gives nothing, then the whole file once it exists', (t) => {
    const dir = tmpFor(t);
    const file = path.join(dir, 's.jsonl');
    const tail = new Tail(file);
    assert.deepEqual(tail.read(), []);
    assert.equal(tail.pos, 0);
    writeJsonl(file, [{ n: 1 }, { n: 2 }]);
    assert.deepEqual(tail.read(), [{ n: 1 }, { n: 2 }]);
    assert.deepEqual(tail.read(), [], 'nothing new');
    appendJsonl(file, [{ n: 3 }]);
    assert.deepEqual(tail.read(), [{ n: 3 }], 'only the new line');
  });

  test('skips empty lines and lines that are not JSON', (t) => {
    const file = path.join(tmpFor(t), 's.jsonl');
    fs.writeFileSync(file, '{"n":1}\n\nnot json\n{"n":2\n{"n":3}\n');
    assert.deepEqual(new Tail(file).read(), [{ n: 1 }, { n: 3 }]);
  });

  test('a partly written last line is held back, then given once when complete', (t) => {
    const file = path.join(tmpFor(t), 's.jsonl');
    const tail = new Tail(file);
    fs.writeFileSync(file, '{"n":1}\n{"n":');
    assert.deepEqual(tail.read(), [{ n: 1 }]);
    assert.deepEqual(tail.read(), []);
    fs.appendFileSync(file, '2,"s":"ab');
    assert.deepEqual(tail.read(), [], 'still no newline');
    fs.appendFileSync(file, 'c"}\n');
    assert.deepEqual(tail.read(), [{ n: 2, s: 'abc' }]);
    assert.deepEqual(tail.read(), [], 'given only once');
  });

  test('a multi-byte character split across two reads comes out whole', (t) => {
    const file = path.join(tmpFor(t), 's.jsonl');
    const tail = new Tail(file);
    const bytes = Buffer.from('{"t":"café ✻"}\n', 'utf8');
    const e = bytes.indexOf(0xc3); // first byte of "é"
    const star = bytes.indexOf(0xe2); // first byte of "✻" (3 bytes)
    fs.writeFileSync(file, bytes.subarray(0, e + 1));
    assert.deepEqual(tail.read(), []);
    fs.appendFileSync(file, bytes.subarray(e + 1, star + 2));
    assert.deepEqual(tail.read(), []);
    fs.appendFileSync(file, bytes.subarray(star + 2));
    assert.deepEqual(tail.read(), [{ t: 'café ✻' }]);
  });

  test('a file that got shorter is read again from the start', (t) => {
    const file = path.join(tmpFor(t), 's.jsonl');
    const tail = new Tail(file);
    writeJsonl(file, [{ n: 1 }, { n: 2 }, { n: 3 }]);
    assert.equal(tail.read().length, 3);
    fs.writeFileSync(file, line({ m: 1 }));
    assert.deepEqual(tail.read(), [{ m: 1 }]);
    appendJsonl(file, [{ m: 2 }]);
    assert.deepEqual(tail.read(), [{ m: 2 }]);
  });

  test('a 2 MB file (above the 1.5 MB window, below 4 MB) is read whole', (t) => {
    const file = path.join(tmpFor(t), 'big.jsonl');
    const { text, lines } = bigTranscript(2000, 1000);
    fs.writeFileSync(file, text);
    assert.ok(fs.statSync(file).size > TAIL_BYTES);
    const recs = new Tail(file).read();
    assert.equal(recs.length, 2000);
    assert.deepEqual(recs[0], lines[0].rec);
  });

  test('a file of exactly 4 MB is still read whole', (t) => {
    const file = path.join(tmpFor(t), 'big.jsonl');
    fs.writeFileSync(file, bigTranscript(4096, 1024).text);
    assert.equal(fs.statSync(file).size, BIG_FILE);
    const recs = new Tail(file).read();
    assert.equal(recs.length, 4096);
    assert.equal(recs[0].message.content, 'FIRST PROMPT: only in the head of the file');
  });

  test('above 4 MB only the last 1.5 MB is read, and the cut first line is dropped', (t) => {
    const file = path.join(tmpFor(t), 'big.jsonl');
    const { text, lines } = bigTranscript(4200, 1000); // 4,200,000 bytes
    fs.writeFileSync(file, text);
    const size = fs.statSync(file).size;
    const cut = size - TAIL_BYTES; // 2,627,136: inside line 2627
    assert.equal(cut, 2627136);
    const tail = new Tail(file);
    const recs = tail.read();
    const expected = lines.filter((l) => l.offset > cut).map((l) => l.rec);
    assert.equal(recs.length, 4200 - 2628);
    assert.deepEqual(recs, expected);
    assert.equal(tail.notJson, 0, 'the cut first line is not counted as "not JSON"');
    assert.ok(!recs.some((r) => r.message.content === 'FIRST PROMPT: only in the head of the file'));

    // Later reads go on from the end, without dropping a line.
    appendJsonl(file, [{ type: 'later', n: 1 }]);
    assert.deepEqual(tail.read(), [{ type: 'later', n: 1 }]);
  });

  test('above 4 MB, a line that starts exactly at the window edge is kept', (t) => {
    // Only a line that the window cuts is dropped; a line that starts exactly
    // at the window's first byte is whole and is read.
    const file = path.join(tmpFor(t), 'big.jsonl');
    const { text, lines } = bigTranscript(4097, 1024); // 4,195,328 bytes
    fs.writeFileSync(file, text);
    const cut = fs.statSync(file).size - TAIL_BYTES;
    assert.equal(cut, 2561 * 1024, 'the window starts exactly at line 2561');
    const tail = new Tail(file);
    const recs = tail.read();
    assert.equal(recs.length, 4097 - 2561);
    assert.deepEqual(recs[0], lines[2561].rec);
    assert.equal(tail.notJson, 0);
  });

  test('above 4 MB, a window that starts one byte into a line drops that line', (t) => {
    const file = path.join(tmpFor(t), 'big.jsonl');
    const { text, lines } = bigTranscript(4097, 1024);
    fs.writeFileSync(file, text + '{'); // one byte of a half-written last line
    const cut = fs.statSync(file).size - TAIL_BYTES;
    assert.equal(cut, 2561 * 1024 + 1, 'the window starts one byte into line 2561');
    const tail = new Tail(file);
    const recs = tail.read();
    assert.equal(recs.length, 4097 - 2562);
    assert.deepEqual(recs[0], lines[2562].rec);
    assert.equal(tail.notJson, 0);
  });

  test('a big transcript applied from its tail, record by record', (t) => {
    mockTime(t);
    const file = path.join(tmpFor(t), 'big.jsonl');
    const { text, lines } = bigTranscript(4200, 1000);
    fs.writeFileSync(file, text);
    const recs = new Tail(file).read();
    const FIRST = 2628; // the first whole line in the window (see the test above)
    assert.equal(recs.length, 4200 - FIRST);
    const a = newAgent('main', 'main');
    // The expected state after line i follows from the generator's layout:
    // odd lines open toolu_<(i+1)/2> (a Read), even lines answer toolu_<i/2>,
    // line 4199 ends the turn. Only the last 40 calls stay in the history.
    const STARTED = T(2629); // the first assistant record in the window
    const hist = (calls, lastOpen) => 'd'.repeat(Math.min(calls, 40) - (lastOpen ? 1 : 0)) + (lastOpen ? 'o' : '');
    const expected = (i) => {
      if (i === FIRST) return S(false, 'idle', IDLE_NOW, [], 0, R0); // answers a call made before the window
      if (i === 4199) return S(true, 'idle', WAIT(4199), [], 785, R(STARTED, T(4199), OPUS, hist(785, false)));
      if (i % 2 === 1) {
        const id = `toolu_${(i + 1) / 2}`;
        const calls = (i - 2629) / 2 + 1;
        return S(true, 'working', ['read', `Reading file-${id}.js`, `/work/big/file-${id}.js`, T(i)], [id], calls,
          R(STARTED, T(i), OPUS, hist(calls, true)));
      }
      const calls = (i - FIRST) / 2;
      return S(true, 'working', THINK(i), [], calls, R(STARTED, T(i), OPUS, hist(calls, false)));
    };
    recs.forEach((rec, k) => {
      const i = FIRST + k;
      assert.deepEqual(rec, lines[i].rec, `record ${k} is line ${i}`);
      const ret = apply(a, rec, null);
      assert.deepEqual(view(ret, a), expected(i), `state after line ${i}`);
    });
    assert.ok(!a.history.some((h) => h.id === 'toolu_1'), 'calls before the window are unknown');
  });
});

// ============================================================== describe ====
group('describe()', () => {
  const long = 'x'.repeat(100);
  const cases = [
    ['Read', { file_path: '/a/b/c.js' }, { cat: 'read', label: 'Reading c.js', detail: '/a/b/c.js' }],
    ['NotebookRead', { notebook_path: '/n/x.ipynb' }, { cat: 'read', label: 'Reading x.ipynb', detail: '/n/x.ipynb' }],
    ['Edit', { file_path: '/a/e.js' }, { cat: 'edit', label: 'Editing e.js', detail: '/a/e.js' }],
    ['MultiEdit', { file_path: '/a/m.js' }, { cat: 'edit', label: 'Editing m.js', detail: '/a/m.js' }],
    ['NotebookEdit', { notebook_path: '/n/y.ipynb' }, { cat: 'edit', label: 'Editing y.ipynb', detail: '/n/y.ipynb' }],
    ['Write', { file_path: '/a/w.md' }, { cat: 'write', label: 'Writing w.md', detail: '/a/w.md' }],
    ['Bash', { command: 'npm   test\n --x', description: 'Run the tests' }, { cat: 'run', label: 'Run the tests', detail: 'npm test --x' }],
    ['Bash', { command: 'ls -la' }, { cat: 'run', label: 'Running ls -la', detail: 'ls -la' }],
    ['Bash', { command: 'c', description: long }, { cat: 'run', label: 'x'.repeat(59) + '…', detail: 'c' }],
    ['BashOutput', { bash_id: 'b7' }, { cat: 'run', label: 'Watching a command', detail: 'b7' }],
    ['Monitor', { command: 'tail -f log' }, { cat: 'run', label: 'Watching a command', detail: 'tail -f log' }],
    ['KillShell', {}, { cat: 'run', label: 'Stopping a task', detail: '' }],
    ['TaskStop', {}, { cat: 'run', label: 'Stopping a task', detail: '' }],
    ['Grep', { pattern: 'foo', path: 'src' }, { cat: 'search', label: 'Searching “foo”', detail: 'src' }],
    ['Grep', { pattern: long }, { cat: 'search', label: `Searching “${'x'.repeat(39)}…”`, detail: '' }],
    ['Glob', { pattern: '**/*.js' }, { cat: 'search', label: 'Finding **/*.js', detail: '' }],
    ['ToolSearch', { query: 'select:Read' }, { cat: 'search', label: 'Loading tools', detail: 'select:Read' }],
    ['WebFetch', { url: 'https://www.example.com/a?b' }, { cat: 'web', label: 'Reading example.com', detail: 'https://www.example.com/a?b' }],
    ['WebFetch', { url: 'not a url' }, { cat: 'web', label: 'Reading not a url', detail: 'not a url' }],
    ['WebSearch', { query: 'node test runner' }, { cat: 'web', label: 'Searching the web', detail: 'node test runner' }],
    ['Agent', { description: 'Review it', subagent_type: 'reviewer' }, { cat: 'agent', label: 'Delegating: Review it', detail: 'reviewer' }],
    ['Task', { subagent_type: 'Explore' }, { cat: 'agent', label: 'Delegating: Explore', detail: 'Explore' }],
    ['Agent', {}, { cat: 'agent', label: 'Delegating: sub-agent', detail: '' }],
    ['SendMessage', { to: 'agent-a1' }, { cat: 'agent', label: 'Messaging an agent', detail: 'agent-a1' }],
    ['SubagentHandback', { message: 'x' }, { cat: 'done', label: 'Handing back the report', detail: '' }],
    ['TodoWrite', {}, { cat: 'plan', label: 'Updating the plan', detail: '' }],
    ['TaskCreate', {}, { cat: 'plan', label: 'Updating the plan', detail: '' }],
    ['TaskUpdate', {}, { cat: 'plan', label: 'Updating the plan', detail: '' }],
    ['TaskList', {}, { cat: 'plan', label: 'Updating the plan', detail: '' }],
    ['EnterPlanMode', {}, { cat: 'plan', label: 'Planning', detail: '' }],
    ['ExitPlanMode', {}, { cat: 'ask', label: 'Showing you the plan', detail: '' }],
    ['AskUserQuestion', { questions: [{ question: 'Which one?' }] }, { cat: 'ask', label: 'Asking you a question', detail: 'Which one?' }],
    ['AskUserQuestion', {}, { cat: 'ask', label: 'Asking you a question', detail: '' }],
    ['Skill', { skill: 'debug', args: 'x' }, { cat: 'skill', label: 'Using skill debug', detail: 'x' }],
    ['mcp__claude_ai_Notion__notion-search', {}, { cat: 'mcp', label: 'Notion: notion search', detail: '' }],
    ['mcp__plugin_engineering_slack__send_message', {}, { cat: 'mcp', label: 'slack: send message', detail: '' }],
    ['mcp__claude-in-chrome__navigate', {}, { cat: 'web', label: 'claude-in-chrome: navigate', detail: '' }],
    ['mcp__my_browser_tool__open_tab', {}, { cat: 'web', label: 'my browser tool: open tab', detail: '' }],
    ['Frobnicate', { a: 1 }, { cat: 'tool', label: 'Frobnicate', detail: '' }],
    // pins current behaviour: no input gives an undefined detail (setCurrent turns it into '').
    ['Read', undefined, { cat: 'read', label: 'Reading ', detail: undefined }],
  ];
  for (const [name, input, want] of cases) {
    test(`${name} ${JSON.stringify(input ?? null).slice(0, 40)}`, () => {
      assert.deepEqual(describe(name, input), want);
    });
  }

  // BUGS.md 4: a name that is not a text gets a general label.
  test('a tool call without a name, or with a name that is not a text: a general label', () => {
    for (const name of [undefined, null, 42, { a: 1 }, ['Read']]) {
      assert.deepEqual(describe(name, {}), { cat: 'tool', label: 'Using a tool', detail: '' }, JSON.stringify(name));
    }
  });
});

// ================================================================= apply ====
group('apply(): main agent', () => {
  test('normal.jsonl, record by record', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    assert.deepEqual(view(null, a), S(null, 'idle', IDLE_NOW, [], 0, R0));
    const recs = readFixture('normal.jsonl');
    runTable(a, recs, [
      /* 0 file-history-snapshot  */ S(false, 'idle', IDLE_NOW, [], 0, R0),
      /* 1 user prompt            */ S(true, 'working', ['think', 'Reading your message', 'Add a --verbose flag to the CLI', T(1)], [], 0, R(T(1), T(1), '', '')),
      /* 2 thinking               */ S(true, 'working', THINK(2), [], 0, R(T(1), T(2), OPUS, '')),
      /* 3 Read                   */ S(true, 'working', ['read', 'Reading main.js', '/work/cli/src/main.js', T(3)], ['toolu_r1'], 1, R(T(1), T(3), OPUS, 'o')),
      /* 4 result r1              */ S(true, 'working', THINK(4), [], 1, R(T(1), T(4), OPUS, 'd')),
      /* 5 Edit                   */ S(true, 'working', ['edit', 'Editing main.js', '/work/cli/src/main.js', T(5)], ['toolu_e1'], 2, R(T(1), T(5), OPUS, 'do')),
      /* 6 result e1 (error)      */ S(true, 'working', THINK(6), [], 2, R(T(1), T(6), OPUS, 'dx')),
      /* 7 text + Bash            */ S(true, 'working', ['run', 'Run the tests', 'npm test', T(7)], ['toolu_b1'], 3, R(T(1), T(7), OPUS, 'dxo')),
      /* 8 isMeta user            */ S(false, 'working', ['run', 'Run the tests', 'npm test', T(7)], ['toolu_b1'], 3, R(T(1), T(7), OPUS, 'dxo')),
      /* 9 result b1              */ S(true, 'working', THINK(9), [], 3, R(T(1), T(9), OPUS, 'dxd')),
      /* 10 Read + AskUserQuestion */ S(true, 'ask', ['ask', 'Asking you a question', 'Should --verbose also print timings?', T(10)], ['toolu_r2', 'toolu_q1'], 5, R(T(1), T(10), OPUS, 'dxdoo')),
      /* 11 result r2: still asks */ S(true, 'ask', ['ask', 'Asking you a question', 'Should --verbose also print timings?', T(10)], ['toolu_q1'], 5, R(T(1), T(11), OPUS, 'dxddo')),
      /* 12 result q1             */ S(true, 'working', THINK(12), [], 5, R(T(1), T(12), OPUS, 'dxddd')),
      /* 13 reply, end_turn       */ S(true, 'idle', WAIT(13), [], 5, R(T(1), T(13), OPUS, 'dxddd')),
      /* 14 turn_duration         */ S(true, 'idle', WAIT(14), [], 5, R(T(1), T(13), OPUS, 'dxddd')),
      /* 15 /model command        */ S(false, 'idle', WAIT(14), [], 5, R(T(1), T(13), OPUS, 'dxddd')),
      /* 16 <synthetic> reply     */ S(true, 'idle', WAIT(16), [], 5, R(T(1), T(16), OPUS, 'dxddd')),
    ]);
    assert.equal(a.model, 'claude-opus-5-5', '<synthetic> does not replace the model');
    assert.equal(a.startedAt, T(1));
    assert.equal(a.lastAt, T(16));
    assert.deepEqual(a.history.map((h) => [h.id, h.cat, h.done, h.error]), [
      ['toolu_r1', 'read', true, false], ['toolu_e1', 'edit', true, true], ['toolu_b1', 'run', true, false],
      ['toolu_r2', 'read', true, false], ['toolu_q1', 'ask', true, false],
    ]);
  });

  test('a model that is not a text is ignored, as if it were missing', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    const at = (sec, model) => ({ type: 'assistant', timestamp: new Date(T(sec)).toISOString(), message: { model, content: [] } });
    for (const odd of [42, { name: 'x' }, ['claude-opus-5-5'], true]) {
      assert.equal(apply(a, at(1, odd), null), true);
      assert.equal(a.model, '', `model ${JSON.stringify(odd)} is not taken`);
    }
    apply(a, at(2, 'claude-opus-5-5'), null);
    assert.equal(a.model, 'claude-opus-5-5');
    apply(a, at(3, { name: 'x' }), null);
    assert.equal(a.model, 'claude-opus-5-5', 'the last model that is a text stays');
    assert.equal(a.lastAt, T(3), 'the record itself is still read');
  });

  test('interrupted.jsonl, record by record', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    runTable(a, readFixture('interrupted.jsonl'), [
      /* 0 prompt                  */ S(true, 'working', ['think', 'Reading your message', 'Run the slow integration tests', T(1)], [], 0, R(T(1), T(1), '', '')),
      /* 1 Bash                    */ S(true, 'working', ['run', 'Run the integration tests', 'npm run test:integration', T(2)], ['toolu_b1'], 1, R(T(1), T(2), OPUS, 'o')),
      /* 2 result b1, is_error     */ S(true, 'working', THINK(3), [], 1, R(T(1), T(3), OPUS, 'x')),
      /* 3 [Request interrupted…]  */ S(true, 'idle', ['idle', 'Stopped by you', '', T(4)], [], 1, R(T(1), T(3), OPUS, 'x')),
      /* 4 prompt                  */ S(true, 'working', ['think', 'Reading your message', 'Run only the parser tests instead', T(5)], [], 1, R(T(1), T(5), OPUS, 'x')),
      /* 5 Bash                    */ S(true, 'working', ['run', 'Run the parser tests', 'npm test -- parser', T(6)], ['toolu_b2'], 2, R(T(1), T(6), OPUS, 'xo')),
      /* 6 Read, both open         */ S(true, 'working', ['read', 'Reading parser.test.js', '/work/cli/test/parser.test.js', T(7)], ['toolu_b2', 'toolu_r3'], 3, R(T(1), T(7), OPUS, 'xoo')),
      /* 7 interrupt, no results   */ S(true, 'idle', ['idle', 'Stopped by you', '', T(8)], [], 3, R(T(1), T(7), OPUS, 'xoo')),
      /* 8 system api_error        */ S(false, 'idle', ['idle', 'Stopped by you', '', T(8)], [], 3, R(T(1), T(7), OPUS, 'xoo')),
      /* 9 turn_duration           */ S(true, 'idle', WAIT(10), [], 3, R(T(1), T(7), OPUS, 'xoo')),
    ]);
    // pins current behaviour: calls cut off by an interrupt stay "not done" in the history.
    assert.deepEqual(a.history.map((h) => [h.id, h.done, h.error]), [
      ['toolu_b1', true, true], ['toolu_b2', false, false], ['toolu_r3', false, false],
    ]);
  });

  test('subagents/session.jsonl: waiting on 2 agents, then 1, results recorded for the watcher', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    const session = { spawned: new Map(), results: new Set() };
    const resultsAfter = (i) => (i < 2 ? [] : i === 2 ? ['toolu_A2'] : ['toolu_A2', 'toolu_A1']);
    runTable(a, readFixture('subagents/session.jsonl'), [
      /* 0 prompt                       */ S(true, 'working', ['think', 'Reading your message', 'Review the parser and check the docs', T(1)], [], 0, R(T(1), T(1), '', '')),
      /* 1 text + 2 Agent calls         */ S(true, 'working', ['agent', 'Waiting for 2 agents', '', T(2)], ['toolu_A1', 'toolu_A2'], 2, R(T(1), T(2), OPUS, 'oo')),
      /* 2 result A2: one agent left    */ S(true, 'working', ['agent', 'Delegating: Review the parser', 'reviewer', T(3)], ['toolu_A1'], 2, R(T(1), T(3), OPUS, 'od')),
      /* 3 result A1                    */ S(true, 'working', THINK(20), [], 2, R(T(1), T(20), OPUS, 'dd')),
      /* 4 reply, end_turn              */ S(true, 'idle', WAIT(21), [], 2, R(T(1), T(21), OPUS, 'dd')),
      /* 5 turn_duration                */ S(true, 'idle', WAIT(22), [], 2, R(T(1), T(21), OPUS, 'dd')),
      /* 6 prompt                       */ S(true, 'working', ['think', 'Reading your message', 'Fix the bug', T(30)], [], 2, R(T(1), T(30), OPUS, 'dd')),
      /* 7 one Agent: named, not "1"    */ S(true, 'working', ['agent', 'Delegating: Fix the parser bug', 'programmer', T(31)], ['toolu_A3'], 3, R(T(1), T(31), OPUS, 'ddo')),
      /* 8 Read next to it              */ S(true, 'working', ['read', 'Reading parse.js', '/work/parser/src/parse.js', T(32)], ['toolu_A3', 'toolu_r9'], 4, R(T(1), T(32), OPUS, 'ddoo')),
      /* 9 result r9: the agent again   */ S(true, 'working', ['agent', 'Delegating: Fix the parser bug', 'programmer', T(33)], ['toolu_A3'], 4, R(T(1), T(33), OPUS, 'ddod')),
      /* 10 interrupt                   */ S(true, 'idle', ['idle', 'Stopped by you', '', T(34)], [], 4, R(T(1), T(33), OPUS, 'ddod')),
    ], session, (i) => {
      if (i === 1) assert.deepEqual([...session.spawned.keys()], ['toolu_A1', 'toolu_A2']);
      assert.deepEqual([...session.results], resultsAfter(i), `results after record ${i}`);
    });
    assert.deepEqual([...session.spawned.keys()], ['toolu_A1', 'toolu_A2', 'toolu_A3']);
    assert.deepEqual(session.spawned.get('toolu_A2'), { description: 'Check the docs', subagent_type: 'Explore', prompt: 'Check docs/', run_in_background: true });
    assert.deepEqual([...session.results], ['toolu_A2', 'toolu_A1']);
  });

  test('3 open agents, one returns: "Waiting for 2 agents" keeps the earlier time (pins current behaviour)', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    const ag = (id) => ({ type: 'tool_use', id, name: 'Agent', input: { description: id } });
    apply(a, { type: 'assistant', timestamp: new Date(T(1)).toISOString(), message: { content: [ag('x1'), ag('x2'), ag('x3')] } }, null);
    assert.deepEqual(view(true, a), S(true, 'working', ['agent', 'Waiting for 3 agents', '', T(1)], ['x1', 'x2', 'x3'], 3, R(T(1), T(1), '', 'ooo')));
    const ret = apply(a, { type: 'user', timestamp: new Date(T(5)).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'x2' }] } }, null);
    assert.deepEqual(view(ret, a), S(true, 'working', ['agent', 'Waiting for 2 agents', '', T(1)], ['x1', 'x3'], 3, R(T(1), T(5), '', 'odo')));
  });

  test('a record without a timestamp uses the current time', (t) => {
    mockTime(t, NOW + 5000);
    const a = newAgent('main', 'main');
    assert.equal(apply(a, { type: 'user', message: { content: 'hello' } }, null), true);
    assert.deepEqual(a.current, { cat: 'think', label: 'Reading your message', detail: 'hello', t: NOW + 5000 });
    assert.equal(apply(a, { type: 'system', subtype: 'turn_duration' }, null), true);
    assert.deepEqual(a.current, { cat: 'idle', label: 'Waiting for you', detail: '', t: NOW + 5000 });
  });

  test('records apply() does not use return false and change nothing', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    const before = view(false, a);
    for (const rec of [
      { type: 'summary', summary: 'x' },
      { type: 'custom-title', customTitle: 'x' },
      { type: 'ai-title', aiTitle: 'x' },
      { type: 'attachment', attachment: {} },
      { type: 'assistant', message: { content: 'plain string' } },
      { type: 'assistant' },
      { type: 'user' },
      { type: 'system', subtype: 'compact_boundary' },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'unknown' }] } },
      { type: 'user', isCompactSummary: true, message: { content: 'This session is being continued…' } },
      { type: 'user', message: { content: [{ type: 'text', text: '<ide_opened_file>a.js</ide_opened_file>' }] } },
    ]) {
      assert.equal(apply(a, rec, null), false, JSON.stringify(rec));
      assert.deepEqual(view(false, a), before, JSON.stringify(rec));
    }
  });

  // BUGS.md 9: each text block is looked at, as promptText() in sessions.js does.
  test('a prompt after an IDE tag in the same message is noticed; the tag is not shown', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    const rec = { type: 'user', timestamp: new Date(T(1)).toISOString(), message: { content: [
      { type: 'text', text: '<ide_opened_file>a.js</ide_opened_file>' }, { type: 'text', text: ' fix it ' }, { type: 'text', text: '<ide_selection>x</ide_selection>' },
      { type: 'text', text: 'and test it' }] } };
    assert.equal(apply(a, rec, null), true);
    assert.deepEqual([a.status, a.current], ['working', { cat: 'think', label: 'Reading your message', detail: 'fix it and test it', t: T(1) }]);
  });

  test('turn_duration with a call still open: the call is dropped and the agent waits', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    apply(a, assistantAt(1, [{ type: 'tool_use', id: 'open1', name: 'Bash', input: { command: 'make' } }]), null);
    assert.deepEqual(view(true, a), S(true, 'working', ['run', 'Running make', 'make', T(1)], ['open1'], 1, R(T(1), T(1), '', 'o')));
    const ret = apply(a, { type: 'system', subtype: 'turn_duration', timestamp: new Date(T(2)).toISOString() }, null);
    assert.deepEqual(view(ret, a), S(true, 'idle', WAIT(2), [], 1, R(T(1), T(1), '', 'o')));
  });

  test('end_turn with a call still open keeps working', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    apply(a, { type: 'assistant', timestamp: new Date(T(1)).toISOString(), message: { content: [{ type: 'tool_use', id: 'k', name: 'Bash', input: { command: 'sleep 9' } }], stop_reason: 'end_turn' } }, null);
    assert.deepEqual(view(true, a), S(true, 'working', ['run', 'Running sleep 9', 'sleep 9', T(1)], ['k'], 1, R(T(1), T(1), '', 'o')));
  });

  test('history keeps the last 40 calls; toolCount counts all', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    for (let i = 0; i < 45; i++) {
      apply(a, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'h' + i, name: 'Read', input: { file_path: `/f${i}` } }] } }, null);
    }
    assert.equal(a.toolCount, 45);
    assert.equal(a.history.length, 40);
    assert.equal(a.history[0].id, 'h5');
    assert.equal(a.history[39].id, 'h44');
  });

  test('Agent calls are only registered when a session is passed', (t) => {
    mockTime(t);
    const rec = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'g1', name: 'Task', input: { subagent_type: 'x' } }] } };
    const session = { spawned: new Map(), results: new Set() };
    apply(newAgent('main', 'main'), rec, session);
    assert.deepEqual([...session.spawned], [['g1', { subagent_type: 'x' }]]);
    assert.doesNotThrow(() => apply(newAgent('main', 'main'), rec, null));
  });

  // BUGS.md 4: what apply() cannot read is skipped; the rest is applied.
  test('a tool call without a name is applied with a general label', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    assert.equal(apply(a, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'n1', input: {} }] } }, null), true);
    assert.deepEqual([a.status, a.current.label, a.toolCount, [...a.pending.keys()]], ['working', 'Using a tool', 1, ['n1']]);
  });

  test('odd blocks are skipped and the next block is applied', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    const odd = [null, 'a string', 7, ['x'], { type: 'text', text: 42 }, { type: 'text', text: null }];
    assert.equal(apply(a, { type: 'assistant', message: { content: [...odd, { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/w/a.js' } }] } }, null), true);
    assert.deepEqual([a.current.label, a.toolCount], ['Reading a.js', 1]);
    assert.equal(apply(a, { type: 'assistant', message: { content: [...odd, { type: 'text', text: 'Synthetic reply' }] } }, null), true);
    assert.equal(a.current.label, 'Writing a reply');
    // A user record: odd blocks around a tool result and around a prompt.
    assert.equal(apply(a, { type: 'user', message: { content: [...odd, { type: 'tool_result', tool_use_id: 'r1' }] } }, null), true);
    assert.deepEqual([a.pending.size, a.history[0].done], [0, true]);
    assert.equal(apply(a, { type: 'user', message: { content: [...odd, { type: 'text', text: 'Synthetic prompt' }] } }, null), true);
    assert.deepEqual([a.current.label, a.current.detail], ['Reading your message', 'Synthetic prompt']);
  });

  test('a record that is not an object changes nothing', (t) => {
    mockTime(t);
    const a = newAgent('main', 'main');
    const before = JSON.stringify({ ...a, pending: [...a.pending] });
    for (const rec of [null, 42, 'text', ['x'], true]) assert.equal(apply(a, rec, null), false, JSON.stringify(rec));
    assert.equal(JSON.stringify({ ...a, pending: [...a.pending] }), before);
  });
});

group('apply(): sub-agents', () => {
  const SUB0 = S(false, 'idle', IDLE_NOW, [], 0, R0);

  test('turn_duration is only for the main agent: a sub-agent ignores it', (t) => {
    mockTime(t);
    const a = newAgent('s1', 'sub');
    apply(a, assistantAt(1, [{ type: 'tool_use', id: 'k1', name: 'Grep', input: { pattern: 'x' } }]), null);
    const before = view(false, a);
    assert.equal(apply(a, { type: 'system', subtype: 'turn_duration', timestamp: new Date(T(2)).toISOString() }, null), false);
    assert.deepEqual(view(false, a), before);
    assert.deepEqual(before, S(false, 'working', ['search', 'Searching “x”', '', T(1)], ['k1'], 1, R(T(1), T(1), '', 'o')));
  });

  test('agent-a1: soft finish on end_turn', (t) => {
    mockTime(t);
    const a = newAgent('a1', 'sub');
    runTable(a, readFixture('subagents/agent-a1.jsonl'), [
      /* 0 its prompt (string)  */ SUB0,
      /* 1 Grep                 */ S(true, 'working', ['search', 'Searching “parseArgs”', 'src', T(4)], ['toolu_s1'], 1, R(T(4), T(4), SONNET, 'o')),
      /* 2 result               */ S(true, 'working', THINK(5), [], 1, R(T(4), T(5), SONNET, 'd')),
      /* 3 reply, end_turn      */ S(true, 'done', ['done', 'Finished', '', T(6)], [], 1, R(T(4), T(6), SONNET, 'd', false, T(6))),
    ]);
    assert.equal(a.model, 'claude-sonnet-5-5');
  });

  test('agent-a2: a soft-finished agent wakes up, then is stopped by an interrupt', (t) => {
    mockTime(t);
    const a = newAgent('a2', 'sub');
    const fin = S(true, 'done', ['done', 'Finished', '', T(6)], [], 1, R(T(4), T(6), HAIKU, 'd', false, T(6)));
    runTable(a, readFixture('subagents/agent-a2.jsonl'), [
      /* 0 its prompt           */ SUB0,
      /* 1 Glob                 */ S(true, 'working', ['search', 'Finding docs/**/*.md', '', T(4)], ['toolu_t1'], 1, R(T(4), T(4), HAIKU, 'o')),
      /* 2 result               */ S(true, 'working', THINK(5), [], 1, R(T(4), T(5), HAIKU, 'd')),
      /* 3 reply, end_turn      */ fin,
      /* 4 a message arrives    */ { ...fin, ret: false },
      /* 5 Read: awake again    */ S(true, 'working', ['read', 'Reading README.md', '/work/parser/README.md', T(11)], ['toolu_t2'], 2, R(T(4), T(11), HAIKU, 'do')),
      /* 6 interrupt            */ S(true, 'done', ['done', 'Stopped', '', T(12)], [], 2, R(T(4), T(11), HAIKU, 'do', false, T(12))),
    ]);
  });

  test('agent-a3: still working', (t) => {
    mockTime(t);
    runTable(newAgent('a3', 'sub'), readFixture('subagents/agent-a3.jsonl'), [
      SUB0,
      S(true, 'working', ['edit', 'Editing parse.js', '/work/parser/src/parse.js', T(32)], ['toolu_e1'], 1, R(T(32), T(32), OPUS, 'o')),
    ]);
  });

  test('agent-a4: a handback is a hard finish; later records do not wake it', (t) => {
    mockTime(t);
    const a = newAgent('a4', 'sub');
    const FIN = ['done', 'Finished', '', T(43)];
    runTable(a, readFixture('subagents/agent-a4.jsonl'), [
      /* 0 its prompt           */ SUB0,
      /* 1 Bash                 */ S(true, 'working', ['run', 'Run the tests', 'npm test', T(41)], ['toolu_h0'], 1, R(T(41), T(41), OPUS, 'o')),
      /* 2 result               */ S(true, 'working', THINK(42), [], 1, R(T(41), T(42), OPUS, 'd')),
      // The handback call stays open in the history: finish() clears pending only.
      /* 3 SubagentHandback     */ S(true, 'done', FIN, [], 2, R(T(41), T(43), OPUS, 'do', true, T(43))),
      /* 4 later reply          */ S(true, 'done', FIN, [], 2, R(T(41), T(44), OPUS, 'do', true, T(43))),
      // A hard finish keeps its label: an interrupt does not make it "Stopped" (BUGS.md 10).
      /* 5 interrupt            */ S(true, 'done', FIN, [], 2, R(T(41), T(44), OPUS, 'do', true, T(43))),
    ]);
    assert.equal(a.lastAt, T(44), 'a finished agent still records when it last wrote');
  });

  test('agent-a5: working until its meta says finished', (t) => {
    mockTime(t);
    runTable(newAgent('a5', 'sub'), readFixture('subagents/agent-a5.jsonl'), [
      SUB0,
      S(true, 'working', ['read', 'Reading CHANGELOG.md', '/work/parser/CHANGELOG.md', T(51)], ['toolu_p1'], 1, R(T(51), T(51), OPUS, 'o')),
    ]);
  });
});

// ========================================================== SessionWatch ====
// A projects folder in a temp dir; the session folder is named like Claude
// names it. projectsDir is always passed, so nothing depends on HOME.
function projectFolder(t, cwd) {
  const projects = path.join(tmpFor(t), 'projects');
  const dir = path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  return { projects, dir };
}
const last = (snaps) => snaps[snaps.length - 1][1];
const subRow = (s) => [s.id, s.type, s.depth, s.background, s.status, s.current.label, s.current.t, s.endedAt, s.lastAt, s.model, s.prompt];

group('SessionWatch: finding the session file', () => {
  test('the folder name is the cwd with every non-alphanumeric as "-"', (t) => {
    mockTime(t);
    const cwd = '/work/my.app_v2 (copy)/ü';
    const projects = path.join(tmpFor(t), 'projects');
    const dir = path.join(projects, '-work-my-app-v2--copy---');
    fs.mkdirSync(dir, { recursive: true });
    writeJsonl(path.join(dir, 'sid-1.jsonl'), [{ type: 'user', message: { content: 'hi' } }]);
    const readdir = t.mock.method(fs, 'readdirSync');
    const snaps = [];
    const w = new SessionWatch('desk-1', cwd, (...a) => snaps.push(a), { sessionId: 'sid-1', projectsDir: projects });
    t.after(() => w.stop());
    assert.equal(w.dir, dir);
    assert.equal(last(snaps).found, true);
    assert.equal(readdir.mock.calls.filter((c) => c.arguments[0] === projects).length, 0,
      'found by its encoded name, without scanning the projects folder');
  });

  test('a folder with another name is found by scanning; the encoded name wins when both exist', (t) => {
    mockTime(t);
    const projects = path.join(tmpFor(t), 'projects');
    const other = path.join(projects, 'renamed-folder');
    fs.mkdirSync(other, { recursive: true });
    writeJsonl(path.join(other, 'sid-2.jsonl'), [{ type: 'user', message: { content: 'hi' } }]);
    const w1 = new SessionWatch('d', '/work/x', () => {}, { sessionId: 'sid-2', projectsDir: projects });
    t.after(() => w1.stop());
    assert.equal(w1.dir, other);

    const guess = path.join(projects, '-work-x');
    fs.mkdirSync(guess);
    writeJsonl(path.join(guess, 'sid-2.jsonl'), [{ type: 'user', message: { content: 'hi' } }]);
    const w2 = new SessionWatch('d', '/work/x', () => {}, { sessionId: 'sid-2', projectsDir: projects });
    t.after(() => w2.stop());
    assert.equal(w2.dir, guess);
  });

  test('sessionId defaults to the desk id', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/w');
    writeJsonl(path.join(dir, 'desk-9.jsonl'), [{ type: 'user', message: { content: 'hi' } }]);
    const w = new SessionWatch('desk-9', '/w', () => {}, { projectsDir: projects });
    t.after(() => w.stop());
    assert.equal(w.sessionId, 'desk-9');
    assert.equal(w.snapshot().found, true);
  });

  test('not found yet: reported once, then looked for again at most every 1.5 s', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/work/late');
    const snaps = [];
    const w = new SessionWatch('desk-1', '/work/late', (...a) => snaps.push(a), { sessionId: 'sid-3', projectsDir: projects });
    t.after(() => w.stop());
    w.setRunning(true);
    assert.equal(snaps.length, 2, 'one snapshot per setRunning()');
    assert.deepEqual(last(snaps), {
      deskId: 'desk-1', sessionId: 'sid-3', found: false, running: true,
      main: {
        id: 'main', kind: 'main', type: 'Claude', description: '', depth: 0, status: 'idle',
        current: { cat: 'idle', label: 'Waiting for you', detail: '', t: NOW }, background: false, history: [],
        startedAt: null, lastAt: null, endedAt: null, toolCount: 0, pending: 0, model: '',
      },
      subs: [], counts: { working: 0, done: 0, total: 0 }, usage: {}, unrecognised: { count: 0, kinds: [] },
    });
    writeJsonl(path.join(dir, 'sid-3.jsonl'), [{ type: 'user', timestamp: new Date(T(1)).toISOString(), message: { content: 'hi' } }]);
    advance(t, 1000);
    assert.equal(w.tail, null, 'not looked for again within 1.5 s');
    assert.equal(snaps.length, 2, 'nothing changed, nothing sent');
    advance(t, 500);
    assert.equal(snaps.length, 3);
    assert.equal(last(snaps).found, true);
    assert.equal(last(snaps).main.status, 'working');
  });
});

// The subagents/ fixture as session SUB_SID in `dir`. Copies get a fixed
// mtime (the mocked "now"), not the day the test runs.
const SUB_SID = '33333333-3333-4333-8333-333333333333';
function copySubagentsFixture(dir, mtime = NOW) {
  const main = path.join(dir, SUB_SID + '.jsonl');
  fs.copyFileSync(fixturePath('subagents/session.jsonl'), main);
  setMtime(main, mtime);
  const sub = path.join(dir, SUB_SID, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  for (const n of fs.readdirSync(fixturePath('subagents'))) {
    if (!n.startsWith('agent-')) continue;
    fs.copyFileSync(fixturePath('subagents/' + n), path.join(sub, n));
    setMtime(path.join(sub, n), mtime);
  }
  return sub;
}
const assistantAt = (sec, content, extra = {}) => ({ type: 'assistant', timestamp: new Date(T(sec)).toISOString(), message: { content, ...extra } });

group('SessionWatch: sub-agents', () => {
  const SID = SUB_SID;
  const toolUse = (id, file, sec) => ({ type: 'assistant', timestamp: new Date(T(sec)).toISOString(), message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: file } }] } });

  test('meta, results, foreground vs background, 15 min quiet, settle on stop', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/work/parser');
    const snaps = [];
    const w = new SessionWatch('desk-1', '/work/parser', (...a) => snaps.push(a), { sessionId: SID, projectsDir: projects });
    t.after(() => w.stop());
    w.setRunning(true);
    const sub = copySubagentsFixture(dir);
    advance(t, 1500);
    const N1 = NOW + 1500;

    let s = last(snaps);
    assert.equal(s.found, true);
    assert.deepEqual([s.main.status, s.main.current, s.main.toolCount, s.main.pending],
      ['idle', { cat: 'idle', label: 'Stopped by you', detail: '', t: T(34) }, 4, 0]);
    // Working first (oldest start first), then done (latest end first).
    assert.deepEqual(s.subs.map(subRow), [
      ['a3', 'programmer', 1, false, 'working', 'Editing parse.js', T(32), null, T(32), 'claude-opus-5-5', 'Fix the parser bug'],
      // meta "finished": true ends it at its last write.
      ['a5', 'Plan', 1, false, 'done', 'Finished', T(51), T(51), T(51), 'claude-opus-5-5', 'Plan the release'],
      // Handback, then an interrupt: still "Finished" (BUGS.md 10).
      ['a4', 'general-purpose', 2, false, 'done', 'Finished', T(43), T(43), T(44), 'claude-opus-5-5', 'Write a test for parseArgs'],
      ['a2', 'Explore', 1, true, 'done', 'Stopped', T(12), T(12), T(11), 'claude-haiku-5-5', 'Check the docs for stale flags'],
      ['a1', 'reviewer', 1, false, 'done', 'Finished', T(6), T(6), T(6), 'claude-sonnet-5-5', 'Review the parser in src/parse.js'],
    ]);
    assert.deepEqual(s.subs.map((x) => x.description),
      ['Fix the parser bug', 'Plan the release', 'Write a test', 'Check the docs', 'Review the parser']);
    assert.deepEqual(s.counts, { working: 1, done: 4, total: 5 });
    assert.deepEqual(s.usage, {
      programmer: { count: 1, models: ['claude-opus-5-5'], lastAt: T(32) },
      Plan: { count: 1, models: ['claude-opus-5-5'], lastAt: T(51) },
      'general-purpose': { count: 1, models: ['claude-opus-5-5'], lastAt: T(44) },
      Explore: { count: 1, models: ['claude-haiku-5-5'], lastAt: T(11) },
      reviewer: { count: 1, models: ['claude-sonnet-5-5'], lastAt: T(6) },
    });

    // a1 is foreground and the main agent got its result: over for good, so new
    // lines are not even read (lastAt stays). a2 is background: it wakes up.
    appendJsonl(path.join(sub, 'agent-a1.jsonl'), [toolUse('late1', '/work/parser/x.js', 60)]);
    appendJsonl(path.join(sub, 'agent-a2.jsonl'), [toolUse('late2', '/work/parser/notes.md', 61)]);
    advance(t, 500);
    const N2 = NOW + 2000;
    s = last(snaps);
    const byId = (snap, id) => snap.subs.find((x) => x.id === id);
    assert.deepEqual(subRow(byId(s, 'a1')), ['a1', 'reviewer', 1, false, 'done', 'Finished', T(6), T(6), T(6), 'claude-sonnet-5-5', 'Review the parser in src/parse.js']);
    assert.deepEqual(subRow(byId(s, 'a2')), ['a2', 'Explore', 1, true, 'working', 'Reading notes.md', T(61), null, T(61), 'claude-haiku-5-5', 'Check the docs for stale flags']);

    // Nothing new: no snapshot is sent.
    const count = snaps.length;
    advance(t, 500);
    assert.equal(snaps.length, count);

    // 15 minutes without a write: stopped (soft), dated at the last write.
    advance(t, N1 + QUIET_MS - Date.now());
    assert.equal(Date.now(), N1 + QUIET_MS);
    assert.equal(byId(last(snaps), 'a3').status, 'working', 'exactly 15 min is not yet quiet');
    advance(t, 500);
    s = last(snaps);
    assert.deepEqual(subRow(byId(s, 'a3')), ['a3', 'programmer', 1, false, 'done', 'No activity — stopped?', N1, N1, T(32), 'claude-opus-5-5', 'Fix the parser bug']);
    assert.equal(byId(s, 'a2').status, 'working');
    advance(t, 500);
    s = last(snaps);
    assert.deepEqual(subRow(byId(s, 'a2')), ['a2', 'Explore', 1, true, 'done', 'No activity — stopped?', N2, N2, T(61), 'claude-haiku-5-5', 'Check the docs for stale flags']);
    assert.deepEqual(s.counts, { working: 0, done: 5, total: 5 });

    // Session stops: the main agent goes idle, every sub-agent is over for good.
    appendJsonl(path.join(dir, SID + '.jsonl'), [{ type: 'user', timestamp: new Date(T(70)).toISOString(), message: { content: 'Thanks' } }]);
    advance(t, 500);
    assert.equal(last(snaps).main.status, 'working');
    const stopAt = Date.now();
    w.setRunning(false);
    s = last(snaps);
    assert.equal(s.running, false);
    assert.deepEqual([s.main.status, s.main.current], ['idle', { cat: 'idle', label: 'Session stopped', detail: '', t: stopAt }]);
    appendJsonl(path.join(sub, 'agent-a2.jsonl'), [toolUse('late3', '/work/parser/y.md', 80)]);
    advance(t, 4000);
    assert.deepEqual([byId(last(snaps), 'a2').status, byId(last(snaps), 'a2').lastAt], ['done', T(61)], 'not read again');
  });

  test('a watcher made while the session is stopped settles old sub-agents at once', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/work/parser');
    copySubagentsFixture(dir);
    const w = new SessionWatch('desk-1', '/work/parser', () => {}, { sessionId: SID, projectsDir: projects });
    t.after(() => w.stop());
    const s = w.snapshot();
    assert.equal(s.running, false);
    // a3 was working: finished (hard) at its last write, label "Finished".
    assert.deepEqual(s.subs.map((x) => [x.id, x.status, x.current.label, x.endedAt]), [
      ['a5', 'done', 'Finished', T(51)], ['a4', 'done', 'Finished', T(43)], ['a3', 'done', 'Finished', T(32)],
      ['a2', 'done', 'Stopped', T(12)], ['a1', 'done', 'Finished', T(6)],
    ]);
    assert.equal(s.main.current.label, 'Stopped by you', 'an idle main agent is left as it is');
  });

  test('a new sub-agent with no lines yet: "Starting", or stopped if its file is older than 15 min', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/w');
    writeJsonl(path.join(dir, 's1.jsonl'), [{ type: 'user', message: { content: 'go' } }]);
    // Made while running: a stopped watcher would settle them as finished.
    const w = new SessionWatch('d', '/w', () => {}, { sessionId: 's1', projectsDir: projects });
    t.after(() => w.stop());
    w.setRunning(true);
    const sub = path.join(dir, 's1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'agent-fresh.jsonl'), '');
    setMtime(path.join(sub, 'agent-fresh.jsonl'), NOW - 60e3);
    fs.writeFileSync(path.join(sub, 'agent-stale.jsonl'), '');
    setMtime(path.join(sub, 'agent-stale.jsonl'), NOW - QUIET_MS - 1000);
    advance(t, 500);
    const s = w.snapshot();
    const row = (id) => { const a = s.subs.find((x) => x.id === id); return [a.type, a.status, a.current.label, a.current.t, a.endedAt]; };
    assert.deepEqual(row('fresh'), ['agent', 'working', 'Starting', NOW + 500, null]);
    assert.deepEqual(row('stale'), ['agent', 'done', 'No activity — stopped?', NOW - QUIET_MS - 1000, NOW - QUIET_MS - 1000]);
    assert.deepEqual(s.usage, {}, 'agents without meta are not counted');
  });

  test('a stopped session is polled every 4 s, a running one every 500 ms', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/w');
    const file = path.join(dir, 'p1.jsonl');
    writeJsonl(file, [{ type: 'user', timestamp: new Date(T(1)).toISOString(), message: { content: 'go' } }]);
    const snaps = [];
    const w = new SessionWatch('d', '/w', (...a) => snaps.push(a), { sessionId: 'p1', projectsDir: projects });
    t.after(() => w.stop());
    const lastAt = () => last(snaps).main.lastAt;
    assert.equal(lastAt(), T(1));
    appendJsonl(file, [assistantAt(2, [{ type: 'text', text: 'hi' }], { stop_reason: 'end_turn' })]);
    advance(t, 3999);
    assert.equal(lastAt(), T(1), 'not seen before 4 s');
    advance(t, 1);
    assert.equal(lastAt(), T(2), 'seen at 4 s');

    w.setRunning(true);
    appendJsonl(file, [assistantAt(3, [{ type: 'text', text: 'again' }], { stop_reason: 'end_turn' })]);
    advance(t, 499);
    assert.equal(lastAt(), T(2), 'not seen before 500 ms');
    advance(t, 1);
    assert.equal(lastAt(), T(3), 'seen at 500 ms');

    w.setRunning(false);
    appendJsonl(file, [assistantAt(4, [{ type: 'text', text: 'later' }], { stop_reason: 'end_turn' })]);
    advance(t, 3999);
    assert.equal(lastAt(), T(3), 'back to 4 s after stopping');
    advance(t, 1);
    assert.equal(lastAt(), T(4));
  });

  test('working sub-agents are listed oldest first, before the finished ones', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/w');
    writeJsonl(path.join(dir, 'o1.jsonl'), [{ type: 'user', message: { content: 'go' } }]);
    // Made while running: a stopped watcher would settle them as finished.
    const w = new SessionWatch('d', '/w', () => {}, { sessionId: 'o1', projectsDir: projects });
    t.after(() => w.stop());
    w.setRunning(true);
    const sub = path.join(dir, 'o1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    const working = (sec) => [assistantAt(sec, [{ type: 'tool_use', id: 'u' + sec, name: 'Read', input: { file_path: '/f' } }])];
    writeJsonl(path.join(sub, 'agent-w1.jsonl'), working(10));
    writeJsonl(path.join(sub, 'agent-w2.jsonl'), working(30));
    writeJsonl(path.join(sub, 'agent-w3.jsonl'), working(20));
    writeJsonl(path.join(sub, 'agent-d1.jsonl'), [assistantAt(40, [{ type: 'text', text: 'done' }], { stop_reason: 'end_turn' })]);
    // Folder order is up to the file system: list it in reverse name order,
    // which is neither the start order nor done-last.
    const realReaddir = fs.readdirSync;
    t.mock.method(fs, 'readdirSync', (p, ...rest) => {
      const names = realReaddir(p, ...rest);
      return String(p).endsWith('subagents') ? [...names].sort().reverse() : names;
    });
    advance(t, 500);
    const s = w.snapshot();
    assert.deepEqual(s.subs.map((x) => [x.id, x.status, x.startedAt]), [
      ['w1', 'working', T(10)], ['w3', 'working', T(20)], ['w2', 'working', T(30)], ['d1', 'done', T(40)],
    ]);
  });

  test('the model that really ran wins over meta.model; meta.model fills in when none ran', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/w');
    writeJsonl(path.join(dir, 'm1.jsonl'), [{ type: 'user', message: { content: 'go' } }]);
    const sub = path.join(dir, 'm1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    writeJsonl(path.join(sub, 'agent-ran.jsonl'), [assistantAt(1, [{ type: 'tool_use', id: 'r1', name: 'Read', input: {} }], { model: 'claude-haiku-5-5' })]);
    fs.writeFileSync(path.join(sub, 'agent-ran.meta.json'), JSON.stringify({ agentType: 'tester', model: 'claude-opus-5-5' }));
    writeJsonl(path.join(sub, 'agent-quiet.jsonl'), [{ type: 'user', parentUuid: null, message: { content: 'wait' } }]);
    fs.writeFileSync(path.join(sub, 'agent-quiet.meta.json'), JSON.stringify({ agentType: 'planner', model: 'claude-sonnet-5-5' }));
    const w = new SessionWatch('d', '/w', () => {}, { sessionId: 'm1', projectsDir: projects });
    t.after(() => w.stop());
    w.setRunning(true);
    const s = w.snapshot();
    const model = (id) => s.subs.find((x) => x.id === id).model;
    assert.equal(model('ran'), 'claude-haiku-5-5');
    assert.equal(model('quiet'), 'claude-sonnet-5-5');
    assert.deepEqual(s.usage.tester.models, ['claude-haiku-5-5']);
    assert.deepEqual(s.usage.planner.models, ['claude-sonnet-5-5']);
  });

  // A team role may be named "constructor" (BUGS.md #5); "__proto__" and
  // "toString" can only come from the log. Each is counted like any other type.
  test('agent types that exist on every object are counted like any other', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/w');
    writeJsonl(path.join(dir, 'k1.jsonl'), [{ type: 'user', message: { content: 'go' } }]);
    const sub = path.join(dir, 'k1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    const types = ['constructor', '__proto__', 'toString', 'constructor'];
    types.forEach((type, i) => {
      writeJsonl(path.join(sub, `agent-k${i}.jsonl`), [assistantAt(i + 1, [{ type: 'text', text: 'hi' }], { model: HAIKU })]);
      fs.writeFileSync(path.join(sub, `agent-k${i}.meta.json`), JSON.stringify({ agentType: type }));
    });
    const w = new SessionWatch('d', '/w', () => {}, { sessionId: 'k1', projectsDir: projects });
    t.after(() => w.stop());
    w.setRunning(true);
    const s = w.snapshot();
    assert.deepEqual(s.subs.map((x) => x.type).sort(), [...types].sort());
    assert.deepEqual(Object.getPrototypeOf(s.usage), Object.prototype, 'a plain object, its prototype untouched');
    assert.deepEqual(Object.keys(s.usage).sort(), ['__proto__', 'constructor', 'toString']);
    assert.deepEqual(Object.getOwnPropertyDescriptor(s.usage, 'constructor')?.value, { count: 2, models: [HAIKU], lastAt: T(4) });
    assert.deepEqual(Object.getOwnPropertyDescriptor(s.usage, '__proto__')?.value, { count: 1, models: [HAIKU], lastAt: T(2) });
    assert.deepEqual(Object.getOwnPropertyDescriptor(s.usage, 'toString')?.value, { count: 1, models: [HAIKU], lastAt: T(3) });
  });

  test('only the 8 most recently finished sub-agents are listed', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/w');
    writeJsonl(path.join(dir, 's2.jsonl'), [{ type: 'user', message: { content: 'go' } }]);
    const sub = path.join(dir, 's2', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    for (let i = 0; i < 10; i++) {
      writeJsonl(path.join(sub, `agent-d${i}.jsonl`), [{ type: 'assistant', timestamp: new Date(T(i)).toISOString(), message: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }]);
    }
    const w = new SessionWatch('d', '/w', () => {}, { sessionId: 's2', projectsDir: projects });
    t.after(() => w.stop());
    w.setRunning(true);
    const s = w.snapshot();
    assert.deepEqual(s.subs.map((x) => x.id), ['d9', 'd8', 'd7', 'd6', 'd5', 'd4', 'd3', 'd2']);
    assert.deepEqual(s.counts, { working: 0, done: 10, total: 10 });
  });
});

group('SessionWatch: following /clear', () => {
  const OLD = 'aaaaaaaa-0000-4000-8000-000000000001';
  const NEW = 'aaaaaaaa-0000-4000-8000-000000000002';
  const OTHER = 'aaaaaaaa-0000-4000-8000-000000000003';

  function setup(t) {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/work/notes');
    fs.copyFileSync(fixturePath('clear/old.jsonl'), path.join(dir, OLD + '.jsonl'));
    const calls = [];
    const snaps = [];
    const w = new SessionWatch('desk-c', '/work/notes', (...a) => snaps.push(a), {
      sessionId: OLD, projectsDir: projects, onSession: (...a) => calls.push(a),
    });
    t.after(() => w.stop());
    w.setRunning(true);
    return { dir, w, calls, snaps };
  }

  test('a derived-from record with via "clear" is followed, and onSession gets the new id', (t) => {
    const { dir, w, calls, snaps } = setup(t);
    assert.deepEqual([last(snaps).sessionId, last(snaps).main.status], [OLD, 'idle']);
    fs.copyFileSync(fixturePath('clear/new-clear.jsonl'), path.join(dir, NEW + '.jsonl'));
    advance(t, 1500);
    assert.deepEqual(calls, [], 'the folder is looked at every 2 s');
    advance(t, 500);
    assert.deepEqual(calls, [['desk-c', NEW]]);
    assert.equal(w.sessionId, NEW);
    const s = last(snaps);
    assert.equal(s.sessionId, NEW);
    // A fresh main agent, fed from the new file only.
    assert.deepEqual([s.main.status, s.main.current, s.main.startedAt, s.main.toolCount], ['working', { cat: 'think', label: 'Thinking', detail: '', t: T(102) }, T(101), 0]);

    // A second /clear in the new conversation is followed too.
    const NEXT = 'aaaaaaaa-0000-4000-8000-0000000000ff';
    writeJsonl(path.join(dir, NEXT + '.jsonl'), [{ type: 'derived-from', sessions: [{ id: NEW, via: 'clear' }] }]);
    advance(t, 2000);
    assert.deepEqual(calls, [['desk-c', NEW], ['desk-c', NEXT]]);
  });

  // A /clear just before the session ends (or the app quits) must not wait
  // for the next scan: there may be none, and the desk would resume the
  // conversation from before the /clear.
  test('a session that ends looks for a /clear file at once', (t) => {
    const { dir, w, calls, snaps } = setup(t);
    fs.copyFileSync(fixturePath('clear/new-clear.jsonl'), path.join(dir, NEW + '.jsonl'));
    advance(t, 500);
    assert.deepEqual(calls, [], 'not yet: the folder is looked at every 2 s');
    w.setRunning(false);
    assert.deepEqual(calls, [['desk-c', NEW]]);
    assert.equal(w.sessionId, NEW);
    assert.equal(last(snaps).sessionId, NEW);
    assert.equal(last(snaps).running, false);
  });

  test('checkClear() looks at once, without the 2 s wait, and follows a /clear only once', (t) => {
    const { dir, w, calls } = setup(t);
    fs.copyFileSync(fixturePath('clear/new-clear.jsonl'), path.join(dir, NEW + '.jsonl'));
    advance(t, 100);
    w.checkClear();
    assert.deepEqual(calls, [['desk-c', NEW]]);
    w.checkClear();
    w.setRunning(false);
    advance(t, 10000);
    assert.deepEqual(calls, [['desk-c', NEW]]);
  });

  test('a session that ends does not follow a fork or a /clear of another session', (t) => {
    const { dir, w, calls } = setup(t);
    fs.copyFileSync(fixturePath('clear/new-fork.jsonl'), path.join(dir, OTHER + '.jsonl'));
    fs.copyFileSync(fixturePath('clear/new-other.jsonl'), path.join(dir, 'aaaaaaaa-0000-4000-8000-000000000004.jsonl'));
    advance(t, 500);
    w.setRunning(false);
    advance(t, 30000);
    assert.deepEqual(calls, []);
    assert.equal(w.sessionId, OLD);
  });

  test('a fork (via "fork") is not followed', (t) => {
    const { dir, w, calls } = setup(t);
    fs.copyFileSync(fixturePath('clear/new-fork.jsonl'), path.join(dir, OTHER + '.jsonl'));
    advance(t, 30000);
    assert.deepEqual(calls, []);
    assert.equal(w.sessionId, OLD);
  });

  test('a /clear of another session is not followed', (t) => {
    const { dir, w, calls } = setup(t);
    fs.copyFileSync(fixturePath('clear/new-other.jsonl'), path.join(dir, OTHER + '.jsonl'));
    advance(t, 30000);
    assert.deepEqual(calls, []);
    assert.equal(w.sessionId, OLD);
  });

  test('a file whose head is written late is still followed within 20 s of first seeing it', (t) => {
    const { dir, calls } = setup(t);
    const file = path.join(dir, NEW + '.jsonl');
    fs.writeFileSync(file, ''); // seen first at the scan at +2 s
    advance(t, 21500);
    assert.deepEqual(calls, []);
    fs.copyFileSync(fixturePath('clear/new-clear.jsonl'), file);
    advance(t, 500); // scan at +22 s: 20 s after first seen
    assert.deepEqual(calls, [['desk-c', NEW]]);
  });

  test('a file whose head comes after 20 s is given up', (t) => {
    const { dir, w, calls } = setup(t);
    const file = path.join(dir, NEW + '.jsonl');
    fs.writeFileSync(file, '');
    advance(t, 22000); // the scan at +22 s gives up
    fs.copyFileSync(fixturePath('clear/new-clear.jsonl'), file);
    advance(t, 30000);
    assert.deepEqual(calls, []);
    assert.equal(w.sessionId, OLD);
  });

  test('after /clear the old sub-agents, calls and results are forgotten', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/work/parser');
    copySubagentsFixture(dir);
    const snaps = [];
    const calls = [];
    const w = new SessionWatch('desk-s', '/work/parser', (...a) => snaps.push(a), {
      sessionId: SUB_SID, projectsDir: projects, onSession: (...a) => calls.push(a),
    });
    t.after(() => w.stop());
    w.setRunning(true);
    assert.equal(last(snaps).counts.total, 5);
    assert.equal(last(snaps).main.toolCount, 4);

    // The new conversation reuses call ids the old one had: toolu_A1 got its
    // result before /clear, toolu_A3 was started but never answered. Its own
    // foreground sub-agents with those ids must not count as answered.
    const NEW = 'cccccccc-0000-4000-8000-000000000001';
    writeJsonl(path.join(dir, NEW + '.jsonl'), [
      { type: 'derived-from', sessions: [{ id: SUB_SID, via: 'clear' }] },
      { type: 'user', timestamp: new Date(T(200)).toISOString(), message: { content: 'Carry on' } },
      { type: 'user', timestamp: new Date(T(201)).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_A3', content: 'late' }] } },
    ]);
    const sub = path.join(dir, NEW, 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    for (const [n, useId] of [['b1', 'toolu_A1'], ['b2', 'toolu_A3']]) {
      writeJsonl(path.join(sub, `agent-${n}.jsonl`), [assistantAt(202, [{ type: 'tool_use', id: 'x' + n, name: 'Read', input: { file_path: '/f' } }])]);
      fs.writeFileSync(path.join(sub, `agent-${n}.meta.json`), JSON.stringify({ agentType: 'reviewer', toolUseId: useId, requestShape: 'foreground' }));
    }
    advance(t, 2000);
    assert.deepEqual(calls, [['desk-s', NEW]]);
    const s = last(snaps);
    assert.deepEqual(s.subs.map((x) => [x.id, x.status]), [['b1', 'working'], ['b2', 'working']]);
    assert.deepEqual(s.counts, { working: 2, done: 0, total: 2 });
    assert.deepEqual([s.main.status, s.main.current.label, s.main.toolCount, s.main.history, s.main.startedAt],
      ['working', 'Reading your message', 0, [], T(200)]);
  });

  // Intended: the desk may have been opened on the older conversation on
  // purpose (from the sidebar). Following a /clear file that was already
  // there would make it jump away from it.
  test('a /clear file that existed before the watcher started is not followed', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/work/notes');
    fs.copyFileSync(fixturePath('clear/old.jsonl'), path.join(dir, OLD + '.jsonl'));
    fs.copyFileSync(fixturePath('clear/new-clear.jsonl'), path.join(dir, NEW + '.jsonl'));
    const calls = [];
    const w = new SessionWatch('desk-c', '/work/notes', () => {}, { sessionId: OLD, projectsDir: projects, onSession: (...a) => calls.push(a) });
    t.after(() => w.stop());
    w.setRunning(true);
    advance(t, 10000);
    assert.deepEqual(calls, []);
    // Not when the session ends or at a look without the wait either.
    w.checkClear();
    w.setRunning(false);
    assert.deepEqual(calls, []);
  });
});

// ======================================== a partly written last line ====
// test/fixtures/partial.jsonl ends in the middle of its last record, with no
// newline, as if read while Claude was writing it. (It is never read with
// readFixture(), which wants whole lines.)
group('partial.jsonl: a last line cut mid-record', () => {
  const SID = '44444444-4444-4444-8444-444444444444';
  // The record the last line was cut from: same keys, same order.
  const LAST = {
    parentUuid: '00000000-0000-4000-8000-000000000403', isSidechain: false, userType: 'external', cwd: '/work/release',
    sessionId: SID, version: '2.9.0', type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_d1', content: 'dry run ok — 3 files would change' }] },
    uuid: '00000000-0000-4000-8000-000000000404', timestamp: '2026-12-01T10:00:04.000Z',
  };
  // The fixture text, and the rest of the cut line in three pieces: up to the
  // middle of the 3-byte "—", the rest of the record, and its newline.
  function pieces() {
    const text = fs.readFileSync(fixturePath('partial.jsonl'), 'utf8');
    assert.ok(!text.endsWith('\n'), 'the fixture ends mid-record');
    const cut = text.slice(text.lastIndexOf('\n') + 1);
    const full = Buffer.from(JSON.stringify(LAST) + '\n');
    assert.ok(full.toString().startsWith(cut) && cut.length > 0, 'the last line is a cut of LAST');
    const rest = full.subarray(Buffer.byteLength(cut));
    const dash = rest.indexOf(Buffer.from('—'));
    return { text, rest1: rest.subarray(0, dash + 1), rest2: rest.subarray(dash + 1, rest.length - 1), newline: '\n' };
  }
  const ROWS = [
    /* 0 prompt         */ S(true, 'working', ['think', 'Reading your message', 'Check the release script', T(1)], [], 0, R(T(1), T(1), '', '')),
    /* 1 thinking       */ S(true, 'working', THINK(2), [], 0, R(T(1), T(2), OPUS, '')),
    /* 2 text + Bash    */ S(true, 'working', ['run', 'Dry-run the release', './release.sh --dry-run', T(3)], ['toolu_d1'], 1, R(T(1), T(3), OPUS, 'o')),
  ];
  const COMPLETED = /* 3 the cut result, once whole */ S(true, 'working', THINK(4), [], 1, R(T(1), T(4), OPUS, 'd'));

  test('Tail + apply(): the whole records, then the cut one once, when it is complete', (t) => {
    mockTime(t);
    const { text, rest1, rest2, newline } = pieces();
    const file = path.join(tmpFor(t), 's.jsonl');
    fs.writeFileSync(file, text);
    const tail = new Tail(file);
    const a = newAgent('main', 'main');
    const recs = tail.read();
    assert.equal(recs.length, 3, 'the cut line is held back');
    recs.forEach((rec, i) => assert.deepEqual(view(apply(a, rec, null), a), ROWS[i], `state after record ${i}`));

    assert.deepEqual(tail.read(), []);
    fs.appendFileSync(file, rest1); // more of it, ending inside "—"
    assert.deepEqual(tail.read(), [], 'still half-written');
    assert.deepEqual(view(true, a), ROWS[2], 'state unchanged while half-written');

    fs.appendFileSync(file, rest2); // the whole record, but no newline yet
    assert.deepEqual(tail.read(), [], 'not given before its newline');

    fs.appendFileSync(file, newline);
    const done = tail.read();
    assert.deepEqual(done, [LAST], 'given whole, "—" intact');
    assert.deepEqual(view(apply(a, done[0], null), a), COMPLETED, 'state after the completed record');
    assert.deepEqual(tail.read(), [], 'given only once');
  });

  test('SessionWatch: no update while the line is half-written, exactly one when it is complete', (t) => {
    mockTime(t);
    const { projects, dir } = projectFolder(t, '/work/release');
    const { text, rest1, rest2, newline } = pieces();
    const snaps = [];
    const w = new SessionWatch('desk-p', '/work/release', (...x) => snaps.push(x), { sessionId: SID, projectsDir: projects });
    t.after(() => w.stop());
    w.setRunning(true); // running before the file appears, as in the app
    const file = path.join(dir, SID + '.jsonl');
    fs.writeFileSync(file, text);
    advance(t, 1500);
    const main = () => { const m = last(snaps).main; return [m.status, m.current, m.pending, m.toolCount, m.startedAt, m.lastAt, m.model, m.history.map((h) => h.done)]; };
    assert.equal(last(snaps).found, true);
    assert.deepEqual(main(), ['working', { cat: 'run', label: 'Dry-run the release', detail: './release.sh --dry-run', t: T(3) }, 1, 1, T(1), T(3), OPUS, [false]]);
    const n = snaps.length;

    fs.appendFileSync(file, rest1);
    advance(t, 1000);
    fs.appendFileSync(file, rest2); // whole, but no newline yet
    advance(t, 1000);
    assert.equal(snaps.length, n, 'no update while half-written');

    fs.appendFileSync(file, newline);
    advance(t, 500);
    assert.equal(snaps.length, n + 1, 'one update when complete');
    assert.deepEqual(main(), ['working', { cat: 'think', label: 'Thinking', detail: '', t: T(4) }, 0, 1, T(1), T(4), OPUS, [true]]);
    advance(t, 2000);
    assert.equal(snaps.length, n + 1, 'and only one');
  });
});

// ========================================================= format drift ====
// Records apply() does not recognise are counted, so the agents panel can say
// so instead of staying idle (phase 4). The fixtures in test/fixtures/drift/
// are synthetic.

// The types with nothing to show, as listed in agents.js (QUIET_TYPES).
const QUIET = [
  'data-flow-records', 'data-flow-incomplete', 'attachment', 'api-request', 'api-request-blob',
  'api-request-route', 'api-request-shape', 'session-owner', 'atis-latch', 'last-prompt', 'mode',
  'permission-mode', 'ai-title', 'queue-operation', 'file-history-snapshot', 'file-history-delta',
  'tools-used', 'custom-title', 'agent-name', 'cost-state', 'bridge-session', 'derived-from',
  'relocated', 'fork-context-ref', 'call-started', 'summary', 'progress',
];
const asst = (content) => ({ type: 'assistant', message: { content } });
const usr = (content) => ({ type: 'user', message: { content } });

group('unrecognised()', () => {
  test('known shapes give null', () => {
    const known = [
      ...QUIET.map((type) => ({ type })),
      { type: 'system' }, { type: 'system', subtype: 'turn_duration' }, { type: 'system', subtype: 'not-yet-invented' },
      usr('a prompt'), usr(''), usr([]),
      usr([{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }, { type: 'text', text: 'hi' }, { type: 'image', source: {} }, { type: 'document', source: {} }]),
      asst([]),
      asst([{ type: 'thinking', thinking: '' }, { type: 'redacted_thinking', data: '' }, { type: 'text', text: 'hi' }]),
      asst([{ type: 'tool_use', id: 'a', name: 'Read', input: {} }]),
      asst([{ type: 'tool_use', id: 'b', name: 'SomeToolFromTheFuture' }, { type: 'tool_use', id: 'c', name: '' }]),
      { type: 'assistant', message: { content: [], model: 'x', stop_reason: 'end_turn' }, extra: { anything: 1 } },
    ];
    for (const rec of known) assert.equal(unrecognised(rec), null, JSON.stringify(rec));
  });

  test('odd records get a short name of what is odd', () => {
    const cases = [
      [null, 'not a record'], [undefined, 'not a record'], [5, 'not a record'], ['text', 'not a record'],
      [true, 'not a record'], [[], 'not a record'], [[{ type: 'user' }], 'not a record'],
      [{}, 'no type'], [{ type: '' }, 'no type'], [{ type: '  ' }, 'no type'], [{ type: 5 }, 'no type'], [{ type: null }, 'no type'], [{ type: ['user'] }, 'no type'],
      [{ type: 'assistant_message' }, 'assistant_message'],
      [{ type: 'constructor' }, 'constructor'], [JSON.parse('{"type":"__proto__"}'), '__proto__'], [{ type: 'toString' }, 'toString'],
      [{ type: 'assistant' }, 'assistant: odd content'],
      [{ type: 'assistant', message: null }, 'assistant: odd content'],
      [{ type: 'assistant', message: 'hi' }, 'assistant: odd content'],
      [asst('plain text'), 'assistant: odd content'],
      [asst({ 0: { type: 'text' } }), 'assistant: odd content'],
      [{ type: 'user' }, 'user: odd content'],
      [usr(5), 'user: odd content'], [usr(null), 'user: odd content'],
      [asst([null]), 'assistant: block not an object'], [asst(['text']), 'assistant: block not an object'],
      [asst([['x']]), 'assistant: block not an object'], [usr([null]), 'user: block not an object'],
      [asst([{}]), 'assistant: block without type'], [asst([{ type: 3 }]), 'assistant: block without type'],
      [asst([{ type: 'server_tool_use', name: 'web' }]), 'assistant: server_tool_use block'],
      [asst([{ type: 'tool_result' }]), 'assistant: tool_result block'],
      [usr([{ type: 'tool_use', name: 'Read' }]), 'user: tool_use block'],
      [usr([{ type: 'thinking' }]), 'user: thinking block'],
      [asst([{ type: 'tool_use', id: 'x', input: {} }]), 'assistant: tool_use without name'],
      [asst([{ type: 'tool_use', id: 'x', name: 5 }]), 'assistant: tool_use without name'],
      [asst([{ type: 'tool_use', id: 'x', name: null }]), 'assistant: tool_use without name'],
      [asst([{ type: 'text', text: 5 }]), 'assistant: odd text'], [asst([{ type: 'text' }]), 'assistant: odd text'],
      [usr([{ type: 'text', text: {} }]), 'user: odd text'],
      // The first odd block names the record.
      [asst([{ type: 'text', text: 'ok' }, { type: 'mystery' }, null]), 'assistant: mystery block'],
    ];
    for (const [rec, name] of cases) assert.equal(unrecognised(rec), name, JSON.stringify(rec));
  });

  test('never throws, whatever it is given', () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const boom = () => { throw new Error('boom'); };
    const cases = [
      revoked.proxy,
      Object.defineProperty({}, 'type', { get: boom }),
      Object.defineProperty({ type: 'assistant' }, 'message', { get: boom }),
      { type: 'assistant', message: Object.defineProperty({}, 'content', { get: boom }) },
      asst([Object.defineProperty({}, 'type', { get: boom })]),
      asst([Object.defineProperty({ type: 'tool_use' }, 'name', { get: boom })]),
    ];
    for (const rec of cases) assert.equal(unrecognised(rec), 'not readable');
    assert.equal(unrecognised(Object.create(null)), 'no type');
    assert.equal(unrecognised(Object.assign(Object.create(null), { type: 'user', message: { content: 'x' } })), null);
    assert.equal(unrecognised(() => {}), 'not a record');
    assert.equal(unrecognised(Symbol('s')), 'not a record');
  });

  test('every line of the existing fixtures is recognised', () => {
    const names = ['normal.jsonl', 'interrupted.jsonl', 'clear/old.jsonl', 'clear/new-clear.jsonl', 'clear/new-fork.jsonl',
      'clear/new-other.jsonl', ...fs.readdirSync(fixturePath('subagents')).filter((n) => n.endsWith('.jsonl')).map((n) => 'subagents/' + n)];
    for (const name of names) {
      readFixture(name).forEach((rec, i) => assert.equal(unrecognised(rec), null, `${name}:${i + 1}`));
    }
    // partial.jsonl: its complete lines (the last one is cut).
    const lines = fs.readFileSync(fixturePath('partial.jsonl'), 'utf8').split('\n').slice(0, -1);
    assert.equal(lines.length, 3);
    for (const l of lines) assert.equal(unrecognised(JSON.parse(l)), null);
    for (const { rec } of bigTranscript(20, 1000).lines) assert.equal(unrecognised(rec), null);
  });
});

group('Tail: lines that are not JSON', () => {
  test('complete lines that are not JSON are counted per read; empty lines and a half-written last line are not', (t) => {
    const file = path.join(tmpFor(t), 's.jsonl');
    fs.writeFileSync(file, '{"n":1}\n\nnot json\n{"n":2\nnull\n{"n":3}\n{"n":');
    const tail = new Tail(file);
    assert.equal(tail.notJson, 0, 'nothing read yet');
    assert.deepEqual(tail.read(), [{ n: 1 }, null, { n: 3 }], 'null is JSON: given; apply() skips it');
    assert.equal(tail.notJson, 2);
    assert.deepEqual(tail.read(), []);
    assert.equal(tail.notJson, 0, 'nothing new: none');
    fs.appendFileSync(file, '4}');
    assert.deepEqual(tail.read(), []);
    assert.equal(tail.notJson, 0, 'still half-written: not counted');
    fs.appendFileSync(file, '\nbroken {\n');
    assert.deepEqual(tail.read(), [{ n: 4 }]);
    assert.equal(tail.notJson, 1, 'only the new broken line');
    fs.appendFileSync(file, '{"n":5');
    assert.deepEqual(tail.read(), []);
    assert.equal(tail.notJson, 0);
    fs.appendFileSync(file, 'x\n'); // the held-back line ends up broken
    assert.deepEqual(tail.read(), []);
    assert.equal(tail.notJson, 1);
  });

  test('a missing file counts nothing, also after an earlier read with broken lines', (t) => {
    const file = path.join(tmpFor(t), 's.jsonl');
    const tail = new Tail(file);
    assert.deepEqual(tail.read(), []);
    assert.equal(tail.notJson, 0);
    fs.writeFileSync(file, 'oops\n');
    tail.read();
    assert.equal(tail.notJson, 1);
    fs.rmSync(file); // the test's own temp file
    assert.deepEqual(tail.read(), []);
    assert.equal(tail.notJson, 0);
  });
});

// ---- the count in SessionWatch's snapshots (fixtures in test/fixtures/drift/)
const ts = (sec) => new Date(T(sec)).toISOString();
const NONE = { count: 0, kinds: [] };
// A watcher on session `sid` in a new project folder, with its log written
// from `text` first (if given). Errors of the watcher are caught and kept.
function driftWatch(t, sid, text = null, { running = false } = {}) {
  mockTime(t);
  const { projects, dir } = projectFolder(t, '/work/drift');
  const file = path.join(dir, sid + '.jsonl');
  if (text !== null) fs.writeFileSync(file, text);
  const errors = t.mock.method(console, 'error', () => {});
  const snaps = [];
  const w = new SessionWatch('desk-d', '/work/drift', (...a) => snaps.push(a), { sessionId: sid, projectsDir: projects });
  t.after(() => w.stop());
  if (running) w.setRunning(true);
  return { dir, file, w, snaps, errors };
}

group('SessionWatch: format drift', () => {
  test('drift/renamed.jsonl: the agent stays idle, and the snapshot says what was not recognised', (t) => {
    const SID = '55555555-5555-4555-8555-555555555555';
    const { snaps } = driftWatch(t, SID, fs.readFileSync(fixturePath('drift/renamed.jsonl'), 'utf8'), { running: true });
    const s = last(snaps);
    assert.deepEqual([s.found, s.running], [true, true]);
    assert.deepEqual([s.main.status, s.main.current, s.main.toolCount, s.main.history, s.main.startedAt, s.main.model],
      ['idle', { cat: 'idle', label: 'Waiting for you', detail: '', t: NOW }, 0, [], null, '']);
    assert.deepEqual(s.unrecognised, { count: 5, kinds: ['user_message', 'assistant_message'] });
  });

  test('drift/known-types.jsonl: one record of every known type, nothing flagged', (t) => {
    const recs = readFixture('drift/known-types.jsonl');
    const types = new Set(recs.map((r) => r.type));
    for (const type of [...QUIET, 'user', 'assistant', 'system']) assert.ok(types.has(type), `the fixture has a "${type}" record`);
    const SID = '66666666-6666-4666-8666-666666666666';
    const { snaps, errors } = driftWatch(t, SID, fs.readFileSync(fixturePath('drift/known-types.jsonl'), 'utf8'), { running: true });
    const s = last(snaps);
    assert.equal(errors.mock.callCount(), 0);
    assert.deepEqual(s.unrecognised, NONE);
    assert.deepEqual([s.main.status, s.main.toolCount], ['idle', 2], 'the records were applied');
  });

  test('the existing fixtures are not flagged', (t) => {
    const { dir } = driftWatch(t, 'none');
    for (const [name, sid] of [['normal.jsonl', 'n1'], ['interrupted.jsonl', 'n2'], ['partial.jsonl', 'n3'], ['clear/old.jsonl', 'n4'], ['clear/new-clear.jsonl', 'n5']]) {
      fs.copyFileSync(fixturePath(name), path.join(dir, sid + '.jsonl'));
      const w2 = new SessionWatch('desk-' + sid, '/work/drift', () => {}, { sessionId: sid, projectsDir: path.dirname(dir) });
      t.after(() => w2.stop());
      assert.equal(w2.snapshot().found, true, name);
      assert.deepEqual(w2.snapshot().unrecognised, NONE, name);
    }
    // The sub-agents fixture, with its sub-agent logs.
    copySubagentsFixture(dir);
    const w3 = new SessionWatch('desk-s', '/work/drift', () => {}, { sessionId: SUB_SID, projectsDir: path.dirname(dir) });
    t.after(() => w3.stop());
    assert.equal(w3.snapshot().counts.total, 5);
    assert.deepEqual(w3.snapshot().unrecognised, NONE);
  });

  test('odd records are counted and skipped: the records after them are applied in the same poll', (t) => {
    const prompt = line({ type: 'user', timestamp: ts(1), message: { content: 'Synthetic prompt' } });
    const { file, snaps, errors } = driftWatch(t, 'odd-1', null, { running: true });
    fs.writeFileSync(file, prompt);
    advance(t, 1500); // the file is looked for again after 1.5 s
    assert.deepEqual([last(snaps).main.current.label, last(snaps).unrecognised], ['Reading your message', NONE]);
    const n = snaps.length;
    // One read: odd records first, then a good one (BUGS.md 4).
    fs.appendFileSync(file, [
      line(asst([{ type: 'tool_use', id: 'x1', input: {} }])), // no name: a general label
      line(asst([null])),
      'null\n',
      line(asst('plain text')),
      line(asst([{ type: 'server_tool_use', id: 'x2', name: 'web' }])),
      '{"type":"assistant", broken\n',
      line(asst([{ type: 'tool_use', id: 'x3', name: 'Read', input: { file_path: '/w/after.js' } }])),
    ].join(''));
    advance(t, 500);
    assert.equal(errors.mock.callCount(), 0, 'nothing threw');
    assert.equal(snaps.length, n + 1, 'sent in that poll');
    const s = last(snaps);
    assert.deepEqual(s.unrecognised, {
      count: 6,
      kinds: ['not JSON', 'assistant: tool_use without name', 'assistant: block not an object', 'not a record', 'assistant: odd content'],
    });
    // Every record was applied: the nameless call and the one after it.
    assert.deepEqual([s.main.status, s.main.current.label, s.main.toolCount], ['working', 'Reading after.js', 2]);
    advance(t, 5000);
    assert.equal(snaps.length, n + 1, 'counted once, sent once');
  });

  test('a half-written last line is not counted; once complete it is judged once', (t) => {
    const first = line({ type: 'user', timestamp: ts(1), message: { content: 'Synthetic prompt' } });
    const odd = line({ type: 'assistant_message', timestamp: ts(2), message: { content: [] } });
    const good = line({ type: 'assistant', timestamp: ts(3), message: { content: [{ type: 'text', text: 'Synthetic' }] } });
    const { file, snaps } = driftWatch(t, 'half-1', first + odd.slice(0, 20), { running: true });
    assert.deepEqual(last(snaps).unrecognised, NONE);
    fs.appendFileSync(file, odd.slice(20, -1)); // whole, but no newline yet
    advance(t, 1000);
    assert.deepEqual(last(snaps).unrecognised, NONE, 'not before its newline');
    fs.appendFileSync(file, '\n');
    advance(t, 500);
    assert.deepEqual(last(snaps).unrecognised, { count: 1, kinds: ['assistant_message'] });
    const n = snaps.length;
    advance(t, 2000);
    assert.equal(snaps.length, n, 'judged once');
    // A known record written in two parts is not counted.
    fs.appendFileSync(file, good.slice(0, 30));
    advance(t, 500);
    fs.appendFileSync(file, good.slice(30));
    advance(t, 500);
    assert.deepEqual(last(snaps).unrecognised, { count: 1, kinds: ['assistant_message'] });
    assert.equal(last(snaps).main.current.label, 'Writing a reply');
  });

  test('an odd record in a sub-agent log is counted, also a null line, and the records after it are applied', (t) => {
    const { dir, snaps, errors } = driftWatch(t, SUB_SID, null, { running: true });
    const sub = copySubagentsFixture(dir);
    advance(t, 1500);
    assert.deepEqual(last(snaps).unrecognised, NONE);
    appendJsonl(path.join(sub, 'agent-a3.jsonl'), [{ type: 'assistant', timestamp: ts(60), message: { content: [{ type: 'citation' }] } }]);
    advance(t, 500);
    assert.deepEqual(last(snaps).unrecognised, { count: 1, kinds: ['assistant: citation block'] });
    // One read: the null line first, then another odd record, then a good
    // one. All counted in that poll; the good one is applied (BUGS.md 4).
    fs.appendFileSync(path.join(sub, 'agent-a3.jsonl'), 'null\n' + line({ type: 'tool-progress', timestamp: ts(61) }) +
      line({ type: 'assistant', timestamp: ts(62), message: { content: [{ type: 'tool_use', id: 'z9', name: 'Grep', input: { pattern: 'after' } }] } }));
    advance(t, 500);
    assert.equal(errors.mock.callCount(), 0, 'nothing threw');
    assert.deepEqual(last(snaps).unrecognised, { count: 3, kinds: ['assistant: citation block', 'not a record', 'tool-progress'] });
    assert.equal(last(snaps).subs.find((a) => a.id === 'a3').current.label, 'Searching “after”');
  });

  test('/clear: the count of the new conversation starts at 0', (t) => {
    const OLD = 'aaaaaaaa-0000-4000-8000-000000000001';
    const NEW = 'aaaaaaaa-0000-4000-8000-000000000002';
    const old = fs.readFileSync(fixturePath('clear/old.jsonl'), 'utf8') + line({ type: 'assistant_message', timestamp: ts(50) });
    const { dir, w, snaps } = driftWatch(t, OLD, old, { running: true });
    assert.deepEqual(last(snaps).unrecognised, { count: 1, kinds: ['assistant_message'] });
    fs.copyFileSync(fixturePath('clear/new-clear.jsonl'), path.join(dir, NEW + '.jsonl'));
    advance(t, 2000);
    assert.equal(w.sessionId, NEW);
    assert.deepEqual(last(snaps).unrecognised, NONE);
  });

  test('more than 5 kinds: the first 5 are listed and the count is complete; a long name is cut', (t) => {
    const long = 'a-type-with-a-very-long-name\n\nand   white space ' + 'x'.repeat(200);
    const types = [long, 't2', 't3', 't2', 't4', 't5', 't6', 't7'];
    const { snaps } = driftWatch(t, 'many-1', types.map((type) => line({ type })).join(''), { running: true });
    const u = last(snaps).unrecognised;
    assert.equal(u.count, 8);
    assert.deepEqual(u.kinds.slice(1), ['t2', 't3', 't4', 't5']);
    assert.equal(u.kinds[0], 'a-type-with-a-very-long-name and white …', 'white space runs are one space; 39 characters and "…"');
    assert.equal(u.kinds[0].length, 40);
  });
});

// ================================================ the panel's warning text ====
// driftHtml() from renderer/agents-view.js. Loading that page module needs only
// window.OfficeShared; nothing of the page runs here.
group('agents panel: the "format not recognised" text', () => {
  const load = async () => {
    globalThis.window ??= { OfficeShared: require('../shared') };
    return (await import('../renderer/agents-view.js')).driftHtml;
  };
  const TAIL = 'What it shows may be incomplete. The session itself is not affected.';

  test('one record or several, with the names in brackets', async () => {
    const driftHtml = await load();
    assert.equal(driftHtml({ count: 1, kinds: ['assistant_message'] }),
      `<b>Format not recognised</b>Claude wrote 1 record this panel cannot read (assistant_message). ${TAIL}`);
    assert.equal(driftHtml({ count: 3, kinds: ['assistant_message', 'not JSON'] }),
      `<b>Format not recognised</b>Claude wrote 3 records this panel cannot read (assistant_message, not JSON). ${TAIL}`);
    assert.equal(driftHtml({ count: 2, kinds: [] }),
      `<b>Format not recognised</b>Claude wrote 2 records this panel cannot read. ${TAIL}`);
  });

  test('names from the log are escaped', async () => {
    const driftHtml = await load();
    const html = driftHtml({ count: 2, kinds: ['<img src=x onerror=alert(1)>', `a & "b" 'c'`] });
    assert.ok(html.includes('(&lt;img src=x onerror=alert(1)&gt;, a &amp; &quot;b&quot; &#39;c&#39;)'), html);
    assert.ok(!html.includes('<img'));
  });
});

// icon() from renderer/agents-view.js: the category table is read by own keys only.
group('agents panel: icons', () => {
  test('a category that exists on every object gets the tool icon', async () => {
    globalThis.window ??= { OfficeShared: require('../shared') };
    const { icon } = await import('../renderer/agents-view.js');
    for (const k of ['constructor', 'toString', '__proto__', 'nope', undefined]) assert.equal(icon(k), icon('tool'), String(k));
    assert.notEqual(icon('read'), icon('tool'));
  });
});
