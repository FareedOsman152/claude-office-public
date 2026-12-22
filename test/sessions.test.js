// sessions.js: listProjects() grouping, titles, the 128 KB head/tail reading,
// findCwd's 2 MB fallback, and the mtime cache. Every test uses its own temp
// projects folder, so nothing depends on HOME.
//
// The folder-name encoding itself lives in agents.js (SessionWatch.locate),
// and is tested in agents.test.js. Here: the recorded cwd wins over the
// folder name, and the raw folder name is the fallback.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { listProjects, readInfo } = require('../sessions');
const { tmpFor, setMtime } = require('./helpers');

const CHUNK = 128 * 1024;
const MTIME = Date.parse('2026-12-01T10:00:00.000Z');
const rec = (o) => JSON.stringify(o) + '\n';
const prompt = (text, extra = {}) => ({ type: 'user', message: { role: 'user', content: text }, ...extra });

// A filler line of exactly `bytes` bytes (newline included), with no cwd.
const PAD0 = '{"type":"file-history-snapshot","p":""}\n';
function padLine(bytes) {
  const need = bytes - PAD0.length;
  if (need < 0) throw new Error(`a pad line needs at least ${PAD0.length} bytes, not ${bytes}`);
  return `{"type":"file-history-snapshot","p":"${'x'.repeat(need)}"}\n`;
}
// A file of exactly `size` bytes with each [offset, line] placed at its offset.
function compose(size, placed) {
  let out = '';
  let pos = 0;
  for (const [at, l] of placed) {
    if (at > pos) out += padLine(at - pos);
    if (at < pos) throw new Error(`overlap at ${at}`);
    out += l;
    pos = at + Buffer.byteLength(l);
  }
  if (size > pos) out += padLine(size - pos);
  assert.equal(Buffer.byteLength(out), size);
  return out;
}

// projects/<folder>/<id>.jsonl with a fixed mtime.
function session(projects, folder, id, text, mtime = MTIME) {
  const dir = path.join(projects, folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, id + '.jsonl');
  fs.writeFileSync(file, text);
  setMtime(file, mtime);
  return file;
}
const info = (file) => readInfo(file, fs.statSync(file).size);

group('listProjects(): grouping', () => {
  test('groups by recorded cwd, falls back to the folder name, sorts newest first', (t) => {
    const root = tmpFor(t);
    const projects = path.join(root, 'projects');
    const real = path.join(root, 'real-project'); // an existing absolute folder
    fs.mkdirSync(real);
    const gone = path.join(root, 'never-created', 'app'); // an absolute folder that does not exist

    const a1 = rec({ type: 'custom-title', customTitle: 'Alpha' }) + rec({ cwd: gone, ...prompt('first') });
    const a2 = rec({ cwd: gone, ...prompt('Fix the build') });
    const r1 = rec({ type: 'ai-title', aiTitle: 'Beta' });
    const x1 = rec({ cwd: real, ...prompt('Real one') });
    session(projects, '-work-app', 's-a1', a1, MTIME + 1000);
    // Another folder name, same recorded cwd: one project. The cwd wins over the name.
    session(projects, 'renamed-folder', 's-a2', a2, MTIME + 5000);
    // No cwd recorded anywhere: the raw folder name is the project.
    session(projects, '-raw-folder', 's-r1', r1, MTIME + 3000);
    session(projects, 'real', 's-x1', x1, MTIME + 2000);
    // Skipped: an empty /clear stub, an empty file, a non-.jsonl file, a
    // sub-agent log in a sub-folder, and a file directly in projects/.
    session(projects, '-work-app', 's-stub', rec({ type: 'derived-from', sessions: [] }) + rec({ cwd: gone, type: 'file-history-snapshot' }), MTIME + 9000);
    session(projects, '-work-app', 's-empty', '', MTIME + 9000);
    fs.writeFileSync(path.join(projects, '-work-app', 'notes.txt'), rec({ cwd: '/x', ...prompt('no') }));
    session(path.join(projects, '-work-app', 's-a1'), 'subagents', 'agent-1', rec({ cwd: gone, ...prompt('sub') }));
    fs.writeFileSync(path.join(projects, 'loose.jsonl'), rec({ cwd: '/loose', ...prompt('loose') }));

    assert.deepEqual(listProjects(projects), [
      {
        cwd: gone, name: 'app', exists: false, lastAt: MTIME + 5000, sessions: [
          { id: 's-a2', title: 'Fix the build', named: false, lastAt: MTIME + 5000, size: Buffer.byteLength(a2) },
          { id: 's-a1', title: 'Alpha', named: true, lastAt: MTIME + 1000, size: Buffer.byteLength(a1) },
        ],
      },
      {
        cwd: '-raw-folder', name: '-raw-folder', exists: false, lastAt: MTIME + 3000, sessions: [
          { id: 's-r1', title: 'Beta', named: false, lastAt: MTIME + 3000, size: Buffer.byteLength(r1) },
        ],
      },
      {
        cwd: real, name: 'real-project', exists: true, lastAt: MTIME + 2000, sessions: [
          { id: 's-x1', title: 'Real one', named: false, lastAt: MTIME + 2000, size: Buffer.byteLength(x1) },
        ],
      },
    ]);
  });

  test('only an absolute cwd can "exist": a folder-name fallback never does', (t) => {
    const projects = path.join(tmpFor(t), 'projects');
    session(projects, '-raw-folder', 's1', rec({ type: 'ai-title', aiTitle: 'Raw' }));
    session(projects, 'abs', 's2', rec({ cwd: '/work/abs', ...prompt('Abs') }));
    // Even if every path existed, the relative fallback name is not a folder.
    t.mock.method(fs, 'existsSync', () => true);
    assert.deepEqual(listProjects(projects).map((x) => [x.cwd, x.exists]).sort(),
      [['-raw-folder', false], ['/work/abs', true]]);
  });

  test('a missing projects folder gives an empty list', (t) => {
    assert.deepEqual(listProjects(path.join(tmpFor(t), 'nope')), []);
  });
});

