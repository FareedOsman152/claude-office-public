// Desktop notifications from main.js (notifyDesk()): a session that ends,
// fails, finishes its turn or waits for you, with the real main.js, the real
// pty_helper.py and test/stand-in-claude.js. The hook path runs the real hook
// command from --settings in sh.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { startMain } = require('./main-harness');
const { unixOnly, NEEDS_LINUX_ARG_LIMIT } = require('./helpers');

if (unixOnly()) return; // pty_helper.py, and the HOME trick of the harness

const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const reply = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } });

async function newDesk(office, name = 'Ada') {
  const r = await office.invoke('session:new', { name, role: 'assistant', cwd: office.dirs.work, workflow: 'none' });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}
async function startDesk(office, id) {
  assert.deepEqual(await office.invoke('session:start', id, 100, 30), { ok: true });
  await office.started(id);
  await office.until(() => office.output(id).includes('READY'), 'READY');
}
const shown = (office) => office.notes.filter((n) => n.shown);

test('a session that exits by itself: code 0 "ended", another code "failed"', async (t) => {
  const office = await startMain(t);
  const a = await newDesk(office, 'Ada');
  const b = await newDesk(office, 'Bob');
  await startDesk(office, a);
  await startDesk(office, b);
  office.send('pty:input', a, 'exit 0\r');
  await office.until(() => shown(office).length === 1, 'the first note');
  assert.equal(shown(office)[0].title, "Ada's session ended");
  office.send('pty:input', b, 'exit 3\r');
  await office.until(() => shown(office).length === 2, 'the second note');
  assert.equal(shown(office)[1].title, "Bob's session failed");
  assert.match(shown(office)[1].body, /exit code 3/);
});

test('a stop by the app tells nothing; nor does a desk you look at in the focused window', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  await startDesk(office, id);
  const pid = office.startsOn(id)[0].pid;
  assert.deepEqual(await office.invoke('session:restart', id, 100, 30), { ok: true });
  await office.gone(pid);
  await office.started(id, 2);

  office.win.focused = true;
  office.send('desk:viewing', id);
  office.send('pty:input', id, 'exit 1\r');
  await office.until(() => office.sentOn('pty:exit').length === 2, 'both exits');
  assert.equal(office.notes.length, 0, office.notes.map((n) => n.title).join());
});

test('looking at the desk only counts while the window has the focus; opening it closes its note', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  await startDesk(office, id);
  office.send('desk:viewing', id); // the window is not focused
  office.send('pty:input', id, 'exit 2\r');
  await office.until(() => shown(office).length === 1, 'a note');
  office.send('desk:viewing', null);
  office.send('desk:viewing', id);
  assert.equal(shown(office)[0].closed, true);
});

test('a click on a note brings the window up and asks the page to open the desk', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  await startDesk(office, id);
  office.send('pty:input', id, 'exit 0\r');
  await office.until(() => shown(office).length === 1, 'a note');
  shown(office)[0].click();
  assert.deepEqual(office.sentOn('desk:show'), [[id]]);
});

test('a permission prompt (Claude Code\'s Notification hook) tells "needs your input"; its idle reminder does not', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  await startDesk(office, id);
  assert.ok(office.startsOn(id)[0].settings, 'claude gets the hook in --settings');
  office.send('pty:input', id, 'notify idle_prompt Claude is waiting for your input\r');
  await office.until(() => office.output(id).includes('NOTIFIED idle_prompt'), 'the idle hook ran');
  office.send('pty:input', id, 'notify permission_prompt Claude needs your permission to use Bash\r');
  await office.until(() => shown(office).length === 1, 'a note', { timeoutMs: 8000 });
  assert.equal(shown(office)[0].title, 'Ada needs your input');
  assert.equal(shown(office)[0].body, 'Claude needs your permission to use Bash');
});

