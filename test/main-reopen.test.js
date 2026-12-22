// Reopening a conversation from the sidebar (session:openExisting and
// projects:list in main.js) after the desk moved on to a new one: /clear, or
// "Apply in new conversation". A desk holds one conversation,
// State.conversationOf(desk): the one before is free to reopen on another
// desk, and the desk with the new one stays as it is. Unless a claude still
// runs on the old one (the restart after "Apply in new conversation" has not
// come yet): then it is on that desk, so that two claude never write one
// transcript. Runs the real main.js with test/main-harness.js; waits for
// events, never on timers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startMain } = require('./main-harness');
const { unixOnly } = require('./helpers');

if (unixOnly()) return; // pty_helper.py, and the HOME trick of the harness

const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const deskIn = (office, id) => office.state().profiles.personal.desks.find((d) => d && d.id === id);
const slotOf = (office, id) => office.state().profiles.personal.desks.findIndex((d) => d && d.id === id);

async function newDesk(office, opts = {}) {
  const r = await office.invoke('session:new', { name: 'Ada', role: 'assistant', cwd: office.dirs.work, workflow: 'none', ...opts });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}

// As the sidebar: the reply of session:openExisting.
const reopen = (office, conv) => office.invoke('session:openExisting', { id: conv, cwd: office.dirs.work, title: 'again' });

// The sidebar's row for a conversation: on which desk, and running there.
async function row(office, conv) {
  const s = (await office.invoke('projects:list')).flatMap((p) => p.sessions).find((x) => x.id === conv);
  assert.ok(s, `${conv} is listed`);
  return { slot: s.slot, running: s.running };
}

// The stand-in `old` had logged its exit before `next` logged its start.
function startedAfterExit(office, old, next) {
  const log = office.log();
  const exit = log.findIndex((e) => e.pid === old.pid && e.e === 'exit');
  const start = log.findIndex((e) => e.pid === next.pid && e.e === 'start');
  assert.ok(start !== -1 && exit !== -1 && exit < start, `stand-in ${next.pid} started while ${old.pid} still ran`);
}

test('after /clear the conversation before it opens on another desk; the desk keeps the new one', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  office.writeTranscript('personal', office.dirs.work, id, [prompt('first talk')]);
  assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
  const first = await office.started(id);
  const next = crypto.randomUUID();
  office.writeTranscript('personal', office.dirs.work, next, [
    { type: 'derived-from', sessions: [{ id, via: 'clear' }] }, prompt('second talk'),
  ]);
  office.send('pty:input', id, 'exit 0\r');
  await office.until(() => deskIn(office, id).resumeId === next, 'the /clear followed');
  await office.gone(first.pid);
  const slot = slotOf(office, id);

  assert.deepEqual(await row(office, id), { slot: null, running: false }, 'the old one is on no desk');
  assert.deepEqual(await row(office, next), { slot, running: false });

  const r = await reopen(office, id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.notEqual(r.id, id, 'a new desk');
  assert.notEqual(r.slot, slot);
  assert.equal(r.evicted, null, 'no desk was replaced');
  assert.equal(deskIn(office, r.id).resumeId, id);
  assert.equal(deskIn(office, id).resumeId, next, 'the desk keeps the new conversation');
  assert.deepEqual(await office.invoke('session:start', r.id, 100, 30), { ok: true });
  assert.deepEqual((await office.started(id, 2)).args.slice(0, 2), ['--resume', id]);
  assert.deepEqual(await row(office, id), { slot: r.slot, running: true });

  // The new one is still found on its own desk.
  assert.deepEqual(await reopen(office, next), { ok: true, slot, id });
});

