// One claude per conversation (main.js startSession() and stopSession()).
// A stopped claude can take up to ~2 s to leave (SIGHUP, SIGTERM, SIGKILL in
// pty_helper.py). A start of the same desk or of the same conversation in
// that time must wait for it: two claude processes on one transcript mix it.
// Runs the real main.js with test/main-harness.js; the old claude is made
// slow to leave (STANDIN_EXIT_MS), and the checks compare the order of the
// stand-in's events (its exit, the next start), never the clock.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startMain } = require('./main-harness');
const { unixOnly } = require('./helpers');

if (unixOnly()) return; // pty_helper.py, and the HOME trick of the harness

// Long enough that a start which does not wait comes first; below pty_helper's
// 1 s, so the stand-in leaves by itself and logs its exit.
const SLOW = { env: { STANDIN_EXIT_MS: '800' } };
const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });

async function newDesk(office, opts = {}) {
  const r = await office.invoke('session:new', { name: 'Ada', role: 'assistant', cwd: office.dirs.work, workflow: 'none', ...opts });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}

// A desk with a saved conversation (its own id) and a running stand-in on it.
async function runningDesk(office) {
  const id = await newDesk(office);
  office.writeTranscript('personal', office.dirs.work, id, [prompt('hello')]);
  assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
  return { id, start: await office.started(id) };
}

// Puts a saved conversation on a new desk, as the sidebar does: the desk id.
async function reopen(office, conv) {
  const r = await office.invoke('session:openExisting', { id: conv, cwd: office.dirs.work, title: 'again' });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}

// The stand-in `old` had logged its exit before `next` logged its start.
function startedAfterExit(office, old, next) {
  const log = office.log();
  const exit = log.findIndex((e) => e.pid === old.pid && e.e === 'exit');
  const start = log.findIndex((e) => e.pid === next.pid && e.e === 'start');
  assert.ok(start !== -1, `stand-in ${next.pid} started`);
  assert.ok(exit !== -1 && exit < start, `stand-in ${next.pid} started while ${old.pid} still ran\n` +
    log.map((e) => `${e.pid} ${e.e} ${e.args ? e.args.slice(0, 2).join(' ') : ''}`).join('\n'));
}

test('two quick restarts: the second waits too; one claude at a time, one left running', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  const replies = await Promise.all([
    office.invoke('session:restart', id, 100, 30),
    office.invoke('session:restart', id, 100, 30),
  ]);
  assert.deepEqual(replies, [{ ok: true }, { ok: true, already: true }]);
  const second = await office.started(id, 2);
  startedAfterExit(office, first, second);
  assert.equal(office.startsOn(id).length, 2, 'no third claude');
  assert.deepEqual(office.standInsAlive(), [second.pid]);
});

test('freeing a desk, then reopening its conversation at once: the new start waits for the old claude', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  assert.equal((await office.invoke('session:dismiss', id)).ok, true);
  const desk = await reopen(office, id);
  const helpers = office.helpers.length;
  const reply = office.invoke('session:start', desk, 100, 30);
  assert.equal(office.helpers.length, helpers, 'nothing started while the old claude runs');
  assert.deepEqual(await reply, { ok: true });
  const second = await office.started(id, 2);
  assert.deepEqual(second.args.slice(0, 2), ['--resume', id]);
  startedAfterExit(office, first, second);
});

test('a desk replaced by a new session (evicted): reopening its conversation waits for its claude', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  const slot = (await office.invoke('office:init')).desks.findIndex((d) => d && d.id === id);
  const placed = await office.invoke('session:new', { name: 'New', role: 'assistant', cwd: office.dirs.work, workflow: 'none', slot });
  assert.equal(placed.slot, slot, 'it took the desk of the running session');
  const desk = await reopen(office, id);
  assert.deepEqual(await office.invoke('session:start', desk, 100, 30), { ok: true });
  startedAfterExit(office, first, await office.started(id, 2));
});

test('a start of another desk and conversation does not wait', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  assert.equal((await office.invoke('session:dismiss', id)).ok, true);
  const other = await newDesk(office);
  const helpers = office.helpers.length;
  const reply = office.invoke('session:start', other, 100, 30);
  assert.equal(office.helpers.length, helpers + 1, 'its helper started at once');
  assert.deepEqual(await reply, { ok: true });
  await office.started(other);
  await office.gone(first.pid);
});

test('after /clear: both the old and the new conversation wait for the claude that ran them', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  const next = crypto.randomUUID();
  office.writeTranscript('personal', office.dirs.work, next, [
    { type: 'derived-from', sessions: [{ id, via: 'clear' }] }, prompt('after clear'),
  ]);
  // Freed at once, before the watcher's next look (every 2 s) found the new file.
  assert.equal((await office.invoke('session:dismiss', id)).ok, true);
  const onNew = await reopen(office, next);
  const onOld = await reopen(office, id);
  const helpers = office.helpers.length;
  const replies = Promise.all([office.invoke('session:start', onNew, 100, 30), office.invoke('session:start', onOld, 100, 30)]);
  assert.equal(office.helpers.length, helpers, 'neither started while the old claude runs');
  assert.deepEqual(await replies, [{ ok: true }, { ok: true }]);
  startedAfterExit(office, first, await office.started(next));
  startedAfterExit(office, first, await office.started(id, 2));
});

