// main.js end to end: the real main process with a stand-in for Electron
// and test/stand-in-claude.js for `claude` (test/main-harness.js). Each test
// gets its own temp HOME and state folder; real `claude` never runs.
// What works today: starting a session (reply, arguments, environment per
// profile), keys to the terminal and back, restart, freeing a desk,
// following /clear, reopening a conversation from the sidebar, a profile
// switch that leaves sessions running, the saved state, a start that fails,
// and quitting. Tests wait for events (until()), never on timers.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { startMain } = require('./main-harness');
const Graphics = require('../graphics');
const { unixOnly, NEEDS_LINUX_ARG_LIMIT } = require('./helpers');

if (unixOnly()) return; // pty_helper.py, and the HOME trick of the harness

const PROGRAMMER = /^In this session your role is PROGRAMMER\./;
const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });

// A new desk in the active profile: its id.
async function newDesk(office, opts = {}) {
  const r = await office.invoke('session:new', { name: 'Ada', role: 'assistant', cwd: office.dirs.work, workflow: 'none', ...opts });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}

// Starts a desk's session and waits for its stand-in: the start event.
async function startDesk(office, id, conv = id, n = 1) {
  const r = await office.invoke('session:start', id, 100, 30);
  assert.deepEqual(r, { ok: true });
  return office.started(conv, n);
}

const deskIn = (state, profile, id) => state.profiles[profile].desks.find((d) => d && d.id === id);
const lastDesks = (office) => office.sentOn('desks:changed').at(-1);

group('starting a session', () => {
  test('the reply comes once the helper runs; claude gets a new conversation, its name, the rules, size and folder', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office, { role: 'programmer' });
    const r = await office.invoke('session:start', id, 120, 40);
    assert.deepEqual(r, { ok: true });
    assert.equal(office.helpers.length, 1, 'one terminal helper');
    const start = await office.started(id);
    assert.deepEqual(start.args.slice(0, 5), ['--session-id', id, '--name', 'Ada', '--append-system-prompt']);
    assert.match(start.args[5], PROGRAMMER);
    assert.equal(start.args.length, 6);
    assert.equal(start.cwd, fs.realpathSync(office.dirs.work));
    assert.deepEqual(start.size, [40, 120]);
    // Tests type as soon as this event is logged: in a cooked terminal \r
    // would become \n and the stand-in would never see the line.
    assert.equal(start.raw, true, 'the terminal is raw before the start is logged');

    // The page heard of it: the desk runs, in both lists.
    const [desks, profiles] = lastDesks(office);
    assert.equal(desks.find((d) => d && d.id === id).running, true);
    assert.deepEqual(profiles.find((p) => p.key === 'personal').desks, [{ id, running: true }]);

    // A second start finds it running: no second claude.
    assert.deepEqual(await office.invoke('session:start', id, 120, 40), { ok: true, already: true });
    assert.equal(office.helpers.length, 1);
  });

  test('a conversation claude already saved is resumed; a desk with no rules gets none', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    office.writeTranscript('personal', office.dirs.work, id, [prompt('hello')]);
    const start = await startDesk(office, id);
    assert.deepEqual(start.args, ['--resume', id]);
  });

  test('an empty or unknown desk is answered, and nothing starts', async (t) => {
    const office = await startMain(t);
    for (const id of [crypto.randomUUID(), '', null, 5]) {
      assert.deepEqual(await office.invoke('session:start', id, 80, 24), { ok: false, error: 'This desk is empty.' });
    }
    assert.equal(office.helpers.length, 0);
  });

  test('environment: inherited CLAUDE_* and Electron variables are gone; only Work sets CLAUDE_CONFIG_DIR', async (t) => {
    const office = await startMain(t, { env: {
      CLAUDE_CONFIG_DIR: '/somewhere/else', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ELECTRON_RUN_AS_NODE: '1',
    } });
    const personal = await newDesk(office);
    const p = await startDesk(office, personal);
    assert.deepEqual(Object.keys(p.env).filter((k) => k.startsWith('CLAUDE') || k.startsWith('ELECTRON_')), []);
    assert.equal(p.env.TERM, 'xterm-256color');
    assert.equal(p.env.COLORTERM, 'truecolor');
    assert.equal(p.env.HOME, office.dirs.home);

    assert.equal((await office.invoke('profile:switch', 'work')).ok, true);
    const work = await newDesk(office);
    const w = await startDesk(office, work);
    assert.deepEqual(Object.keys(w.env).filter((k) => k.startsWith('CLAUDE') || k.startsWith('ELECTRON_')), ['CLAUDE_CONFIG_DIR']);
    assert.equal(w.env.CLAUDE_CONFIG_DIR, path.join(office.dirs.home, '.claude-work'));
  });

  test('a start that fails (E2BIG: too long for the system) is answered with the reason and does not count as running', { skip: NEEDS_LINUX_ARG_LIMIT }, async (t) => {
    // One variable over 128 KiB: the system refuses to start any program with it.
    const office = await startMain(t, { env: { STANDIN_HUGE: 'x'.repeat(200 * 1024) } });
    const id = await newDesk(office);
    const r = await office.invoke('session:start', id, 80, 24);
    assert.equal(r.ok, false);
    assert.match(r.error, /^Could not start the session: its role text is too long\. Nothing was lost\./);
    assert.equal(office.helpers.length, 0, 'no helper process');
    assert.equal((await office.invoke('office:init')).desks.find((d) => d && d.id === id).running, false);
    assert.deepEqual(office.sentOn('pty:exit'), [], 'no exit for a session that never ran');

    // Without the cause the next start works, as a first start.
    delete process.env.STANDIN_HUGE;
    const start = await startDesk(office, id);
    assert.equal(start.args[0], '--session-id');
  });
});

