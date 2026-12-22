// shared.js: esc(), short(), elapsed() and ago(), the helpers the main
// process and the page share. Fixed `now` values: no clock, no time zone.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');
const { esc, short, elapsed, ago, tildify, untildify } = require('../shared');

const NOW = Date.UTC(2026, 11, 1, 10, 0, 0); // 2026-12-01T10:00:00Z
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;

group('esc()', () => {
  test('escapes the five HTML characters, each one', () => {
    assert.equal(esc('&'), '&amp;');
    assert.equal(esc('<'), '&lt;');
    assert.equal(esc('>'), '&gt;');
    assert.equal(esc('"'), '&quot;');
    assert.equal(esc("'"), '&#39;');
    assert.equal(esc(`<img src="x" onerror='a&b'>`), '&lt;img src=&quot;x&quot; onerror=&#39;a&amp;b&#39;&gt;');
  });

  test('already escaped text is escaped again (no double-decoding)', () => {
    assert.equal(esc('&amp;'), '&amp;amp;');
  });

  test('other text is unchanged, also non-Latin text', () => {
    assert.equal(esc('Invoice API · مرحبا — ✓'), 'Invoice API · مرحبا — ✓');
    assert.equal(esc(''), '');
  });

  test('null and undefined become empty; other values become text', () => {
    assert.equal(esc(null), '');
    assert.equal(esc(undefined), '');
    assert.equal(esc(0), '0');
    assert.equal(esc(false), 'false');
    assert.equal(esc(12.5), '12.5');
  });
});

group('short()', () => {
  test('white space runs become one space, ends are trimmed', () => {
    assert.equal(short('  a\n\n b\t\tc  '), 'a b c');
  });

  test('80 characters by default: 80 stay, 81 are cut to 79 + "…"', () => {
    const t80 = 'x'.repeat(80);
    assert.equal(short(t80), t80);
    assert.equal(short(t80 + 'y'), 'x'.repeat(79) + '…');
    assert.equal(short(t80 + 'y').length, 80);
  });

  test('a given length: n stay, n + 1 are cut to n - 1 + "…"', () => {
    assert.equal(short('abcde', 5), 'abcde');
    assert.equal(short('abcdef', 5), 'abcd…');
    assert.equal(short('x'.repeat(91), 90), 'x'.repeat(89) + '…');
    assert.equal(short('x'.repeat(90), 90), 'x'.repeat(90));
  });

  test('the length is counted after the white space is squeezed', () => {
    assert.equal(short('a    b', 3), 'a b');
  });

  test('null and undefined become empty; 0 and false become text', () => {
    assert.equal(short(null), '');
    assert.equal(short(undefined), '');
    assert.equal(short(0), '0');
    assert.equal(short(false), 'false');
  });
});

group('elapsed(): how long something has run', () => {
  test('no start time gives an empty text', () => {
    assert.equal(elapsed(0, NOW), '');
    assert.equal(elapsed(null, NOW), '');
    assert.equal(elapsed(undefined, NOW), '');
  });

  test('seconds, rounded', () => {
    assert.equal(elapsed(NOW, NOW), '0s');
    assert.equal(elapsed(NOW - 400, NOW), '0s');
    assert.equal(elapsed(NOW - 500, NOW), '1s');
    assert.equal(elapsed(NOW - 59 * SEC, NOW), '59s');
    assert.equal(elapsed(NOW - 59.6 * SEC, NOW), '1m 00s');
  });

  test('minutes with two-digit seconds', () => {
    assert.equal(elapsed(NOW - MIN, NOW), '1m 00s');
    assert.equal(elapsed(NOW - (5 * MIN + 3 * SEC), NOW), '5m 03s');
    assert.equal(elapsed(NOW - (59 * MIN + 59 * SEC), NOW), '59m 59s');
  });

  test('hours with minutes', () => {
    assert.equal(elapsed(NOW - HOUR, NOW), '1h 0m');
    assert.equal(elapsed(NOW - (2 * HOUR + 7 * MIN + 30 * SEC), NOW), '2h 7m');
    assert.equal(elapsed(NOW - 30 * HOUR, NOW), '30h 0m');
  });

  test('a start in the future counts as 0s', () => {
    assert.equal(elapsed(NOW + 5 * SEC, NOW), '0s');
  });

  test('now defaults to the current time', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
    assert.equal(elapsed(NOW - 90 * SEC), '1m 30s');
  });
});

