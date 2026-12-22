// Closing the window or quitting while sessions run asks first (askToQuit()
// in main.js), with the real main.js and test/stand-in-claude.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startMain } = require('./main-harness');
const { unixOnly } = require('./helpers');

if (unixOnly()) return; // pty_helper.py, and the HOME trick of the harness

async function runningDesk(office, name = 'Ada') {
  const r = await office.invoke('session:new', { name, role: 'assistant', cwd: office.dirs.work, workflow: 'none' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(await office.invoke('session:start', r.id, 100, 30), { ok: true });
  await office.started(r.id);
  return r.id;
}
// An Electron event: did a listener prevent it?
const event = () => { const e = { prevented: false, preventDefault() { e.prevented = true; } }; return e; };
const settle = () => new Promise((resolve) => setImmediate(resolve));

// The Quit item of the application menu (Ctrl+Q).
const quitItem = (office) => office.menu.template.find((m) => m.label === 'File').submenu.find((i) => i.label === 'Quit');

test('with no session running the window closes and Ctrl+Q quits without a question', async (t) => {
  const office = await startMain(t);
  const close = event();
  office.win.emit('close', close);
  assert.equal(close.prevented, false);
  assert.equal(quitItem(office).accelerator, 'CommandOrControl+Q');
  // The rest of Electron's menu stays: its shortcuts (reload, zoom, developer tools).
  assert.deepEqual(office.menu.template.slice(1).map((m) => m.role), ['editMenu', 'viewMenu', 'windowMenu']);
  quitItem(office).click();
  assert.equal(office.calls.quit, 1);
  assert.equal(office.dialog.messageBoxes.length, 0);
});

test('closing the window with sessions running asks; Cancel keeps everything running', async (t) => {
  const office = await startMain(t);
  await runningDesk(office, 'Ada');
  await runningDesk(office, 'Bob');
  office.dialog.messageBoxResponse = 0; // Cancel
  const close = event();
  office.win.emit('close', close);
  assert.equal(close.prevented, true);
  await settle();
  assert.equal(office.dialog.messageBoxes.length, 1);
  const q = office.dialog.messageBoxes[0];
  assert.equal(q.message, 'Quit Claude Office?');
  assert.match(q.detail, /^2 sessions are still running\./);
  assert.deepEqual(q.buttons, ['Cancel', 'Quit']);
  assert.equal(q.cancelId, 0);
  assert.equal(office.calls.quit, 0);
  assert.equal(office.standInsAlive().length, 2, 'both sessions still run');
});

test('Quit quits; the close that follows is not asked again', async (t) => {
  const office = await startMain(t);
  await runningDesk(office);
  office.dialog.messageBoxResponse = 1; // Quit
  office.win.emit('close', event());
  await office.until(() => office.calls.quit === 1, 'app.quit()');
  await office.quit(); // before-quit: the sessions stop
  const close = event();
  office.win.emit('close', close);
  assert.equal(close.prevented, false);
  assert.equal(office.dialog.messageBoxes.length, 1);
});

test('Ctrl+Q with sessions running asks; Escape keeps them', async (t) => {
  const office = await startMain(t);
  await runningDesk(office);
  office.dialog.messageBoxResponse = -1; // Escape
  quitItem(office).click();
  await settle();
  assert.equal(office.dialog.messageBoxes.length, 1);
  assert.equal(office.calls.quit, 0);
  assert.equal(office.standInsAlive().length, 1);
});

test('a quit that is not the user\'s (logout, a signal) does not ask: its window close goes through', async (t) => {
  const office = await startMain(t);
  await runningDesk(office);
  const quit = event();
  office.app.emit('before-quit', quit);
  assert.equal(quit.prevented, false);
  const close = event();
  office.win.emit('close', close);
  assert.equal(close.prevented, false);
  assert.equal(office.dialog.messageBoxes.length, 0);
  await office.until(() => office.standInsAlive().length === 0, 'the session to stop');
});

test('one question at a time', async (t) => {
  const office = await startMain(t);
  await runningDesk(office);
  let answer;
  office.dialog.messageBoxResponse = new Promise((resolve) => { answer = resolve; });
  office.win.emit('close', event());
  office.win.emit('close', event());
  quitItem(office).click();
  await settle();
  assert.equal(office.dialog.messageBoxes.length, 1);
  answer(0);
  await settle();
  office.dialog.messageBoxResponse = 0;
  office.win.emit('close', event());
  await settle();
  assert.equal(office.dialog.messageBoxes.length, 2, 'asked again once the first was answered');
});

test('the question says how many sessions are working', async (t) => {
  const office = await startMain(t);
  const id = await runningDesk(office);
  office.writeTranscript('personal', office.dirs.work, id, [{ type: 'user', message: { role: 'user', content: 'go' } }]);
  await office.until(() => office.sentOn('agents:update').some(([d, s]) => d === id && s.main.status === 'working'), 'working');
  office.dialog.messageBoxResponse = 0;
  office.win.emit('close', event());
  await settle();
  assert.match(office.dialog.messageBoxes[0].detail, /^1 session is still running\. It is working right now\./);
});