group('the terminal', () => {
  test('keys go to claude byte for byte, its output comes back to the page under the desk id', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    await startDesk(office, id);
    await office.until(() => office.output(id).includes('READY\r\n'), 'the stand-in\'s first output');

    office.send('pty:input', id, 'héllo ✓ \x1b[A\r');
    await office.until(() => office.output(id).includes('LINE "héllo ✓ \\u001b[A"\r\n'), 'the line back');
    assert.deepEqual(office.log().filter((e) => e.e === 'line').map((e) => e.text), ['héllo ✓ \x1b[A']);

    // Not text, or a desk that does not run: ignored. The next line shows
    // that nothing of them arrived in between.
    office.send('pty:input', id, 42);
    office.send('pty:input', crypto.randomUUID(), 'lost\r');
    office.send('pty:input', id, 'after\r');
    await office.until(() => office.output(id).includes('LINE "after"'), 'the next line');
    assert.deepEqual(office.log().filter((e) => e.e === 'line').map((e) => e.text), ['héllo ✓ \x1b[A', 'after']);
  });

  test('a resize reaches claude; a bad size is ignored', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    await startDesk(office, id);
    await office.until(() => office.output(id).includes('READY'), 'the stand-in\'s first output');
    // fd 3 keeps the order: had a bad size got through, it would come first.
    office.send('pty:resize', id, 0, 33);
    office.send('pty:resize', id, 90, 'x');
    office.send('pty:resize', id, 90, 33);
    await office.until(() => office.output(id).includes('SIZE 33 90'), 'the new size');
    assert.deepEqual(office.log().filter((e) => e.e === 'size').map((e) => e.size), [[33, 90]]);
  });

  test('claude leaving by itself: pty:exit with its code, not stopped by the app; the desk stays', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    await startDesk(office, id);
    office.send('pty:input', id, 'exit 3\r');
    await office.until(() => office.sentOn('pty:exit').length, 'pty:exit');
    assert.deepEqual(office.sentOn('pty:exit'), [[id, 3, false]]);
    assert.equal(lastDesks(office)[0].find((d) => d && d.id === id).running, false);
    assert.ok(deskIn(office.state(), 'personal', id));
  });
});