// A full office: a new desk replaces the oldest one. Not the desk the
// conversation came from, though, which holds the new one, and whose claude
// may be working on it. That desk began with it (its id), or was opened on it
// from the sidebar (known while its claude runs).
for (const how of ['made new', 'made new, its claude has left', 'opened from the sidebar']) {
  test(`in a full office the conversation before a /clear does not replace the desk it came from (${how})`, async (t) => {
    const office = await startMain(t);
    let id, conv;
    if (how.startsWith('made new')) {
      id = conv = await newDesk(office);
      office.writeTranscript('personal', office.dirs.work, conv, [prompt('first talk')]);
    } else {
      conv = crypto.randomUUID();
      office.writeTranscript('personal', office.dirs.work, conv, [prompt('first talk')]);
      const opened = await reopen(office, conv);
      assert.equal(opened.ok, true, JSON.stringify(opened));
      id = opened.id;
    }
    assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
    const first = await office.started(conv);
    const next = crypto.randomUUID();
    office.writeTranscript('personal', office.dirs.work, next, [
      { type: 'derived-from', sessions: [{ id: conv, via: 'clear' }] }, prompt('second talk'),
    ]);
    await office.until(() => deskIn(office, id).resumeId === next, 'the /clear followed');
    const left = how.endsWith('has left');
    if (left) {
      office.send('pty:input', id, 'exit 0\r');
      await office.gone(first.pid);
      await office.until(() => office.sentOn('pty:exit').length === 1, 'the page told');
    }
    // 14 newer desks fill the office; the /clear desk is the oldest.
    await office.until(() => Date.now() > deskIn(office, id).createdAt, 'a newer time');
    const others = [];
    for (let i = 0; i < 14; i++) others.push(await newDesk(office, { name: `D${i}` }));
    assert.equal(office.state().profiles.personal.desks.filter(Boolean).length, 15);

    const r = await reopen(office, conv);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.evicted?.id, others[0], 'the oldest of the other desks made room');
    assert.equal(deskIn(office, id).resumeId, next, 'the desk keeps the new conversation');
    if (!left) assert.equal(office.alive(first.pid), true, 'and its claude still runs');
    assert.deepEqual(await row(office, next), { slot: slotOf(office, id), running: !left });
    assert.deepEqual(await row(office, conv), { slot: r.slot, running: false });
  });
}

test('after "Apply in new conversation" the conversation before it opens on another desk', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  office.writeTranscript('personal', office.dirs.work, id, [prompt('first talk')]);
  const applied = await office.invoke('workflow:apply', id, { workflow: null, newConversation: true });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const fresh = deskIn(office, id).resumeId;
  const slot = slotOf(office, id);

  assert.deepEqual(await row(office, id), { slot: null, running: false });
  const r = await reopen(office, id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.notEqual(r.slot, slot);
  assert.equal(deskIn(office, r.id).resumeId, id);
  assert.equal(deskIn(office, id).resumeId, fresh, 'the desk keeps the new conversation');
});

// Here the old conversation is not the desk's own id but one it was opened
// on (resumeId), so neither before nor after the fix does desk.id match it.
test('"Apply in new conversation" while its claude runs: until the restart the old conversation is on that desk', async (t) => {
  const office = await startMain(t, { env: { STANDIN_EXIT_MS: '800' } }); // slow to leave, below pty_helper's 1 s
  const conv = crypto.randomUUID();
  office.writeTranscript('personal', office.dirs.work, conv, [prompt('old talk')]);
  const opened = await reopen(office, conv);
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const id = opened.id;
  assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
  const first = await office.started(conv, 1);
  assert.equal((await office.invoke('workflow:apply', id, { workflow: null, newConversation: true })).ok, true);
  const fresh = deskIn(office, id).resumeId;
  assert.notEqual(fresh, conv);

  // Its claude is still on the old conversation: that is where it is.
  assert.deepEqual(await row(office, conv), { slot: opened.slot, running: true });
  const helpers = office.helpers.length;
  assert.deepEqual(await reopen(office, conv), { ok: true, slot: opened.slot, id });
  assert.equal(office.helpers.length, helpers, 'no second claude');
  assert.equal(deskIn(office, id).resumeId, fresh, 'the desk is unchanged');

  // The page restarts it; while its claude leaves, the old one opens on
  // another desk, and its start waits for that claude.
  const restart = office.invoke('session:restart', id, 100, 30);
  const r = await reopen(office, conv);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.notEqual(r.id, id);
  assert.deepEqual(await Promise.all([restart, office.invoke('session:start', r.id, 100, 30)]), [{ ok: true }, { ok: true }]);
  startedAfterExit(office, first, await office.started(conv, 2));
  startedAfterExit(office, first, await office.started(fresh));
});

test('a /clear the watcher has not seen yet: the new conversation is found on the desk whose claude runs it', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  // Saved before the start, so the watcher knows the folder's files from then on.
  office.writeTranscript('personal', office.dirs.work, id, [prompt('first talk')]);
  assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
  await office.started(id);
  const next = crypto.randomUUID();
  office.writeTranscript('personal', office.dirs.work, next, [
    { type: 'derived-from', sessions: [{ id, via: 'clear' }] }, prompt('second talk'),
  ]);
  // At once, before the watcher's next look (every 2 s).
  const helpers = office.helpers.length;
  assert.deepEqual(await reopen(office, next), { ok: true, slot: slotOf(office, id), id });
  assert.equal(office.helpers.length, helpers, 'no second claude');
  assert.equal(deskIn(office, id).resumeId, next);
  // And the conversation before the /clear is free again.
  assert.deepEqual(await row(office, id), { slot: null, running: false });
});
