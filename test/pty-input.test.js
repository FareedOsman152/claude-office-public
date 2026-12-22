// pty_helper.py and large input: every keystroke and paste goes through it.
// A paste must never freeze a session, even while the program is busy
// printing and not reading its input; the bytes must arrive complete and in
// order; closing stdin must still hang up at once with input still waiting;
// and waiting input must not make the helper spin. The tests wait for output
// and exit events; only the idle check measures over a fixed time, because a
// busy loop is defined by time. Only processes started here are killed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { tmpFor, NEEDS_PROC, unixOnly } = require('./helpers');

if (unixOnly()) return;

const HELPER = path.join(__dirname, '..', 'pty_helper.py');
const MB = 1024 * 1024;

// The program in the PTY: raw mode (bytes pass unchanged, no echo), SIGHUP
// leaves a marker. Modes:
//   read  N  read N bytes, print their count and SHA-256
//   busy  N  wait until input arrives, print 1 MB without reading it, then as `read`
//   deaf     never read the input
//   quit     wait until input arrives, then exit 5 without reading it
const PROGRAM = `
import hashlib, os, select, signal, sys, tty
marker, mode = sys.argv[1], sys.argv[2]
n = int(sys.argv[3]) if len(sys.argv) > 3 else 0
def out(b):
    while b:
        b = b[os.write(1, b):]
def on_hup(signum, frame):
    with open(marker, 'w') as f:
        f.write('SIGHUP')
    os._exit(0)
signal.signal(signal.SIGHUP, on_hup)
tty.setraw(0)
def read_all():
    h, got = hashlib.sha256(), 0
    while got < n:
        d = os.read(0, 65536)
        if not d:
            break
        h.update(d)
        got += len(d)
    out(b'DONE %d %s\\n' % (got, h.hexdigest().encode()))
out(b'READY\\n')
if mode == 'read':
    read_all()
elif mode == 'busy':
    select.select([0], [], [])
    for _ in range(16):
        out(b'x' * 65536)
    read_all()
elif mode == 'quit':
    select.select([0], [], [])
    sys.exit(5)
while True:
    signal.pause()
`;

function start(t, ...args) {
  const dir = fs.realpathSync(tmpFor(t));
  const prog = path.join(dir, 'program.py');
  const marker = path.join(dir, 'hup-marker');
  fs.writeFileSync(prog, PROGRAM);
  const child = spawn('python3', [HELPER, '80', '24', dir, 'python3', prog, marker, ...args], {
    cwd: dir, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
  });
  // Up to 1 MB of output: count it, and match only against its last part.
  let total = 0, tail = '', stderr = '';
  const waiting = [];
  const check = () => {
    for (const w of [...waiting]) {
      const m = tail.match(w.re);
      if (m) { waiting.splice(waiting.indexOf(w), 1); w.resolve(m); }
    }
  };
  child.stdout.on('data', (b) => { total += b.length; tail = (tail + b.toString('latin1')).slice(-4096); check(); });
  child.stderr.on('data', (b) => { stderr += b.toString('utf8'); });
  const until = (re) => new Promise((resolve) => { waiting.push({ re, resolve }); check(); });
  const write = (data) => new Promise((resolve, reject) => child.stdin.write(data, (err) => (err ? reject(err) : resolve())));
  return { child, marker, exited, until, write, total: () => total, stderr: () => stderr };
}

const DONE = /DONE (\d+) ([0-9a-f]{64})\n/;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

test('1 MB of input arrives complete and in order, in writes of any size', { timeout: 30000 }, async (t) => {
  const input = crypto.randomBytes(MB); // every byte value, so nothing is translated
  const h = start(t, 'read', String(input.length));
  await h.until(/READY\n/);
  const sizes = [1, 7, 100, 4096, 65536, 3, 200000];
  for (let at = 0, i = 0; at < input.length; i++) {
    const n = sizes[i % sizes.length];
    h.child.stdin.write(input.subarray(at, at + n));
    at += n;
  }
  const done = await h.until(DONE);
  assert.deepEqual([Number(done[1]), done[2]], [input.length, sha(input)]);
  h.child.stdin.end();
  assert.deepEqual(await h.exited, { code: 0, signal: null });
  assert.equal(fs.readFileSync(h.marker, 'utf8'), 'SIGHUP');
  assert.equal(h.stderr(), '');
});