group('restart and freeing a desk', () => {
  test('restart: the old claude has exited before the new one starts, on the same conversation', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    const first = await startDesk(office, id);
    office.writeTranscript('personal', office.dirs.work, id, [prompt('hello')]);

    assert.deepEqual(await office.invoke('session:restart', id, 100, 30), { ok: true });
    const second = await office.started(id, 2);
    assert.deepEqual(second.args, ['--resume', id]);
    const log = office.log();
    const exit = log.findIndex((e) => e.e === 'exit' && e.pid === first.pid);
    assert.ok(exit !== -1, 'the first one exited (it got SIGHUP)');
    assert.ok(exit < log.findIndex((e) => e.pid === second.pid), 'exit, then start');
    assert.deepEqual(office.sentOn('pty:exit'), [[id, 0, true]], 'the page hears it was stopped on purpose');
    assert.deepEqual(office.standInsAlive(), [second.pid]);
  });

  test('freeing a desk stops its claude and empties the desk in state.json', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    const start = await startDesk(office, id);
    const r = await office.invoke('session:dismiss', id);
    assert.equal(r.ok, true);
    assert.equal(r.old.id, id);
    await office.gone(start.pid);
    await office.until(() => office.sentOn('pty:exit').length, 'pty:exit');
    assert.deepEqual(office.sentOn('pty:exit'), [[id, 0, true]]);
    assert.ok(office.log().some((e) => e.pid === start.pid && e.e === 'signal' && e.sig === 'SIGHUP'));
    assert.equal(deskIn(office.state(), 'personal', id), undefined);
    assert.deepEqual(lastDesks(office)[0].filter(Boolean), []);
    assert.deepEqual(await office.invoke('session:dismiss', id), { ok: false, error: 'This desk is already free.' });
  });
});