group('readInfo(): titles', () => {
  test('custom title (last wins) > AI title (last wins) > first prompt > last prompt', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const all = session(p, 'f', 'a', [
      rec(prompt('the first prompt')), rec({ type: 'ai-title', aiTitle: 'AI one' }), rec({ type: 'ai-title', aiTitle: 'AI two' }),
      rec({ type: 'custom-title', customTitle: 'Mine' }), rec({ type: 'custom-title', customTitle: 'Mine, renamed' }),
      rec({ type: 'last-prompt', lastPrompt: 'the last prompt' }),
    ].join(''));
    assert.deepEqual(info(all), { cwd: '', title: 'Mine, renamed', named: true, empty: false });
    const ai = session(p, 'f', 'b', rec(prompt('the first prompt')) + rec({ type: 'ai-title', aiTitle: 'AI one' }) + rec({ type: 'ai-title', aiTitle: 'AI two' }));
    assert.deepEqual(info(ai), { cwd: '', title: 'AI two', named: false, empty: false });
    const first = session(p, 'f', 'c', rec(prompt('the first prompt')) + rec(prompt('second')) + rec({ type: 'last-prompt', lastPrompt: 'the last prompt' }));
    assert.equal(info(first).title, 'the first prompt');
    const lastOnly = session(p, 'f', 'd', rec({ type: 'last-prompt', lastPrompt: 'the last prompt' }));
    assert.deepEqual(info(lastOnly), { cwd: '', title: 'the last prompt', named: false, empty: false });
    const none = session(p, 'f', 'e', rec({ type: 'summary', summary: 'x', cwd: '/w' }));
    assert.deepEqual(info(none), { cwd: '/w', title: 'Untitled session', named: false, empty: true });
  });

  test('the first prompt skips reminders, commands, tool results, sidechains and interrupts', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const file = session(p, 'f', 'a', [
      rec(prompt('meta text', { isMeta: true })),
      rec(prompt('sidechain text', { isSidechain: true })),
      rec(prompt('summary text', { isCompactSummary: true })),
      rec(prompt('<command-name>/clear</command-name>')),
      rec(prompt('[Request interrupted by user]')),
      rec(prompt([{ type: 'tool_result', tool_use_id: 'x', content: 'r' }, { type: 'text', text: 'not this' }])),
      rec(prompt('   ')),
      rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'assistant text' }] } }),
      // An IDE tag before the real text in one message: the real text counts.
      rec(prompt([{ type: 'text', text: '<ide_opened_file>a.js</ide_opened_file>' }, { type: 'text', text: '  the real\n\n  prompt ' }])),
      rec(prompt('later prompt')),
    ].join(''));
    assert.equal(info(file).title, 'the real prompt');
  });

  // BUGS.md 12: an odd block is skipped, not the whole file.
  test('odd blocks before the first prompt are skipped: the file is listed, titled by the real prompt', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    session(p, 'f', 'a', [
      rec({ type: 'user', cwd: '/w', message: { content: [null] } }),
      rec(prompt([null, 'a string block', { type: 'text', text: 42 }, { type: 'text', text: { a: 1 } }])),
      rec(prompt([null, { type: 'text', text: 'the real prompt' }])),
    ].join(''));
    const listed = listProjects(p);
    assert.equal(listed.length, 1, 'the file is not left out');
    assert.deepEqual(listed[0].sessions.map((s) => s.title), ['the real prompt']);
  });

  test('a cwd or a title that is not a text is ignored, as if it were missing', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const odd = [42, { a: 1 }, ['x'], true];
    const lines = odd.flatMap((v) => [
      rec({ type: 'system', cwd: v }),
      rec({ type: 'custom-title', customTitle: v }),
      rec({ type: 'ai-title', aiTitle: v }),
      rec({ type: 'last-prompt', lastPrompt: v }),
    ]);
    const f1 = session(p, 'f', 'a', lines.join(''));
    assert.deepEqual(info(f1), { cwd: '', title: 'Untitled session', named: false, empty: true });
    // The texts around them are still used.
    const f2 = session(p, 'f', 'b', [
      rec({ type: 'system', cwd: 42 }), rec({ type: 'system', cwd: '/work/real' }),
      rec({ type: 'ai-title', aiTitle: 'AI title' }), rec({ type: 'ai-title', aiTitle: { a: 1 } }),
      rec({ type: 'custom-title', customTitle: 'Mine' }), rec({ type: 'custom-title', customTitle: 7 }),
    ].join(''));
    assert.deepEqual(info(f2), { cwd: '/work/real', title: 'Mine', named: true, empty: false });
    const f3 = session(p, 'f', 'c', [rec({ type: 'system', cwd: '/w' }), rec({ type: 'last-prompt', lastPrompt: 'Last' }),
      rec({ type: 'last-prompt', lastPrompt: ['x'] })].join(''));
    assert.equal(info(f3).title, 'Last');
  });

  test('a cwd that is not a text is ignored in the long search too', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const size = 3 * CHUNK;
    const file = session(p, 'f', 'a', compose(size, [[0, rec({ type: 'system' })], [CHUNK + 100, rec({ type: 'system', cwd: 5 })],
      [CHUNK + 1000, rec({ type: 'system', cwd: '/far' })]]));
    assert.equal(readInfo(file, size).cwd, '/far');
  });

  test('titles are one line of at most 90 characters', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const file = session(p, 'f', 'a', rec({ type: 'custom-title', customTitle: 'a\n b\t' + 'c'.repeat(100) }));
    const title = info(file).title;
    assert.equal(title, 'a b ' + 'c'.repeat(85) + '…');
    assert.equal(title.length, 90);
  });
});