test('a turn that ends after you pressed Enter tells "finished"; one before it does not', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  const file = office.writeTranscript('personal', office.dirs.work, id, [prompt('old'), reply('old answer')]);
  await startDesk(office, id);
  const status = () => office.sentOn('agents:update').filter(([d]) => d === id).at(-1)?.[1].main.status;
  // A turn in the transcript before you pressed Enter (e.g. the conversation
  // being read): no note.
  fs.appendFileSync(file, JSON.stringify(prompt('before')) + '\n');
  await office.until(() => status() === 'working', 'working (before Enter)');
  fs.appendFileSync(file, JSON.stringify(reply('answer')) + '\n');
  await office.until(() => status() === 'idle', 'idle (before Enter)');
  assert.equal(office.notes.length, 0);

  office.send('pty:input', id, 'go\r');
  fs.appendFileSync(file, JSON.stringify(prompt('go')) + '\n');
  await office.until(() => status() === 'working', 'working');
  fs.appendFileSync(file, JSON.stringify(reply('done')) + '\n');
  await office.until(() => shown(office).length === 1, 'a note');
  assert.equal(shown(office)[0].title, 'Ada finished');
});

test('one note per desk: a newer one replaces it; focus or a page load end "looking at it"', async (t) => {
  const office = await startMain(t);
  const id = await newDesk(office);
  await startDesk(office, id);
  // The desk is open, but the window is not focused: notes show.
  office.send('desk:viewing', id);
  office.send('pty:input', id, 'notify permission_prompt first\r');
  await office.until(() => shown(office).length === 1, 'the first note', { timeoutMs: 8000 });
  office.send('pty:input', id, 'notify permission_prompt second\r');
  await office.until(() => shown(office).length === 2, 'the second note', { timeoutMs: 8000 });
  assert.equal(shown(office)[0].closed, true, 'the older note is closed');
  assert.equal(shown(office)[1].closed, false);

  // You come back to the window: the open desk's note goes.
  office.win.focused = true;
  office.win.emit('focus');
  assert.equal(shown(office)[1].closed, true);

  // A page load shows the office: the desk is no longer looked at.
  office.win.webContents.emit('did-start-loading');
  office.send('pty:input', id, 'exit 0\r');
  await office.until(() => shown(office).length === 3, 'a note after the page load');
});

test('a start that fails makes a note', async (t) => {
  const office = await startMain(t, { env: { PATH: process.env.PATH } }); // PATH is put back after the test
  const id = await newDesk(office);
  process.env.PATH = '/nonexistent'; // python3 cannot be found
  const r = await office.invoke('session:start', id, 100, 30);
  assert.equal(r.ok, false);
  await office.until(() => shown(office).length === 1, 'a note');
  assert.equal(shown(office)[0].title, 'Ada could not start');
  assert.match(shown(office)[0].body, /python3 was not found/);
});

test('a start that fails before its helper runs makes a note: too long for the system (E2BIG)', { skip: NEEDS_LINUX_ARG_LIMIT }, async (t) => {
  // One variable over 128 KiB: the system refuses to start any program with it.
  const office = await startMain(t, { env: { STANDIN_HUGE: 'x'.repeat(200 * 1024) } });
  const id = await newDesk(office);
  assert.equal((await office.invoke('session:start', id, 80, 24)).ok, false);
  assert.equal(shown(office).length, 1);
  assert.equal(shown(office)[0].title, 'Ada could not start');
  assert.match(shown(office)[0].body, /too long/);
});

// On macOS findClaude() also looks in Homebrew's folders, which no
// variable hides: a claude there would really start.
const HOMEBREW_CLAUDE = process.platform === 'darwin' &&
  ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'].some((f) => fs.existsSync(f)) && 'claude is installed with Homebrew';
test('no `claude` command makes a note', { skip: HOMEBREW_CLAUDE }, async (t) => {
  // findClaude() finds nothing: no testing hook, no PATH, a shell that answers nothing.
  const office = await startMain(t, { env: { OFFICE_CLAUDE_BIN: undefined, PATH: '/nonexistent', SHELL: '/bin/false' } });
  const id = await newDesk(office);
  const r = await office.invoke('session:start', id, 80, 24);
  assert.equal(r.ok, false);
  assert.equal(shown(office).length, 1);
  assert.equal(shown(office)[0].body, 'Could not find the `claude` command.');
});