group('conversations', () => {
  test('/clear is followed: the desk resumes the new conversation next time', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    office.writeTranscript('personal', office.dirs.work, id, [prompt('first talk')]);
    await startDesk(office, id);
    // After /clear claude goes on in a new file that says where it came from.
    const next = crypto.randomUUID();
    office.writeTranscript('personal', office.dirs.work, next, [
      { type: 'derived-from', sessions: [{ id, via: 'clear' }] }, prompt('second talk'),
    ]);
    office.send('pty:input', id, 'exit 0\r'); // the session ends: its watcher looks for a /clear file
    await office.until(() => deskIn(office.state(), 'personal', id).resumeId === next, 'resumeId saved');
    const start = await startDesk(office, id, next);
    assert.deepEqual(start.args, ['--resume', next]);
  });

  test('the conversation after /clear keeps the desk\'s role and workflow when it is reopened', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office, { role: 'reviewer', name: 'Rev' });
    const workflow = { name: 'Careful', model: 'opus', effort: 'high', planFirst: true, roles: [] };
    assert.equal((await office.invoke('workflow:apply', id, { workflow, rules: undefined })).ok, true);
    const desk = deskIn(office.state(), 'personal', id);
    assert.equal(desk.workflow.name, 'Careful', 'a workflow to keep');
    office.writeTranscript('personal', office.dirs.work, id, [prompt('first talk')]);
    const first = await startDesk(office, id);
    const next = crypto.randomUUID();
    office.writeTranscript('personal', office.dirs.work, next, [
      { type: 'derived-from', sessions: [{ id, via: 'clear' }] }, prompt('second talk'),
    ]);
    office.send('pty:input', id, 'exit 0\r');
    await office.until(() => deskIn(office.state(), 'personal', id).resumeId === next, 'resumeId saved');
    // Remembered in the same save as the new resumeId.
    const memo = office.state().profiles.personal.memo[next];
    assert.ok(memo, 'the new conversation is remembered');
    assert.deepEqual([memo.role, memo.roleLabel, memo.workflow], [desk.role, desk.roleLabel, desk.workflow]);
    await office.gone(first.pid);

    assert.equal((await office.invoke('session:dismiss', id)).ok, true);
    const r = await office.invoke('session:openExisting', { id: next, cwd: office.dirs.work, title: 'second talk' });
    assert.equal(r.ok, true, JSON.stringify(r));
    const again = deskIn(office.state(), 'personal', r.id);
    assert.deepEqual([again.resumeId, again.role, again.roleLabel, again.workflow], [next, 'reviewer', 'Code Reviewer', desk.workflow]);
  });

  test('reopening a conversation from the sidebar puts it on a new desk with its old role', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office, { role: 'reviewer', name: 'Rev' });
    office.writeTranscript('personal', office.dirs.work, id, [prompt('review this')]);
    const first = await startDesk(office, id);
    await office.invoke('session:dismiss', id);
    await office.gone(first.pid);

    const project = (await office.invoke('projects:list')).find((p) => p.sessions.some((s) => s.id === id));
    assert.ok(project, 'the conversation is listed');
    assert.deepEqual(project.sessions.find((s) => s.id === id).slot, null, 'on no desk');

    const r = await office.invoke('session:openExisting', { id, cwd: office.dirs.work, title: 'review this' });
    assert.equal(r.ok, true);
    assert.notEqual(r.id, id, 'a new desk id');
    const desk = deskIn(office.state(), 'personal', r.id);
    assert.deepEqual([desk.resumeId, desk.role, desk.roleLabel, desk.name], [id, 'reviewer', 'Code Reviewer', 'review this']);

    const again = await startDesk(office, r.id, id, 2);
    assert.equal(again.args[0], '--resume');
    assert.equal(again.args[1], id);
    assert.match(again.args[3], /CODE REVIEWER/);
    const row = (await office.invoke('projects:list')).flatMap((p) => p.sessions).find((s) => s.id === id);
    assert.deepEqual([row.slot, row.running], [r.slot, true]);

    // Asked again: the desk it is on now.
    assert.deepEqual(await office.invoke('session:openExisting', { id, cwd: office.dirs.work, title: 'x' }), { ok: true, slot: r.slot, id: r.id });
  });

  test('a conversation that is not in this profile, or a bad id, is refused', async (t) => {
    const office = await startMain(t);
    const id = crypto.randomUUID();
    office.writeTranscript('work', office.dirs.work, id, [prompt('work talk')]);
    assert.deepEqual(await office.invoke('session:openExisting', { id, cwd: office.dirs.work, title: 'x' }),
      { ok: false, error: 'This session is not in the Personal profile.' });
    assert.deepEqual(await office.invoke('session:openExisting', { id: '../x', cwd: office.dirs.work }), { ok: false, error: 'Unknown session.' });
  });
});

