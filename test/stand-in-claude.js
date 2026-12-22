#!/usr/bin/env node
// A stand-in for `claude` in the tests of main.js (test/main-harness.js runs
// main.js with OFFICE_CLAUDE_BIN pointing here). It never talks to Anthropic
// and writes no transcript: a test writes those itself when it needs them.
//
// Each event is one JSON line appended to $STANDIN_LOG:
//   { e: 'start', pid, t, args, cwd, env, size: [rows, cols], raw }
//   { e: 'line', pid, t, text }     a line typed in it (ended by Enter, \r)
//   { e: 'size', pid, t, size }     after SIGWINCH (the terminal was resized)
//   { e: 'signal', pid, t, sig }    SIGHUP or SIGTERM arrived
//   { e: 'exit', pid, t, code }     just before it leaves (not after SIGKILL)
// In its terminal it prints "READY", "LINE <json text>" for each line and
// "SIZE <rows> <cols>", each ending in \n (the terminal makes it \r\n).
// Like claude, it reads its terminal in raw mode, so what the page sends
// arrives byte for byte (no echo, no line editing).
// The line "exit N" makes it exit with code N.
// The line "notify <type> <message>" runs the Notification hooks of its
// --settings whose matcher takes <type>, as Claude Code does: with sh, and
// its JSON on stdin. It prints "NOTIFIED <type>" when they are done.
// After SIGHUP or SIGTERM it waits $STANDIN_EXIT_MS (default 0) before it
// exits, to act like a claude that takes a while to save and leave.
const fs = require('fs');

const LOG = process.env.STANDIN_LOG;
const EXIT_MS = Number(process.env.STANDIN_EXIT_MS || 0);
/** @param {object} rec */
const log = (rec) => { if (LOG) fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, t: Date.now(), ...rec }) + '\n'); };
const size = () => [process.stdout.rows, process.stdout.columns];

// The variables that decide which account and terminal it runs with.
const env = Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => /^(CLAUDE|ELECTRON_|TERM$|COLORTERM$|PATH$|HOME$)/.test(k)));
// Raw mode before the start is logged: tests type as soon as they see it,
// and in a cooked terminal \r would become \n (the line never ends here).
if (process.stdin.isTTY) process.stdin.setRawMode(true);
log({ e: 'start', args: process.argv.slice(2), cwd: process.cwd(), env, size: size(), raw: !!process.stdin.isRaw });

// After the terminal is gone, writes fail with EIO: that is not a crash.
process.stdout.on('error', () => {});
process.stdin.on('error', () => {});

/** @param {number} code */
function leave(code) {
  log({ e: 'exit', code });
  process.exit(code);
}

let leaving = false;
for (const sig of /** @type {const} */ (['SIGHUP', 'SIGTERM'])) {
  process.on(sig, () => {
    log({ e: 'signal', sig });
    if (leaving) return;
    leaving = true;
    setTimeout(() => leave(0), EXIT_MS);
  });
}
process.on('SIGWINCH', () => {
  log({ e: 'size', size: size() });
  process.stdout.write(`SIZE ${size().join(' ')}\n`);
});

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\r')) !== -1) {
    const text = buf.slice(0, i);
    buf = buf.slice(i + 1);
    log({ e: 'line', text });
    process.stdout.write(`LINE ${JSON.stringify(text)}\n`);
    const m = /^exit (\d+)$/.exec(text);
    if (m) leave(Number(m[1]));
    const n = /^notify (\S+) (.*)$/.exec(text);
    if (n) notify(n[1], n[2]);
  }
});
/** @param {string} type @param {string} message */
function notify(type, message) {
  const i = process.argv.indexOf('--settings');
  const groups = i === -1 ? [] : JSON.parse(process.argv[i + 1]).hooks?.Notification || [];
  const input = JSON.stringify({ session_id: 'stand-in', hook_event_name: 'Notification', message, notification_type: type });
  for (const g of groups) {
    if (g.matcher && !new RegExp(`^(?:${g.matcher})$`).test(type)) continue;
    for (const h of g.hooks) require('child_process').execFileSync('sh', ['-c', h.command], { input });
  }
  process.stdout.write(`NOTIFIED ${type}\n`);
}
// Stdin closed without a signal: leave as claude does.
process.stdin.on('end', () => { if (!leaving) leave(0); });
process.stdout.write('READY\n');