group('readInfo(): only the first and last 128 KB of big files', () => {
  const head = rec({ cwd: '/work/big', ...prompt('Head prompt') });
  const middle = rec({ type: 'ai-title', aiTitle: 'Middle title' });
  const tail = rec({ type: 'last-prompt', lastPrompt: 'Tail prompt' });

  test('exactly 256 KB is read whole: a title in the middle is seen', (t) => {
    const size = 2 * CHUNK;
    const p = path.join(tmpFor(t), 'projects');
    const file = session(p, 'f', 'a', compose(size, [[0, head], [CHUNK - 10, middle], [size - tail.length, tail]]));
    assert.deepEqual(readInfo(file, size), { cwd: '/work/big', title: 'Middle title', named: false, empty: false });
  });

  // The middle line crosses byte 128 K: with one byte more it is cut by both windows.
  test('one byte more: the middle is not read; the head and the tail are', (t) => {
    const size = 2 * CHUNK + 1;
    const p = path.join(tmpFor(t), 'projects');
    const file = session(p, 'f', 'a', compose(size, [[0, head], [CHUNK - 10, middle], [size - tail.length, tail]]));
    assert.deepEqual(readInfo(file, size), { cwd: '/work/big', title: 'Head prompt', named: false, empty: false });
    // The tail is read: with no prompt in the head, the last-prompt line names it.
    const file2 = session(p, 'f', 'b', compose(size, [[0, rec({ cwd: '/work/big', type: 'system' })], [CHUNK - 10, middle], [size - tail.length, tail]]));
    assert.equal(readInfo(file2, size).title, 'Tail prompt');
  });

  test('a whole line at a window edge is read; a line the window cuts is dropped', (t) => {
    const size = 3 * CHUNK;
    const p = path.join(tmpFor(t), 'projects');
    const a = rec({ type: 'custom-title', customTitle: 'Ends at the head edge' });
    const b = rec({ type: 'custom-title', customTitle: 'Starts at the tail edge' });
    const base = [[0, rec({ cwd: '/w', type: 'system' })]];
    // "}" is the last byte of the head window, its newline the first byte after it:
    // the line is whole, and it is read.
    const f1 = session(p, 'f', 'a', compose(size, [...base, [CHUNK - (a.length - 1), a]]));
    assert.deepEqual(readInfo(f1, size), { cwd: '/w', title: 'Ends at the head edge', named: true, empty: false });
    // With its newline inside the head window, the same line is read.
    const f2 = session(p, 'f', 'b', compose(size, [...base, [CHUNK - a.length, a]]));
    assert.equal(readInfo(f2, size).title, 'Ends at the head edge');
    // With "}" outside the head window too, the line is cut and dropped.
    const f2b = session(p, 'f', 'b2', compose(size, [...base, [CHUNK - (a.length - 2), a]]));
    assert.equal(readInfo(f2b, size).title, 'Untitled session');
    // A line that starts exactly where the tail window starts is read.
    const f3 = session(p, 'f', 'c', compose(size, [...base, [size - CHUNK, b]]));
    assert.equal(readInfo(f3, size).title, 'Starts at the tail edge');
    // One byte later it is read too.
    const f4 = session(p, 'f', 'd', compose(size, [...base, [size - CHUNK + 1, b]]));
    assert.equal(readInfo(f4, size).title, 'Starts at the tail edge');
    // One byte earlier, the window cuts it: dropped.
    const f5 = session(p, 'f', 'e', compose(size, [...base, [size - CHUNK - 1, b]]));
    assert.equal(readInfo(f5, size).title, 'Untitled session');
  });

  test('no cwd in the head or tail: read up to 2 MB to find one', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const size = 1024 * 1024;
    const cwdLine = rec({ cwd: '/work/deep', type: 'system' });
    const file = session(p, 'f', 'a', compose(size, [[0, rec(prompt('Deep one'))], [200 * 1024, cwdLine]]));
    assert.deepEqual(readInfo(file, size), { cwd: '/work/deep', title: 'Deep one', named: false, empty: false });
  });

  test('a cwd only after 2 MB is not found, and the folder name is used', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const size = 2560 * 1024;
    const cwdLine = rec({ cwd: '/work/too-deep', type: 'system' });
    session(p, '-folder-name', 'a', compose(size, [[0, rec(prompt('Too deep'))], [2200 * 1024, cwdLine]]));
    assert.deepEqual(readInfo(path.join(p, '-folder-name', 'a.jsonl'), size).cwd, '');
    assert.deepEqual(listProjects(p).map((x) => [x.cwd, x.sessions[0].title]), [['-folder-name', 'Too deep']]);
    // Just inside 2 MB it is found.
    session(p, '-other', 'b', compose(size, [[0, rec(prompt('Deep enough'))], [2 * 1024 * 1024 - cwdLine.length, cwdLine]]));
    assert.equal(readInfo(path.join(p, '-other', 'b.jsonl'), size).cwd, '/work/too-deep');
  });
});