group('marks', () => {
  test('pinned: saved with the desk, sent to the page, kept over a restart of the app; unpinned: gone', async (t) => {
    const office = await startMain(t);
    const a = await newDesk(office);
    const b = await newDesk(office, { name: 'Bea' });
    const before = Date.now();
    assert.deepEqual(await office.invoke('desk:mark', b, { pinned: true }), { ok: true });
    const { pinnedAt } = deskIn(office.state(), 'personal', b);
    assert.ok(pinnedAt >= before && pinnedAt <= Date.now(), String(pinnedAt));
    assert.equal(deskIn(office.state(), 'personal', a).pinnedAt, undefined);
    assert.equal(office.state().profiles.personal.places, null, 'the pin does not touch the saved places');
    assert.deepEqual(lastDesks(office)[0].slice(0, 2).map((d) => d.pinnedAt), [undefined, pinnedAt]);
    await office.quit();

    const again = await startMain(t, { dirs: office.dirs });
    assert.equal((await again.invoke('office:init')).desks[1].pinnedAt, pinnedAt);
    assert.deepEqual(await again.invoke('desk:mark', b, { pinned: false }), { ok: true });
    assert.equal('pinnedAt' in deskIn(again.state(), 'personal', b), false);
    assert.equal('pinnedAt' in lastDesks(again)[0][1], false);
  });

  test('found by desk id in the office that is not on screen; a wrong desk or request is refused', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    assert.equal((await office.invoke('profile:switch', 'work')).ok, true);
    assert.deepEqual(await office.invoke('desk:mark', id, { pinned: true }), { ok: true });
    const saved = office.state();
    assert.equal(typeof deskIn(saved, 'personal', id).pinnedAt, 'number');
    for (const bad of [undefined, null, 'x', [], {}, { pinned: 1 }]) {
      assert.deepEqual(await office.invoke('desk:mark', id, bad), { ok: false, error: 'Unknown request.' }, JSON.stringify(bad));
    }
    for (const none of [crypto.randomUUID(), 0, null, undefined]) {
      assert.deepEqual(await office.invoke('desk:mark', none, { pinned: true }), { ok: false, error: 'This desk is empty.' });
    }
    assert.deepEqual(office.state(), saved);
  });

  // The sidebar's row for a conversation.
  const row = async (office, conv) => (await office.invoke('projects:list')).flatMap((p) => p.sessions).find((s) => s.id === conv);

  test('the star belongs to the session: it survives freeing the desk, shows in the sidebar, and comes back with it', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    const other = await newDesk(office, { name: 'Bea' });
    for (const c of [id, other]) office.writeTranscript('personal', office.dirs.work, c, [prompt('talk')]);
    assert.deepEqual(await office.invoke('desk:mark', id, { starred: true }), { ok: true });
    assert.equal(deskIn(office.state(), 'personal', id).starred, true);
    assert.equal(lastDesks(office)[0][0].starred, true);
    assert.deepEqual([(await row(office, id)).starred, (await row(office, other)).starred], [true, false]);

    assert.equal((await office.invoke('session:dismiss', id)).ok, true);
    const freed = await row(office, id);
    assert.deepEqual([freed.slot, freed.starred], [null, true]);
    const r = await office.invoke('session:openExisting', { id, cwd: office.dirs.work, title: 'talk' });
    assert.equal(deskIn(office.state(), 'personal', r.id).starred, true);

    // Taken off: gone for good.
    assert.deepEqual(await office.invoke('desk:mark', r.id, { starred: false }), { ok: true });
    assert.equal('starred' in deskIn(office.state(), 'personal', r.id), false);
    assert.equal((await row(office, id)).starred, false);
    await office.invoke('session:dismiss', r.id);
    assert.equal((await row(office, id)).starred, false);
    const again = await office.invoke('session:openExisting', { id, cwd: office.dirs.work, title: 'talk' });
    assert.equal('starred' in deskIn(office.state(), 'personal', again.id), false);
  });

  test('the star goes with the desk to the conversation after /clear; the one before loses it', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    office.writeTranscript('personal', office.dirs.work, id, [prompt('first talk')]);
    await office.invoke('desk:mark', id, { starred: true });
    await startDesk(office, id);
    const next = crypto.randomUUID();
    office.writeTranscript('personal', office.dirs.work, next, [
      { type: 'derived-from', sessions: [{ id, via: 'clear' }] }, prompt('second talk'),
    ]);
    office.send('pty:input', id, 'exit 0\r');
    await office.until(() => deskIn(office.state(), 'personal', id).resumeId === next, 'resumeId saved');
    assert.equal(deskIn(office.state(), 'personal', id).starred, true);
    await office.invoke('session:dismiss', id);
    assert.deepEqual([(await row(office, next)).starred, (await row(office, id)).starred], [true, false]);
    const { memo } = office.state().profiles.personal;
    assert.deepEqual([memo[next].starred, memo[id].starred], [true, undefined]);
  });

  test('"Apply in new conversation": the star goes along; taken off before the restart, it is on neither', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    office.writeTranscript('personal', office.dirs.work, id, [prompt('talk')]);
    await office.invoke('desk:mark', id, { starred: true });
    await startDesk(office, id);
    assert.equal((await office.invoke('workflow:apply', id, { workflow: null, newConversation: true })).ok, true);
    const memo = () => office.state().profiles.personal.memo;
    const next = deskIn(office.state(), 'personal', id).resumeId;
    assert.deepEqual([memo()[next].starred, memo()[id].starred], [true, undefined]);
    // Its claude still runs on the old one: the sidebar shows the desk there, with its star.
    let old = await row(office, id);
    assert.deepEqual([old.slot, old.starred], [0, true]);

    await office.invoke('desk:mark', id, { starred: false });
    assert.equal((await row(office, id)).starred, false);
    assert.deepEqual(await office.invoke('session:restart', id, 100, 30), { ok: true });
    await office.started(next);
    office.writeTranscript('personal', office.dirs.work, next, [prompt('new talk')]);
    old = await row(office, id);
    assert.deepEqual([old.slot, old.starred, (await row(office, next)).starred], [null, false, false]);
    assert.deepEqual([memo()[next].starred, memo()[id].starred], [undefined, undefined]);
  });

  test('of more than 300 remembered conversations the oldest without a star go first', async (t) => {
    const first = await startMain(t);
    await newDesk(first);
    await first.quit();
    const state = first.state();
    state.profiles.personal.memo = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`c${i}`, { role: 'mentor', t: i + 1 }]));
    state.profiles.personal.memo.c0.starred = true;
    fs.writeFileSync(first.statePath, JSON.stringify(state));

    const office = await startMain(t, { dirs: first.dirs });
    await office.invoke('desk:mark', state.profiles.personal.desks[0].id, { starred: true });
    const { memo } = office.state().profiles.personal;
    assert.equal(Object.keys(memo).length, 300);
    assert.deepEqual(['c0', 'c1', 'c2'].map((c) => c in memo), [true, false, true]);
  });

  test('a conversation just remembered stays, also when the 300 others all have a star', async (t) => {
    const first = await startMain(t);
    const id = await newDesk(first);
    await first.quit();
    const state = first.state();
    state.profiles.personal.memo = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`c${i}`, { role: 'mentor', t: i + 1, starred: true }]));
    fs.writeFileSync(first.statePath, JSON.stringify(state));

    const office = await startMain(t, { dirs: first.dirs });
    assert.equal((await office.invoke('workflow:apply', id, { workflow: null })).ok, true);
    const { memo } = office.state().profiles.personal;
    assert.equal(Object.keys(memo).length, 300);
    assert.deepEqual([id, 'c0', 'c1'].map((c) => c in memo), [true, false, true]);
  });

  test('a full office: a new and a reopened session replace the oldest desk that is not pinned or important', async (t) => {
    const office = await startMain(t);
    const ids = [];
    for (let i = 0; i < 15; i++) ids.push(await newDesk(office, { name: `D${i}` }));
    await office.invoke('desk:mark', ids[0], { pinned: true });
    await office.invoke('desk:mark', ids[3], { starred: true });
    assert.equal((await office.invoke('desk:preview', null)).replaces.id, ids[1]);
    const r = await office.invoke('session:new', { name: 'New', cwd: office.dirs.work, slot: null });
    assert.equal(r.evicted.id, ids[1]);
    const conv = crypto.randomUUID();
    office.writeTranscript('personal', office.dirs.work, conv, [prompt('old talk')]);
    const o = await office.invoke('session:openExisting', { id: conv, cwd: office.dirs.work, title: 'old talk' });
    assert.equal(o.evicted.id, ids[2]);
    const third = await office.invoke('session:new', { name: 'Newer', cwd: office.dirs.work, slot: null });
    assert.equal(third.evicted.id, ids[4], 'not the important one');
    assert.ok(deskIn(office.state(), 'personal', ids[0]));
  });
});

