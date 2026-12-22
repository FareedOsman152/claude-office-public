// pty_helper.py, end to end: a tiny program runs in the helper's PTY. We
// check its starting size and folder, keystrokes in and output out, a resize
// line on fd 3, SIGHUP when stdin closes, and its exit code passed through.
// The test waits for output and exit events, never on timers; the test
// timeout only guards against a hang. Only processes started here are killed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { tmpFor, alive, NEEDS_PROC, unixOnly } = require('./helpers');

if (unixOnly()) return;

const HELPER = path.join(__dirname, '..', 'pty_helper.py');
const PROGRAM = `
import fcntl, os, signal, struct, sys, termios
marker = sys.argv[1]
def size():
    rows, cols, _, _ = struct.unpack('HHHH', fcntl.ioctl(0, termios.TIOCGWINSZ, b'\\0' * 8))
    return rows, cols
def out(s):
    os.write(1, (s + '\\n').encode())
def on_hup(signum, frame):
    with open(marker, 'w') as f:
        f.write('SIGHUP')
    os._exit(0)
signal.signal(signal.SIGHUP, on_hup)
signal.signal(signal.SIGWINCH, lambda s, f: out('SIZE %d %d' % size()))
out('READY %d %d %s' % (size() + (os.getcwd(),)))
while True:
    data = os.read(0, 1024)
    if not data:
        break
    line = data.decode().strip()
    out('GOT [%s]' % line)
    if line.startswith('exit '):
        sys.exit(int(line[5:]))
`;

// Start the helper with the program; `until(re)` resolves when output matches.
function start(t, cols, rows) {
  const dir = fs.realpathSync(tmpFor(t));
  const prog = path.join(dir, 'program.py');
  const marker = path.join(dir, 'hup-marker');
  const work = path.join(dir, 'work'); // the program's folder, not the helper's
  fs.mkdirSync(work);
  fs.writeFileSync(prog, PROGRAM);
  const child = spawn('python3', [HELPER, String(cols), String(rows), work, 'python3', prog, marker], {
    cwd: dir, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  // 'close' comes after 'exit' and after stdout has been read to its end.
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
  });
  let out = '';
  const waiting = [];
  const check = () => {
    for (const w of [...waiting]) {
      const m = out.match(w.re);
      if (m) { waiting.splice(waiting.indexOf(w), 1); w.resolve(m); }
    }
  };
  child.stdout.on('data', (b) => { out += b.toString('utf8'); check(); });
  child.stderr.on('data', (b) => { out += '[stderr] ' + b.toString('utf8'); check(); });
  const until = (re) => new Promise((resolve) => { waiting.push({ re, resolve }); check(); });
  return { child, work, marker, exited, closed, until, output: () => out };
}

test('size and folder, input and output, resize over fd 3, SIGHUP when stdin closes', { timeout: 20000 }, async (t) => {
  const h = start(t, 91, 27);
  const ready = await h.until(/READY (\d+) (\d+) (.*)\r\n/);
  assert.deepEqual([Number(ready[1]), Number(ready[2]), ready[3]], [27, 91, h.work]);

  h.child.stdin.write('hello there\n');
  await h.until(/GOT \[hello there\]\r\n/);
  // The terminal itself echoes what was typed, before the program answers.
  assert.match(h.output(), /hello there\r\nGOT \[hello there\]\r\n/);

  // A bad control line is ignored; the next one resizes (rows first).
  h.child.stdio[3].write('oops\n40 120\n');
  await h.until(/SIZE 40 120\r\n/);
  // A line that arrives in two reads. fd 3 is written before stdin, so when
  // the answer to "between" comes back the helper has read "50 1" on its own.
  h.child.stdio[3].write('50 1');
  h.child.stdin.write('between\n');
  await h.until(/GOT \[between\]\r\n/);
  h.child.stdio[3].write('30\n');
  await h.until(/SIZE 50 130\r\n/);

  assert.equal(fs.existsSync(h.marker), false);
  h.child.stdin.end();
  const { code, signal } = await h.exited;
  assert.deepEqual([code, signal], [0, null]);
  assert.equal(fs.readFileSync(h.marker, 'utf8'), 'SIGHUP', 'the program really got SIGHUP');
});

test('the program\'s exit code is passed through; closing fd 3 does not stop input', { timeout: 20000 }, async (t) => {
  const h = start(t, 80, 24);
  await h.until(/READY 24 80 /);
  h.child.stdio[3].end();
  h.child.stdin.write('ping\n');
  await h.until(/GOT \[ping\]\r\n/);
  h.child.stdin.write('exit 7\n');
  const { code, signal } = await h.closed; // all output read, not only exited
  assert.deepEqual([code, signal], [7, null]);
  assert.match(h.output(), /GOT \[exit 7\]\r\n/);
  assert.equal(fs.existsSync(h.marker), false, 'no SIGHUP when the program leaves by itself');
});

