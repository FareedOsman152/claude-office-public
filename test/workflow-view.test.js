// renderer/workflow-view.js: the Workflow tab of one desk. These tests run it
// in Node with a minimal stand-in for the page (no DOM library): `window` with
// the two shared scripts, `document.activeElement`, and a root element that
// only keeps innerHTML and the event handlers. The office API is a stub whose
// answers the test holds back and releases, to switch desks in between.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');

// The module reads these globals when it loads.
// @ts-ignore: a stand-in, not a real window
globalThis.window = { OfficeWorkflows: require('../workflows.js'), OfficeShared: require('../shared.js') };
// @ts-ignore: a stand-in, not a real document
globalThis.document = { activeElement: null };
const load = () => import('../renderer/workflow-view.js');

// What office.workflow() answers per desk. A is running, B is not, and their
// folders differ, so the footer tells which desk the tab draws.
const INFOS = {
  A: { workflow: null, role: '', roleLabel: undefined, rules: 'rules of A', started: true, running: true, cwd: '/p/alpha', projectDefault: null, templates: [], profile: 'personal' },
  B: { workflow: null, role: '', roleLabel: undefined, rules: 'rules of B', started: true, running: false, cwd: '/p/beta', projectDefault: null, templates: [], profile: 'personal' },
};

// One macrotask turn: every promise chain that waits on nothing else has run.
const settle = () => new Promise((r) => setImmediate(r));

// The office API. hold(name) makes the next calls of `name` wait until
// release(); `arrived` resolves when one of them is waiting.
function makeOffice() {
  /** @type {[string, ...any[]][]} */
  const log = [];
  const held = new Map();
  async function gate(name) {
    const h = held.get(name);
    if (h) { h.reached(); await h.opened; }
  }
  function hold(name) {
    let release, reached;
    const opened = new Promise((r) => { release = r; });
    const arrived = new Promise((r) => { reached = r; });
    held.set(name, { opened, reached });
    return { arrived, release: () => { held.delete(name); release(); } };
  }
  const office = {
    async workflow(id) {
      log.push(['workflow', id]);
      await gate('workflow');
      return Object.hasOwn(INFOS, id) ? structuredClone(INFOS[id]) : null;
    },
    async applyWorkflow(id, opts) {
      log.push(['applyWorkflow', id, opts]);
      await gate('applyWorkflow');
      return { ok: true, workflow: opts.workflow };
    },
  };
  return { office, log, hold };
}

function makeRoot() {
  const handlers = {};
  const scroll = { innerHTML: '', scrollTop: 0 };
  const foot = { innerHTML: '' };
  const root = {
    innerHTML: '',
    querySelector: (sel) => (sel === '.wf-scroll' ? scroll : sel === '.wf-foot' ? foot : null),
    addEventListener: (type, fn) => { handlers[type] = fn; },
    contains: () => false,
  };
  // A click on a button with data-act="<act>" outside any role card.
  const click = (act) => {
    const target = { dataset: { act }, closest: (sel) => (sel === '[data-i]' ? null : target) };
    return handlers.click({ target });
  };
  return { root, foot, click };
}

async function setup() {
  const { createWorkflowView } = await load();
  const { office, log, hold } = makeOffice();
  const { root, foot, click } = makeRoot();
  /** @type {[string, { restart: boolean, newConversation: boolean }][]} */
  const applied = [];
  let onApplyGate = null;
  const view = createWorkflowView(/** @type {any} */ (root), {
    office: /** @type {any} */ (office), deskRules: [], toast: () => {}, getSnap: () => undefined,
    onApply: async (id, o) => { applied.push([id, o]); if (onApplyGate) await onApplyGate; },
    onPaste: () => {}, onClose: () => {},
  });
  // Makes onApply wait until the returned function is called.
  const holdOnApply = () => {
    let release;
    onApplyGate = new Promise((r) => { release = r; });
    return () => { onApplyGate = null; release(); };
  };
  const shows = (desk) => foot.innerHTML.includes(INFOS[desk].cwd.split('/').pop());
  return { view, office, log, hold, click, applied, holdOnApply, shows, foot };
}

group('Apply in the Workflow tab acts on the desk it started for', () => {
  test('no desk switch: saves, restarts the running desk and shows it again', async () => {
    const s = await setup();
    await s.view.show('A');
    s.click('apply');
    await settle();
    assert.deepEqual(s.log.map(([name, id]) => [name, id]),
      [['workflow', 'A'], ['applyWorkflow', 'A'], ['workflow', 'A'], ['workflow', 'A']]);
    assert.deepEqual(s.applied, [['A', { restart: true, newConversation: false }]]);
    assert.equal(s.view.deskId, 'A');
    assert.ok(s.shows('A'));
    s.click('apply'); // saving is over: a second apply runs
    await settle();
    assert.equal(s.log.filter(([name]) => name === 'applyWorkflow').length, 2);
  });

  test('"Apply in new conversation" restarts even a desk that is not running', async () => {
    const s = await setup();
    await s.view.show('B');
    s.click('apply-new');
    await settle();
    assert.deepEqual(s.applied, [['B', { restart: true, newConversation: true }]]);
    assert.equal(s.log.find(([name]) => name === 'applyWorkflow')?.[2].newConversation, true);
  });

  test('desk switched while saving: the first desk restarts, the tab keeps the other', async () => {
    const s = await setup();
    await s.view.show('A');
    const save = s.hold('applyWorkflow');
    s.click('apply');
    await save.arrived;
    await s.view.show('B');
    save.release();
    await settle();
    // A is running, so A restarts. B (not running) is not touched.
    assert.deepEqual(s.applied, [['A', { restart: true, newConversation: false }]]);
    assert.equal(s.view.deskId, 'B');
    assert.ok(s.shows('B') && !s.shows('A'), 'the tab still draws desk B');
  });

  test('desk switched while reading the saved state: still the first desk', async () => {
    const s = await setup();
    await s.view.show('A');
    const read = s.hold('workflow');
    s.click('apply');
    await read.arrived; // apply() reads A's state after saving it
    const switching = s.view.show('B'); // waits at the same gate
    read.release();
    await switching;
    await settle();
    assert.deepEqual(s.applied, [['A', { restart: true, newConversation: false }]]);
    assert.equal(s.view.deskId, 'B');
    assert.ok(s.shows('B') && !s.shows('A'));
  });

  test('desk switched during the restart: the tab is not drawn back to the first desk', async () => {
    const s = await setup();
    await s.view.show('A');
    const restart = s.holdOnApply();
    s.click('apply');
    await settle();
    assert.deepEqual(s.applied, [['A', { restart: true, newConversation: false }]]);
    await s.view.show('B');
    restart();
    await settle();
    assert.equal(s.view.deskId, 'B');
    assert.ok(s.shows('B') && !s.shows('A'));
  });
});

group('opening desks in quick succession', () => {
  test('A asked first, answered last: the tab shows B', async () => {
    const s = await setup();
    // Hold only A's answer: B's comes first.
    const orig = s.office.workflow;
    let releaseA;
    const aHeld = new Promise((r) => { releaseA = r; });
    s.office.workflow = async (id) => { if (id === 'A') await aHeld; return orig(id); };
    const first = s.view.show('A');
    await s.view.show('B');
    assert.ok(s.shows('B'));
    releaseA();
    await first;
    assert.equal(s.view.deskId, 'B');
    assert.ok(s.shows('B') && !s.shows('A'), 'the late answer for A is dropped');
  });
});