group('profiles', () => {
  test('a switch leaves the other profile\'s sessions running, reachable by desk id', async (t) => {
    const office = await startMain(t);
    const personal = await newDesk(office, { name: 'Pia' });
    const p = await startDesk(office, personal);

    const r = await office.invoke('profile:switch', 'work');
    assert.equal(r.ok, true);
    assert.deepEqual(r.desks.filter(Boolean), [], 'the Work office is empty');
    assert.deepEqual(r.profiles.find((x) => x.key === 'personal').desks, [{ id: personal, running: true }]);
    const work = await newDesk(office, { name: 'Wes' });
    const w = await startDesk(office, work);
    const state = office.state();
    assert.equal(state.profiles.personal.desks[0].id, personal);
    assert.equal(state.profiles.work.desks[0].id, work, 'the same desk number as Pia');

    // Keys by id reach the right claude, whichever profile is shown.
    office.send('pty:input', personal, 'to pia\r');
    office.send('pty:input', work, 'to wes\r');
    await office.until(() => office.output(personal).includes('LINE "to pia"') && office.output(work).includes('LINE "to wes"'), 'both lines');
    assert.deepEqual(office.log().filter((e) => e.e === 'line').map((e) => [e.pid, e.text]).sort(), [[p.pid, 'to pia'], [w.pid, 'to wes']].sort());

    const back = await office.invoke('profile:switch', 'personal');
    assert.deepEqual(back.desks.filter(Boolean).map((d) => [d.id, d.running]), [[personal, true]]);
    assert.deepEqual(office.standInsAlive().sort(), [p.pid, w.pid].sort());
    assert.equal(office.state().active, 'personal');
  });

  test('places set by hand: saved for that office only, sent to the page, and back to null', async (t) => {
    const office = await startMain(t);
    const id = await newDesk(office);
    const places = Array.from({ length: 15 }, (_, i) => (i + 1) % 15);
    const of = (key) => lastDesks(office)[1].find((p) => p.key === key).places;
    assert.deepEqual(await office.invoke('profile:places', 'personal', places), { ok: true });
    assert.deepEqual(of('personal'), places);
    assert.equal(of('work'), null);
    assert.deepEqual(office.state().profiles.personal.places, places);
    assert.equal(office.state().profiles.personal.desks[0].id, id, 'the desk keeps its number');

    // An office that is not on screen: saved, but its desks are not sent.
    const sent = office.sentOn('desks:changed').length;
    assert.deepEqual(await office.invoke('profile:places', 'work', places), { ok: true });
    assert.deepEqual(office.state().profiles.work.places, places);
    assert.equal(office.sentOn('desks:changed').length, sent);

    for (const bad of [undefined, 'x', [], places.slice(1), places.map(() => 0)]) {
      assert.equal((await office.invoke('profile:places', 'personal', bad)).ok, false, JSON.stringify(bad));
    }
    assert.deepEqual(await office.invoke('profile:places', 'boss', places), { ok: false, error: 'Unknown profile.' });
    assert.deepEqual(office.state().profiles.personal.places, places, 'a refused call changes nothing');

    assert.deepEqual(await office.invoke('profile:places', 'personal', null), { ok: true });
    assert.equal(of('personal'), null);
    assert.equal(office.state().profiles.personal.places, null);
  });

  test('an unknown profile, or one whose folder is missing, is refused', async (t) => {
    const office = await startMain(t);
    assert.deepEqual(await office.invoke('profile:switch', 'boss'), { ok: false, error: 'Unknown profile.' });
    fs.rmSync(path.join(office.dirs.home, '.claude-work'), { recursive: true }); // the test's own temp folder
    const r = await office.invoke('profile:switch', 'work');
    assert.equal(r.ok, false);
    assert.match(r.error, /^~\/\.claude-work does not exist yet/);
    // The whole command, to copy as it is (this file does not run on Windows).
    assert.ok(r.error.endsWith(': CLAUDE_CONFIG_DIR=~/.claude-work claude'), r.error);
  });

  test('the page gets the command of each account', async (t) => {
    const office = await startMain(t);
    const { profiles } = await office.invoke('office:init');
    assert.deepEqual(profiles.map((p) => [p.key, p.cmd]), [['personal', 'claude'], ['work', 'CLAUDE_CONFIG_DIR=~/.claude-work claude']]);
  });
});