test('a restart, then "Apply in new conversation" while it waits: still one claude on the desk', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  const restart = office.invoke('session:restart', id, 100, 30);
  assert.equal((await office.invoke('workflow:apply', id, { workflow: null, newConversation: true })).ok, true);
  const fresh = office.state().profiles.personal.desks.find((d) => d && d.id === id).resumeId;
  const helpers = office.helpers.length;
  const again = office.invoke('session:start', id, 100, 30);
  assert.equal(office.helpers.length, helpers, 'nothing started while the old claude runs');
  assert.deepEqual(await Promise.all([restart, again]), [{ ok: true }, { ok: true, already: true }]);
  startedAfterExit(office, first, await office.started(fresh));
  assert.equal(office.log().filter((e) => e.e === 'start').length, 2);
});

test('"Apply in new conversation" after /clear: the conversation the claude was on still waits for it', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  const cleared = crypto.randomUUID();
  office.writeTranscript('personal', office.dirs.work, cleared, [
    { type: 'derived-from', sessions: [{ id, via: 'clear' }] }, prompt('after clear'),
  ]);
  await office.until(() => office.state().profiles.personal.desks.find((d) => d && d.id === id)?.resumeId === cleared,
    'the /clear followed', { timeoutMs: 15000 });
  // The Workflow tab: a new conversation for the desk, then restart (renderer/workflow-view.js).
  const applied = await office.invoke('workflow:apply', id, { workflow: null, newConversation: true });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const fresh = office.state().profiles.personal.desks.find((d) => d && d.id === id).resumeId;
  assert.ok(fresh && fresh !== cleared && fresh !== id);
  const restart = office.invoke('session:restart', id, 100, 30);
  // Meanwhile the conversation before "apply" is opened from the sidebar.
  const desk = await reopen(office, cleared);
  const helpers = office.helpers.length;
  const reply = office.invoke('session:start', desk, 100, 30);
  assert.equal(office.helpers.length, helpers, 'nothing started while the old claude runs');
  assert.deepEqual(await Promise.all([restart, reply]), [{ ok: true }, { ok: true }]);
  startedAfterExit(office, first, await office.started(cleared));
  startedAfterExit(office, first, await office.started(fresh));
});

test('the desk freed while its start waits: answered as empty, nothing starts', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  assert.equal((await office.invoke('session:dismiss', id)).ok, true);
  const desk = await reopen(office, id);
  const helpers = office.helpers.length;
  const reply = office.invoke('session:start', desk, 100, 30);
  assert.equal((await office.invoke('session:dismiss', desk)).ok, true);
  assert.deepEqual(await reply, { ok: false, error: 'This desk is empty.' });
  await office.gone(first.pid);
  assert.equal(office.helpers.length, helpers, 'no helper started');
  assert.equal(office.startsOn(id).length, 1);
});

test('a profile switch while a start waits: it starts afterwards, in its own profile', async (t) => {
  const office = await startMain(t, SLOW);
  const { id, start: first } = await runningDesk(office);
  assert.equal((await office.invoke('session:dismiss', id)).ok, true);
  const desk = await reopen(office, id);
  const reply = office.invoke('session:start', desk, 100, 30);
  assert.equal((await office.invoke('profile:switch', 'work')).ok, true);
  assert.deepEqual(await reply, { ok: true });
  const second = await office.started(id, 2);
  startedAfterExit(office, first, second);
  assert.equal(second.env.CLAUDE_CONFIG_DIR, undefined, 'the Personal account');
  const personal = office.sentOn('desks:changed').at(-1)[1].find((p) => p.key === 'personal');
  assert.deepEqual(personal.desks, [{ id: desk, running: true }]);
});

test('quitting while a start waits: no claude starts after the quit began', async (t) => {
  const office = await startMain(t, SLOW);
  const { id } = await runningDesk(office);
  assert.equal((await office.invoke('session:dismiss', id)).ok, true);
  const desk = await reopen(office, id);
  const waiting = office.invoke('session:start', desk, 100, 30);
  await office.quit();
  const reply = await waiting;
  assert.equal(reply.ok, false);
  // Nor one that had nothing to wait for.
  const late = await office.invoke('session:start', await newDesk(office), 100, 30);
  assert.equal(late.ok, false);
  assert.equal(office.helpers.length, 1, 'only the first helper ever ran');
  assert.equal(office.startsOn(id).length, 1);
  assert.deepEqual(office.standInsAlive(), []);
});