group('listProjects(): mtime cache', () => {
  const titled = (s) => rec({ cwd: '/work/c', type: 'custom-title', customTitle: s });

  test('an unchanged file is not read again; a new mtime or size is', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const file = session(p, 'f', 'a', titled('Alpha'));
    const title = () => listProjects(p)[0].sessions[0].title;
    assert.equal(title(), 'Alpha');

    const open = t.mock.method(fs, 'openSync');
    assert.equal(title(), 'Alpha');
    assert.equal(open.mock.callCount(), 0, 'no file opened for an unchanged file');

    // Same size, same mtime, other bytes: still the cached title.
    fs.writeFileSync(file, titled('Bravo'));
    setMtime(file, MTIME);
    assert.equal(title(), 'Alpha');
    assert.equal(open.mock.callCount(), 0);

    // New mtime: read again.
    setMtime(file, MTIME + 1000);
    assert.equal(title(), 'Bravo');
    assert.equal(open.mock.callCount(), 1);

    // Same mtime, other size: read again.
    fs.writeFileSync(file, titled('Charlie, longer'));
    setMtime(file, MTIME + 1000);
    assert.equal(title(), 'Charlie, longer');
    assert.equal(open.mock.callCount(), 2);
  });

  test('listing one projects folder keeps the cache of another, also one whose name starts the same', (t) => {
    const root = tmpFor(t);
    const one = path.join(root, 'projects');
    const two = path.join(root, 'projects-2');
    session(one, 'f', 'a', titled('One'));
    const b = session(two, 'f', 'b', titled('Two'));
    assert.equal(listProjects(two)[0].sessions[0].title, 'Two');
    assert.equal(listProjects(one)[0].sessions[0].title, 'One');
    // Same size and mtime, other bytes: only a dropped cache entry would show it.
    fs.writeFileSync(b, titled('2wo'));
    setMtime(b, MTIME);
    assert.equal(listProjects(two)[0].sessions[0].title, 'Two', 'still cached after listing the other folder');
  });

  test('a file that went away is dropped from the cache', (t) => {
    const p = path.join(tmpFor(t), 'projects');
    const file = session(p, 'f', 'a', titled('Alpha'));
    assert.equal(listProjects(p)[0].sessions[0].title, 'Alpha');
    fs.unlinkSync(file); // a file in this test's own temp folder
    assert.deepEqual(listProjects(p), []);
    // Back with the same size and mtime but other bytes: read fresh.
    session(p, 'f', 'a', titled('Bravo'));
    assert.equal(listProjects(p)[0].sessions[0].title, 'Bravo');
  });
});