group('saved state and quitting', () => {
  test('desks are saved as they change, and come back after a restart of the app', async (t) => {
    const office = await startMain(t);
    assert.equal(fs.existsSync(office.statePath), false, 'nothing saved before the first change');
    const id = await newDesk(office, { name: 'Kept', role: 'mentor' });
    let desk = deskIn(office.state(), 'personal', id);
    assert.deepEqual([desk.name, desk.role, desk.cwd, desk.lastOpenedAt], ['Kept', 'mentor', office.dirs.work, null]);
    await startDesk(office, id);
    desk = deskIn(office.state(), 'personal', id);
    assert.equal(typeof desk.lastOpenedAt, 'number');
    assert.equal(office.state().profiles.personal.memo[id].role, 'mentor', 'the conversation\'s role is remembered');
    assert.equal(fs.existsSync(office.statePath + '.tmp'), false, 'written through a temp file, then renamed');
    await office.quit();

    const again = await startMain(t, { dirs: office.dirs });
    const init = await again.invoke('office:init');
    const d = init.desks.find((x) => x && x.id === id);
    assert.deepEqual([d.name, d.role, d.roleLabel, d.running], ['Kept', 'mentor', 'Mentor', false]);
    assert.equal(init.stateNotice, null);
    assert.equal(again.helpers.length, 0, 'nothing starts by itself');
  });

  test('quitting stops the sessions of both profiles', async (t) => {
    const office = await startMain(t);
    const a = await startDesk(office, await newDesk(office));
    await office.invoke('profile:switch', 'work');
    const b = await startDesk(office, await newDesk(office));
    await office.quit();
    for (const s of [a, b]) {
      assert.ok(office.log().some((e) => e.pid === s.pid && e.e === 'signal' && e.sig === 'SIGHUP'), 'got SIGHUP');
      assert.ok(office.log().some((e) => e.pid === s.pid && e.e === 'exit'), 'exited by itself');
    }
  });
});