// Without timers: count the helper's read() calls (/proc/<pid>/io, "syscr")
// over a fixed amount of work. Each message costs it a few reads (stdin, then
// the echo and the reply from the PTY). A helper that kept a closed fd 3 in
// its select() list would read it again and again: hundreds of reads per message.
const readsOf = (pid) => Number(/^syscr: (\d+)$/m.exec(fs.readFileSync(`/proc/${pid}/io`, 'utf8'))[1]);

test('after fd 3 closes the helper stops reading it (no busy loop)', { timeout: 20000, skip: NEEDS_PROC }, async (t) => {
  const h = start(t, 80, 24);
  await h.until(/READY 24 80 /);
  h.child.stdio[3].end();
  h.child.stdin.write('first\n');
  await h.until(/GOT \[first\]\r\n/);
  const N = 50;
  const before = readsOf(h.child.pid);
  for (let i = 0; i < N; i++) {
    h.child.stdin.write(`m${i}\n`);
    await h.until(new RegExp(`GOT \\[m${i}\\]\\r\\n`));
  }
  const reads = readsOf(h.child.pid) - before;
  assert.ok(reads >= N, `at least one read per message (${reads})`);
  assert.ok(reads <= 8 * N, `${reads} read() calls for ${N} messages: the helper is spinning`);
  h.child.stdin.end();
  assert.deepEqual(await h.exited, { code: 0, signal: null });
});

// hang_up(): when stdin closes the program gets SIGHUP; one that is still
// there 1 s later gets SIGTERM, and 1 s after that SIGKILL. Two programs that
// ignore the first signal(s) and write down each one that arrives. Their
// output says READY <pid>; nothing here waits on a timer.
const STUBBORN = `
import os, signal, sys, time
marker, mode = sys.argv[1], sys.argv[2]
def got(signum, frame):
    with open(marker, 'a') as f:
        f.write(signal.Signals(signum).name + '\\n')
    if mode == 'term' and signum == signal.SIGTERM:
        os._exit(0)
signal.signal(signal.SIGHUP, got)
signal.signal(signal.SIGTERM, got)
os.write(1, ('READY %d\\n' % os.getpid()).encode())
while True:
    time.sleep(1)
`;

function startStubborn(t, mode) {
  const dir = fs.realpathSync(tmpFor(t));
  const prog = path.join(dir, 'stubborn.py');
  const marker = path.join(dir, 'signals');
  fs.writeFileSync(prog, STUBBORN);
  const child = spawn('python3', [HELPER, '80', '24', dir, 'python3', prog, marker, mode], {
    cwd: dir, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  let out = '';
  let program = null; // its pid, once it said READY
  const ready = new Promise((resolve) => child.stdout.on('data', (b) => {
    out += b.toString('utf8');
    const m = /READY (\d+)/.exec(out);
    if (m && !program) { program = Number(m[1]); resolve(program); }
  }));
  t.after(async () => {
    // Only what this test started: the helper, and the program by its pid.
    if (program && gone(program) === false) { try { process.kill(program, 'SIGKILL'); } catch { /* gone */ } }
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
  });
  return { child, marker, exited, ready };
}

// Has this process exited? A zombie counts as exited. (An orphan zombie is
// reaped by init a moment later.)
const gone = (pid) => !alive(pid);

test('hang_up(): a program that ignores SIGHUP gets SIGTERM', { timeout: 20000 }, async (t) => {
  const h = startStubborn(t, 'term');
  const pid = await h.ready;
  h.child.stdin.end();
  assert.deepEqual(await h.exited, { code: 0, signal: null });
  assert.equal(fs.readFileSync(h.marker, 'utf8'), 'SIGHUP\nSIGTERM\n');
  assert.equal(gone(pid), true);
});

test('hang_up(): a program that ignores SIGHUP and SIGTERM is killed (SIGKILL)', { timeout: 20000 }, async (t) => {
  const h = startStubborn(t, 'stay');
  const pid = await h.ready;
  h.child.stdin.end();
  assert.deepEqual(await h.exited, { code: 0, signal: null });
  assert.equal(fs.readFileSync(h.marker, 'utf8'), 'SIGHUP\nSIGTERM\n');
  // SIGKILL cannot be caught: the program goes (a zombie until init reaps
  // it) right after the helper sent it. Without SIGKILL it would sleep on, so
  // look a few times for a short while before calling it still running.
  for (let i = 0; i < 100 && !gone(pid); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(gone(pid), true, 'the program still runs');
});
