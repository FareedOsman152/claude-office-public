// Session index — every Claude Code conversation on this machine, grouped by
// project folder, like the sidebar of Claude Code desktop.
//
// Source: ~/.claude/projects/<encoded folder>/<session id>.jsonl
// (sub-agent logs live in sub-folders and are skipped). The caller passes the
// active profile's folder: ~/.claude/projects or ~/.claude-work/projects.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { short } = require('./shared');
const { typedTexts } = require('./agents');

const DEFAULT_PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const CHUNK = 128 * 1024; // read the head and the tail of each file, not all of it
/** @type {Map<string, { mtimeMs: number, size: number, info: import('./types.js').TranscriptInfo }>} */
const cache = new Map(); // file -> { mtimeMs, size, info }

/** @param {string} file @param {number} size */
function readChunks(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    if (size <= CHUNK * 2) {
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, 0);
      return { head: buf.toString('utf8'), tail: '' };
    }
    // Each window reads one byte more, towards the middle of the file. That
    // byte shows whether the window's edge is a line boundary, so records()
    // drops only a line that the window really cuts.
    const h = Buffer.alloc(CHUNK + 1);
    const t = Buffer.alloc(CHUNK + 1);
    fs.readSync(fd, h, 0, CHUNK + 1, 0);
    fs.readSync(fd, t, 0, CHUNK + 1, size - CHUNK - 1);
    return { head: h.toString('utf8'), tail: t.toString('utf8') };
  } finally { fs.closeSync(fd); }
}

// Whole JSON lines only: a cut first/last line is dropped.
/**
 * @param {string} text
 * @param {{ cutStart?: boolean, cutEnd?: boolean }} [cut]
 * @returns {import('./types.js').TranscriptRecord[]} Parsed, not checked.
 */
function records(text, { cutStart = false, cutEnd = false } = {}) {
  const lines = text.split('\n');
  if (cutStart) lines.shift();
  if (cutEnd) lines.pop();
  /** @type {import('./types.js').TranscriptRecord[]} */
  const out = [];
  for (const l of lines) {
    if (!l || l[0] !== '{') continue;
    try { out.push(JSON.parse(l)); } catch { /* cut or not JSON */ }
  }
  return out;
}

// The first real text the user typed (typedTexts() in agents.js: skips
// reminders, /commands, IDE tags and blocks it cannot read).
/** @param {import('./types.js').TranscriptRecord} rec */
const promptText = (rec) => {
  if (rec.type !== 'user' || rec.isMeta || rec.isSidechain || rec.isCompactSummary) return '';
  return typedTexts(rec.message?.content)[0] || '';
};

// A value from a log, if it is a text. Anything else counts as missing: ''.
/** @param {unknown} v */
const str = (v) => (typeof v === 'string' ? v : '');

// Rare: the first cwd sits after a long run of snapshot lines. Read further.
/** @param {string} file @param {number} size */
function findCwd(file, size) {
  const n = Math.min(size, 2 * 1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, 0);
    for (const r of records(buf.toString('utf8'), { cutEnd: n < size })) if (str(r.cwd)) return str(r.cwd);
  } finally { fs.closeSync(fd); }
  return '';
}

/** @param {string} file @param {number} size @returns {import('./types.js').TranscriptInfo} */
function readInfo(file, size) {
  const { head, tail } = readChunks(file, size);
  const big = tail !== '';
  const recs = [...records(head, { cutEnd: big }), ...records(tail, { cutStart: true })];
  let cwd = '', customTitle = '', aiTitle = '', lastPrompt = '', firstPrompt = '';
  for (const r of recs) {
    if (!cwd) cwd = str(r.cwd);
    if (r.type === 'custom-title') customTitle = str(r.customTitle) || customTitle; // the last one wins
    else if (r.type === 'ai-title') aiTitle = str(r.aiTitle) || aiTitle;
    else if (r.type === 'last-prompt') lastPrompt = str(r.lastPrompt) || lastPrompt;
    if (!firstPrompt) firstPrompt = promptText(r);
  }
  if (!cwd && big) cwd = findCwd(file, size);
  return {
    cwd,
    title: short(customTitle || aiTitle || firstPrompt || lastPrompt || 'Untitled session', 90),
    named: !!customTitle,
    // e.g. the stub file a /clear leaves behind: nothing to resume
    empty: !customTitle && !aiTitle && !firstPrompt && !lastPrompt,
  };
}

// [{ cwd, name, exists, lastAt, sessions: [{ id, title, lastAt, size }] }], newest first.
/** @returns {import('./types.js').Project[]} */
function listProjects(PROJECTS = DEFAULT_PROJECTS) {
  let dirs;
  try { dirs = fs.readdirSync(PROJECTS, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return []; }
  /** @type {Map<string, Omit<import('./types.js').Project, 'exists'> & { exists?: boolean }>} */
  const byCwd = new Map(); // "exists" is set at the end
  /** @type {Set<string>} */
  const alive = new Set();
  for (const d of dirs) {
    const dir = path.join(PROJECTS, d.name);
    let files;
    try { files = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
    for (const n of files) {
      const file = path.join(dir, n);
      alive.add(file);
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      if (!st.size) continue;
      let c = cache.get(file);
      if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) {
        let info;
        try { info = readInfo(file, st.size); } catch { continue; }
        c = { mtimeMs: st.mtimeMs, size: st.size, info };
        cache.set(file, c);
      }
      if (c.info.empty) continue;
      const cwd = c.info.cwd || d.name; // no cwd recorded: fall back to the folder name
      let p = byCwd.get(cwd);
      if (!p) { p = { cwd, name: path.basename(cwd) || cwd, sessions: [], lastAt: 0 }; byCwd.set(cwd, p); }
      p.sessions.push({ id: n.slice(0, -6), title: c.info.title, named: c.info.named, lastAt: st.mtimeMs, size: st.size });
      p.lastAt = Math.max(p.lastAt, st.mtimeMs);
    }
  }
  for (const f of cache.keys()) if (f.startsWith(PROJECTS + path.sep) && !alive.has(f)) cache.delete(f);
  const list = [...byCwd.values()];
  for (const p of list) {
    p.exists = path.isAbsolute(p.cwd) && fs.existsSync(p.cwd);
    p.sessions.sort((a, b) => b.lastAt - a.lastAt);
  }
  return /** @type {import('./types.js').Project[]} */ (list.sort((a, b) => b.lastAt - a.lastAt));
}

module.exports = { listProjects, readInfo };