// The freeze: the helper wrote the paste into the PTY and waited until it
// was taken, while the program waited for the helper to take its output.
test('a large paste while the program is busy printing does not freeze the session', { timeout: 30000 }, async (t) => {
  const input = crypto.randomBytes(MB);
  const h = start(t, 'busy', String(input.length));
  await h.until(/READY\n/);
  h.child.stdin.write(input);
  const done = await h.until(DONE);
  assert.deepEqual([Number(done[1]), done[2]], [input.length, sha(input)]);
  assert.equal(h.total(), 'READY\n'.length + 16 * 65536 + done[0].length, 'all the output arrived');
  h.child.stdin.end();
  assert.deepEqual(await h.exited, { code: 0, signal: null });
  assert.equal(h.stderr(), '');
});

test('closing stdin hangs up at once while input waits for the program', { timeout: 30000 }, async (t) => {
  const h = start(t, 'deaf');
  await h.until(/READY\n/);
  await h.write(crypto.randomBytes(2 * MB)); // handed over: more than the PTY can hold
  h.child.stdin.end();
  assert.deepEqual(await h.exited, { code: 0, signal: null });
  assert.equal(fs.readFileSync(h.marker, 'utf8'), 'SIGHUP', 'the program really got SIGHUP');
  assert.equal(h.stderr(), '');
});

test('when the program exits with input still waiting, its exit code is passed through', { timeout: 30000 }, async (t) => {
  const h = start(t, 'quit');
  await h.until(/READY\n/);
  // The helper leaves with the program, so what it had not read yet cannot
  // be written: EPIPE here is expected, any other error is not. 8 MB makes
  // sure input is still waiting (1 MB was often all taken in time).
  const errors = [];
  h.child.stdin.on('error', (e) => errors.push(e.code));
  h.child.stdin.write(crypto.randomBytes(8 * MB));
  assert.deepEqual(await h.exited, { code: 5, signal: null });
  assert.deepEqual(errors.filter((c) => c !== 'EPIPE'), []);
  assert.equal(fs.existsSync(h.marker), false, 'no SIGHUP when the program leaves by itself');
  assert.equal(h.stderr(), '');
});

// CPU time (utime + stime, in clock ticks) and read/write calls of a process.
function usage(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const f = stat.slice(stat.lastIndexOf(')') + 2).split(' '); // f[0] is field 3, "state"
  const io = fs.readFileSync(`/proc/${pid}/io`, 'utf8');
  const num = (name) => Number(new RegExp(`^${name}: (\\d+)$`, 'm').exec(io)[1]);
  return { ticks: Number(f[11]) + Number(f[12]), calls: num('syscr') + num('syscw') };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function idleFor(pid, ms) {
  const a = usage(pid);
  await sleep(ms);
  const b = usage(pid);
  return { ticks: b.ticks - a.ticks, calls: b.calls - a.calls };
}

// A helper that waits on a PTY it can write to, or one it cannot, without
// select() blocking would use a whole CPU: about 50 ticks in 500 ms. A
// waiting helper uses none. A busier machine only lowers a spinning
// helper's count, so this cannot fail by chance.
test('the helper is idle while nothing waits and while input waits for the program', { timeout: 30000, skip: NEEDS_PROC }, async (t) => {
  const h = start(t, 'deaf');
  await h.until(/READY\n/);
  const empty = await idleFor(h.child.pid, 500);
  assert.ok(empty.ticks <= 10, `${empty.ticks} ticks of CPU in 500 ms with nothing to do: the helper is spinning`);
  assert.ok(empty.calls <= 10, `${empty.calls} read/write calls in 500 ms with nothing to do`);

  await h.write(crypto.randomBytes(MB)); // handed over; the program reads none of it
  const queued = await idleFor(h.child.pid, 500);
  assert.ok(queued.ticks <= 10, `${queued.ticks} ticks of CPU in 500 ms with input waiting: the helper is spinning`);
  // At most a few reads to take the rest of the input; no write per wake-up.
  assert.ok(queued.calls <= 40, `${queued.calls} read/write calls in 500 ms with input waiting: the helper is spinning`);

  h.child.stdin.end();
  assert.deepEqual(await h.exited, { code: 0, signal: null });
});
