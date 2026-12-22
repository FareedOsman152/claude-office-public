// Small text helpers used by both the main process and the page. Loaded like
// workflows.js: require('./shared') in main, and in the page
// <script src="/shared.js">, then window.OfficeShared.
(/** @param {typeof globalThis & Partial<Pick<Window, 'OfficeShared'>>} root window in the page */ function (root) {
  'use strict';

  // Text that is safe inside innerHTML and inside a quoted attribute.
  // null and undefined become ''.
  /** @param {unknown} s */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (/** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]));

  // One line of at most n characters: runs of white space become one space,
  // and a longer text ends in "…". null and undefined become ''.
  /** @param {unknown} s @param {number} [n] */
  const short = (s, n = 80) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  };

  // How long something has run: "42s", "5m 03s", "2h 7m". '' when t is not set.
  /** @param {number | null | undefined} t @param {number} [now] */
  function elapsed(t, now = Date.now()) {
    if (!t) return '';
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  }

  // How old something is, roughly: "now", "5m", "3h", "12d", then a date
  // ("1 Jan", in the user's own locale).
  /** @param {number} t @param {number} [now] */
  function ago(t, now = Date.now()) {
    const s = Math.max(0, (now - t) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
    return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  // A path with the home folder written as "~". Only the home folder itself
  // or a path below it: with home "/home/f", "/home/fred" stays as it is.
  // A Windows home (C:\Users\f) has "\" between its folders; elsewhere "\"
  // is a sign like any other, and only "/" divides.
  /** @param {string} home */
  const seps = (home) => (home.includes('\\') ? ['\\', '/'] : ['/']);
  /** @param {string} p @param {string} home */
  function tildify(p, home) {
    if (!home) return p;
    if (p === home) return '~';
    return seps(home).some((s) => p.startsWith(home + s)) ? '~' + p.slice(home.length) : p;
  }

  // The other way: "~" alone or "~/…" at the start becomes the home folder
  // ("~\…" too with a Windows home). "~foo" stays as it is.
  /** @param {string} p @param {string} home */
  const untildify = (p, home) => (p === '~' || (p[0] === '~' && seps(home).includes(p[1])) ? home + p.slice(1) : p);

  const api = { esc, short, elapsed, ago, tildify, untildify };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OfficeShared = api;
})(/** @type {typeof globalThis} */ (typeof globalThis !== 'undefined' ? globalThis : this));