group('ago(): how old something is', () => {
  test('under a minute is "now"', () => {
    assert.equal(ago(NOW, NOW), 'now');
    assert.equal(ago(NOW - 59.9 * SEC, NOW), 'now');
    assert.equal(ago(NOW + HOUR, NOW), 'now'); // a time in the future
  });

  test('whole minutes, hours and days, rounded down', () => {
    assert.equal(ago(NOW - MIN, NOW), '1m');
    assert.equal(ago(NOW - (59 * MIN + 59 * SEC), NOW), '59m');
    assert.equal(ago(NOW - HOUR, NOW), '1h');
    assert.equal(ago(NOW - (23 * HOUR + 59 * MIN), NOW), '23h');
    assert.equal(ago(NOW - DAY, NOW), '1d');
    assert.equal(ago(NOW - (29 * DAY + 23 * HOUR), NOW), '29d');
  });

  test('30 days and older: a short date in the user\'s locale', () => {
    const t = NOW - 30 * DAY;
    const want = new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    assert.equal(ago(t, NOW), want);
    assert.notEqual(ago(t, NOW), '30d');
    assert.match(want, /\d/); // the day is in it, whatever the locale
    const old = NOW - 400 * DAY;
    assert.equal(ago(old, NOW), new Date(old).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));
  });

  test('now defaults to the current time', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
    assert.equal(ago(NOW - 3 * HOUR), '3h');
  });
});

group('tildify(): the home folder as "~"', () => {
  const HOME = '/home/f';

  test('the home folder itself and paths below it', () => {
    assert.equal(tildify('/home/f', HOME), '~');
    assert.equal(tildify('/home/f/', HOME), '~/');
    assert.equal(tildify('/home/f/Projects/app', HOME), '~/Projects/app');
    assert.equal(tildify('/home/f/.claude-work', HOME), '~/.claude-work');
  });

  test('a folder that only starts with the same letters stays as it is', () => {
    assert.equal(tildify('/home/fred', HOME), '/home/fred');
    assert.equal(tildify('/home/fred/x', HOME), '/home/fred/x');
    assert.equal(tildify('/home/f.old/x', HOME), '/home/f.old/x');
  });

  test('only at the start: the home path further on stays', () => {
    assert.equal(tildify('/data/home/f/x', HOME), '/data/home/f/x');
    assert.equal(tildify('/tmp', HOME), '/tmp');
    assert.equal(tildify('relative/home/f', HOME), 'relative/home/f');
  });

  test('empty path or no home: unchanged', () => {
    assert.equal(tildify('', HOME), '');
    assert.equal(tildify('/home/f/x', ''), '/home/f/x');
    assert.equal(tildify('/home/f/x', undefined), '/home/f/x');
  });
});

group('untildify(): "~" back to the home folder, for main.js and the Browse button', () => {
  const HOME = '/home/me';

  test('"~" alone and "~/..." become the home folder', () => {
    assert.equal(untildify('~', HOME), '/home/me');
    assert.equal(untildify('~/', HOME), '/home/me/');
    assert.equal(untildify('~/Projects/app', HOME), '/home/me/Projects/app');
  });

  test('BUGS.md: "~foo" (another user\'s home in a shell) stays as it is, never "/home/mefoo"', () => {
    assert.equal(untildify('~foo', HOME), '~foo');
    assert.equal(untildify('~foo/x', HOME), '~foo/x');
  });

  test('only at the start; other paths stay', () => {
    assert.equal(untildify('/tmp/~', HOME), '/tmp/~');
    assert.equal(untildify('/tmp', HOME), '/tmp');
    assert.equal(untildify('', HOME), '');
  });
});

group('tildify() and untildify() with a Windows home', () => {
  const HOME = 'C:\\Users\\me';

  test('"\\" divides folders there, and "/" too', () => {
    assert.equal(tildify('C:\\Users\\me', HOME), '~');
    assert.equal(tildify('C:\\Users\\me\\Projects\\app', HOME), '~\\Projects\\app');
    assert.equal(tildify('C:\\Users\\me/Projects', HOME), '~/Projects');
    assert.equal(tildify('C:\\Users\\meg\\x', HOME), 'C:\\Users\\meg\\x');
    assert.equal(tildify('D:\\Users\\me\\x', HOME), 'D:\\Users\\me\\x');
  });

  test('back again: "~\\…" and "~/…"; "~foo" stays', () => {
    assert.equal(untildify('~', HOME), 'C:\\Users\\me');
    assert.equal(untildify('~\\Projects\\app', HOME), 'C:\\Users\\me\\Projects\\app');
    assert.equal(untildify('~/Projects', HOME), 'C:\\Users\\me/Projects');
    assert.equal(untildify('~foo\\x', HOME), '~foo\\x');
    assert.equal(untildify(tildify('C:\\Users\\me\\a b\\c', HOME), HOME), 'C:\\Users\\me\\a b\\c');
  });
});

group('a Unix home: "\\" is an ordinary sign in a name', () => {
  const HOME = '/home/me';

  test('"/home/me\\x" is another folder, and "~\\x" is not home', () => {
    assert.equal(tildify('/home/me\\x', HOME), '/home/me\\x');
    assert.equal(untildify('~\\x', HOME), '~\\x');
    assert.equal(tildify('/home/me/a\\b', HOME), '~/a\\b');
  });
});