group('the page\'s first reply (office:init)', () => {
  test('the home folder, and no windowsPty outside Windows (xterm keeps its options)', async (t) => {
    const office = await startMain(t);
    const init = await office.invoke('office:init');
    assert.equal(init.home, office.dirs.home);
    assert.ok(Object.hasOwn(init, 'windowsPty'), 'the field is sent');
    assert.equal(init.windowsPty, null);
  });
});

group('the window and software rendering (graphics.js SOFTWARE_GL)', () => {
  test('started with the software flags of graphics.js, main.js tells the page (?soft=1)', async (t) => {
    const soft = await startMain(t, { argv: Graphics.SOFTWARE_GL });
    assert.equal(soft.win.url, 'app://office/renderer/index.html?soft=1');
  });

  test('without them the page draws with the graphics card', async (t) => {
    const office = await startMain(t);
    assert.equal(office.win.url, 'app://office/renderer/index.html');
    assert.equal(office.win.opts.webPreferences.contextIsolation, true);
    assert.equal(office.win.opts.webPreferences.nodeIntegration, false);
  });

  test('bin/claude-office passes exactly the flags of graphics.js, both times', () => {
    const launcher = fs.readFileSync(path.join(__dirname, '..', 'bin', 'claude-office'), 'utf8');
    const lines = launcher.split('\n').filter((l) => l.includes('swiftshader') || l.includes('gpu-compositing'));
    assert.equal(lines.length, 2, 'the OFFICE_SOFTWARE_GL start and the retry');
    for (const l of lines) {
      const flags = l.match(/--[a-z-]+(=[a-z]+)?/g).filter((f) => f !== '--no-sandbox');
      assert.deepEqual(flags, Graphics.SOFTWARE_GL, l.trim());
    }
  });
});
