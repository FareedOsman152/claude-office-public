// Agent watcher — reads Claude Code's own session logs and works out
// "who is doing what": the main Claude and every sub-agent it started.
//
//   ~/.claude/projects/<cwd with non-alphanumerics as "-">/<session>.jsonl
//   ~/.claude/projects/<…>/<session>/subagents/agent-<id>.jsonl  (+ .meta.json)
// (~/.claude-work/projects/… for the work profile.)
//
// Nothing is configured inside Claude: we only read files it already writes.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { StringDecoder } = require('string_decoder');
const { short } = require('./shared');

/** @typedef {import('./types.js').Agent} Agent */
/** @typedef {import('./types.js').TranscriptRecord} TranscriptRecord */
/** @typedef {import('./types.js').ToolInput} ToolInput */
/** @typedef {{ agent: Agent, tail: Tail, metaMtime: number, lastWrite: number }} SubWatch A sub-agent being followed. */

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const BIG_FILE = 4 * 1024 * 1024; // a big old transcript: only read its tail
const TAIL_BYTES = 1536 * 1024;
const QUIET_MS = 15 * 60e3;        // a sub-agent silent this long is treated as stopped
const HISTORY = 40;                 // actions kept per agent
const SHOWN_DONE = 8;               // finished sub-agents still listed
const SHOWN_ODD = 5;                // names of unrecognised records in a snapshot
const ODD_NAME = 40;                // characters kept of each name

// ------------------------------------------------------------- tailing ----
class Tail {
  /** @param {string} file */
  constructor(file) {
    this.file = file;
    this.pos = 0;
    this.rest = '';
    this.decoder = new StringDecoder('utf8');
    this.notJson = 0; // complete lines of the last read() that were not JSON
  }

  // New complete JSON lines since the last call. Complete lines that are not
  // JSON are left out and counted in this.notJson; a half-written last line
  // is held back until its newline comes.
  /** @returns {(TranscriptRecord | null)[]} Parsed, not checked: a line may be `null`. */
  read() {
    this.notJson = 0;
    let size;
    try { size = fs.statSync(this.file).size; } catch { return []; }
    if (size < this.pos) { this.pos = 0; this.rest = ''; this.decoder = new StringDecoder('utf8'); }
    if (size === this.pos) return [];
    // A big file: read only its tail, from one byte before the window, and
    // drop the first piece. That piece is the line the window cuts, or only
    // an empty text when the byte before the window ends a line.
    let skipFirst = false;
    if (this.pos === 0 && size > BIG_FILE) { this.pos = size - TAIL_BYTES - 1; skipFirst = true; }
    const len = size - this.pos;
    const buf = Buffer.alloc(len);
    let fd;
    try {
      fd = fs.openSync(this.file, 'r');
      fs.readSync(fd, buf, 0, len, this.pos);
    } catch { return []; } finally { if (fd !== undefined) fs.closeSync(fd); }
    this.pos = size;
    const lines = (this.rest + this.decoder.write(buf)).split('\n');
    this.rest = /** @type {string} */ (lines.pop()); // split() gives at least one
    if (skipFirst) lines.shift();
    /** @type {(TranscriptRecord | null)[]} */
    const out = [];
    for (const l of lines) {
      if (!l) continue;
      try { out.push(JSON.parse(l)); } catch { this.notJson++; }
    }
    return out;
  }
}

// ------------------------------------------------- tool → what it means ----
/** @param {unknown} p */
const base = (p) => (p ? path.basename(String(p)) : '');
/** @param {string | undefined} u */
const host = (u) => { try { return new URL(/** @type {string} */ (u)).host.replace(/^www\./, ''); } catch { return short(u, 40); } };

// A name that is not a text (none, or any other JSON value) gets a general label.
/**
 * @param {unknown} name
 * @param {ToolInput} [input]
 * @returns {import('./types.js').Activity}
 */
function describe(name, input = {}) {
  if (typeof name !== 'string') return { cat: 'tool', label: 'Using a tool', detail: '' };
  switch (name) {
    case 'Read': return { cat: 'read', label: `Reading ${base(input.file_path)}`, detail: input.file_path };
    case 'NotebookRead': return { cat: 'read', label: `Reading ${base(input.notebook_path)}`, detail: input.notebook_path };
    case 'Edit': case 'MultiEdit': return { cat: 'edit', label: `Editing ${base(input.file_path)}`, detail: input.file_path };
    case 'NotebookEdit': return { cat: 'edit', label: `Editing ${base(input.notebook_path)}`, detail: input.notebook_path };
    case 'Write': return { cat: 'write', label: `Writing ${base(input.file_path)}`, detail: input.file_path };
    case 'Bash': return { cat: 'run', label: short(input.description || `Running ${input.command}`, 60), detail: short(input.command, 200) };
    case 'BashOutput': case 'Monitor': return { cat: 'run', label: 'Watching a command', detail: short(input.command || input.bash_id || '', 120) };
    case 'KillShell': case 'TaskStop': return { cat: 'run', label: 'Stopping a task', detail: '' };
    case 'Grep': return { cat: 'search', label: `Searching “${short(input.pattern, 40)}”`, detail: input.path || '' };
    case 'Glob': return { cat: 'search', label: `Finding ${short(input.pattern, 40)}`, detail: input.path || '' };
    case 'ToolSearch': return { cat: 'search', label: 'Loading tools', detail: short(input.query, 120) };
    case 'WebFetch': return { cat: 'web', label: `Reading ${host(input.url)}`, detail: input.url };
    case 'WebSearch': return { cat: 'web', label: `Searching the web`, detail: short(input.query, 120) };
    case 'Agent': case 'Task': return { cat: 'agent', label: `Delegating: ${short(input.description || input.subagent_type || 'sub-agent', 50)}`, detail: input.subagent_type || '' };
    case 'SendMessage': return { cat: 'agent', label: 'Messaging an agent', detail: short(input.to, 60) };
    case 'SubagentHandback': return { cat: 'done', label: 'Handing back the report', detail: '' };
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': case 'TaskList':
      return { cat: 'plan', label: 'Updating the plan', detail: '' };
    case 'EnterPlanMode': return { cat: 'plan', label: 'Planning', detail: '' };
    case 'ExitPlanMode': return { cat: 'ask', label: 'Showing you the plan', detail: '' };
    case 'AskUserQuestion': return { cat: 'ask', label: 'Asking you a question', detail: short(input.questions?.[0]?.question, 120) };
    case 'Skill': return { cat: 'skill', label: `Using skill ${short(input.skill, 40)}`, detail: short(input.args, 120) };
    default: break;
  }
  if (name.startsWith('mcp__')) {
    const [, server = '', tool = ''] = name.split('__');
    const srv = server.replace(/^claude_ai_/, '').replace(/^plugin_[^_]+_/, '').replace(/_/g, ' ');
    const cat = /chrome|browser/i.test(server) ? 'web' : 'mcp';
    return { cat, label: `${srv}: ${tool.replace(/[-_]/g, ' ')}`, detail: '' };
  }
  return { cat: 'tool', label: name, detail: '' };
}

// The text blocks of a message; a block that is not an object, or whose text
// is not a text, is skipped.
/** @param {NonNullable<TranscriptRecord['message']>['content']} content */
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((c) => (c && typeof c === 'object' && c.type === 'text' && typeof c.text === 'string' ? c.text : null))
    .filter((t) => t !== null).join('\n') : '');

// What the user really typed in a message: its text blocks, trimmed, without
// reminders, /commands and IDE tags (<ide_opened_file> may come before the
// real text in the same message) and without "[Request interrupted…". None
// when the message carries a tool result. apply() and promptText() in
// sessions.js both use this rule.
/** @param {NonNullable<TranscriptRecord['message']>['content']} content @returns {string[]} */
function typedTexts(content) {
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }]
    : Array.isArray(content) && !content.some((b) => b?.type === 'tool_result') ? content : [];
  /** @type {string[]} */
  const out = [];
  for (const b of blocks) {
    const t = b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string' ? b.text.trim() : '';
    if (t && !t.startsWith('<') && !t.startsWith('[Request interrupted')) out.push(t);
  }
  return out;
}

// ------------------------------------------------- records we do not know ----
// Record types with nothing to show in the panel: apply() passes them by. From
// a survey of 177 real session logs, Claude Code 2.1.330 to 2.1.348, on
// 2026-12-16; "summary" and "progress" are from older versions. "call-started"
// came with 2.1.350: it notes the start of a tool call (toolUseId, name,
// input); the panel follows tool calls from the assistant records. Any other type
// (but user, assistant and system) is not recognised, on purpose: a new type
// in a later Claude Code shows the warning too, even a harmless one, until it
// is added here.
const QUIET_TYPES = new Set([
  'data-flow-records', 'data-flow-incomplete', 'attachment', 'api-request', 'api-request-blob',
  'api-request-route', 'api-request-shape', 'session-owner', 'atis-latch', 'last-prompt', 'mode',
  'permission-mode', 'ai-title', 'queue-operation', 'file-history-snapshot', 'file-history-delta',
  'tools-used', 'custom-title', 'agent-name', 'cost-state', 'bridge-session', 'derived-from',
  'relocated', 'fork-context-ref', 'call-started',
  'summary', 'progress',
]);
// The content blocks apply() knows, per message type.
const BLOCKS = {
  assistant: new Set(['thinking', 'redacted_thinking', 'text', 'tool_use']),
  user: new Set(['tool_result', 'text', 'image', 'document']),
};

// What is odd about a transcript record, in a few words, or null when it has
// a shape apply() knows. Unknown tool names are fine: describe() has a general
// answer for them. Never throws, whatever it is given.
/** @param {unknown} rec @returns {string | null} */
function unrecognised(rec) {
  try {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return 'not a record';
    const { type, message } = /** @type {{ type?: unknown, message?: unknown }} */ (rec);
    if (typeof type !== 'string' || !type.trim()) return 'no type';
    if (type === 'system' || QUIET_TYPES.has(type)) return null;
    if (type !== 'assistant' && type !== 'user') return type;
    const content = message && typeof message === 'object' ? /** @type {{ content?: unknown }} */ (message).content : undefined;
    if (type === 'user' && typeof content === 'string') return null;
    if (!Array.isArray(content)) return `${type}: odd content`;
    for (const b of content) {
      if (!b || typeof b !== 'object' || Array.isArray(b)) return `${type}: block not an object`;
      if (typeof b.type !== 'string') return `${type}: block without type`;
      if (!BLOCKS[type].has(b.type)) return `${type}: ${b.type} block`;
      if (b.type === 'tool_use' && typeof b.name !== 'string') return `${type}: tool_use without name`;
      if (b.type === 'text' && typeof b.text !== 'string') return `${type}: odd text`;
    }
    return null;
  } catch {
    return 'not readable'; // e.g. a getter that throws: never from JSON.parse
  }
}

// ----------------------------------------------------------- one agent ----
/** @param {string} id @param {'main' | 'sub'} kind @returns {Agent} */
function newAgent(id, kind) {
  return {
    id, kind, type: kind === 'main' ? 'Claude' : 'agent', description: '', depth: kind === 'main' ? 0 : 1,
    status: 'idle', current: { cat: 'idle', label: 'Waiting for you', detail: '', t: Date.now() },
    history: [], pending: new Map(), startedAt: null, lastAt: null, endedAt: null, toolCount: 0,
    toolUseId: null, background: false, finished: false, model: '',
  };
}

/** @param {Agent} a @param {{ cat: string, label: string, detail?: string }} act @param {number | null} t */
function setCurrent(a, act, t) {
  a.current = { cat: act.cat, label: act.label, detail: act.detail || '', t };
}

// Only sub-agent calls still open → say so, instead of naming the last one.
/** @param {Agent} a @param {number} t */
function waitingOnAgents(a, t) {
  const open = [...a.pending.values()];
  if (!open.length || !open.every((p) => p.cat === 'agent')) return;
  if (open.length === 1) return;
  setCurrent(a, { cat: 'agent', label: `Waiting for ${open.length} agents`, detail: '' }, a.current?.t || t);
}

// hard: it really is over (handback, meta says finished, caller got the result,
// session stopped). soft: it went quiet (end_turn, interrupt), but a later
// record can wake it up again — e.g. a handback reminder or SendMessage.
// Once hard-finished, a soft finish changes nothing: it keeps its label.
/** @param {Agent} a @param {number} t @param {boolean} [hard] @param {string} [label] */
function finish(a, t, hard = true, label = 'Finished') {
  if (a.kind === 'main' || (a.finished && !hard)) return;
  if (hard) a.finished = true;
  if (a.status !== 'done') a.endedAt = t;
  a.status = 'done';
  a.pending.clear();
  setCurrent(a, { cat: 'done', label, detail: '' }, a.endedAt);
}

// Apply one transcript record to an agent. Returns true if anything changed.
// What it cannot read is skipped (a record or a block that is not an object,
// a text that is not a text); countOdd() counts it. A tool call whose name is
// not a text gets a general label (describe()).
/**
 * @param {Agent} a
 * @param {TranscriptRecord | null} rec
 * @param {SessionWatch | null} session
 * @returns {boolean}
 */
function apply(a, rec, session) {
  if (!rec || typeof rec !== 'object') return false;
  const t = Date.parse(/** @type {string} */ (rec.timestamp)) || null; // none: NaN
  const msg = rec.message;

  if (rec.type === 'assistant' && msg && Array.isArray(msg.content)) {
    const when = t || Date.now();
    a.startedAt = a.startedAt || when;
    a.lastAt = when;
    // the model that really ran; a value that is not a text is left out
    if (typeof msg.model === 'string' && msg.model && msg.model !== '<synthetic>') a.model = msg.model;
    if (a.finished) return true;
    a.status = 'working';
    a.endedAt = null;
    for (const c of msg.content) {
      if (!c || typeof c !== 'object') continue;
      if (c.type === 'thinking' || c.type === 'redacted_thinking') {
        setCurrent(a, { cat: 'think', label: 'Thinking' }, when);
      } else if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
        setCurrent(a, { cat: 'reply', label: 'Writing a reply', detail: short(c.text, 140) }, when);
      } else if (c.type === 'tool_use') {
        const act = { ...describe(c.name, c.input || {}), id: c.id, t: when, done: false, error: false };
        a.pending.set(c.id, act);
        a.history.push(act);
        if (a.history.length > HISTORY) a.history.shift();
        a.toolCount++;
        setCurrent(a, act, when);
        if (act.cat === 'ask') a.status = 'ask';
        if (c.name === 'SubagentHandback') finish(a, when);
        if ((c.name === 'Agent' || c.name === 'Task') && session) session.spawned.set(c.id, c.input || {});
      }
    }
    waitingOnAgents(a, when);
    if (msg.stop_reason === 'end_turn' && a.pending.size === 0) {
      if (a.kind === 'main') {
        a.status = 'idle';
        setCurrent(a, { cat: 'idle', label: 'Waiting for you' }, when);
      } else finish(a, when, false);
    }
    return true;
  }

  if (rec.type === 'user' && msg) {
    const when = t || Date.now();
    let changed = false;
    if (Array.isArray(msg.content)) {
      for (const c of msg.content) {
        if (!c || typeof c !== 'object' || c.type !== 'tool_result') continue;
        const act = a.pending.get(c.tool_use_id);
        if (act) {
          act.done = true;
          act.error = !!c.is_error;
          a.pending.delete(c.tool_use_id);
          changed = true;
        }
        if (session && session.spawned.has(c.tool_use_id)) session.results.add(c.tool_use_id);
      }
      if (changed && !a.finished) {
        a.lastAt = when;
        if (a.pending.size === 0) {
          a.status = 'working';
          setCurrent(a, { cat: 'think', label: 'Thinking' }, when);
        } else if ([...a.pending.values()].some((p) => p.cat === 'ask')) a.status = 'ask';
        else {
          a.status = 'working';
          const left = [...a.pending.values()];
          if (left.length === 1 && left[0].cat === 'agent') setCurrent(a, left[0], when);
          else waitingOnAgents(a, when);
        }
      }
    }
    const text = textOf(msg.content).trim();
    if (text.startsWith('[Request interrupted')) {
      a.pending.clear();
      if (a.kind === 'main') {
        a.status = 'idle';
        setCurrent(a, { cat: 'idle', label: 'Stopped by you' }, when);
      } else finish(a, when, false, 'Stopped');
      return true;
    }
    // A real prompt from the user (not a reminder, command or tool result).
    const typed = typedTexts(msg.content);
    if (a.kind === 'main' && typed.length && !rec.isMeta && !rec.isCompactSummary) {
      a.status = 'working';
      a.lastAt = when;
      a.startedAt = a.startedAt || when;
      setCurrent(a, { cat: 'think', label: 'Reading your message', detail: short(typed.join('\n'), 140) }, when);
      return true;
    }
    return changed;
  }

  if (rec.type === 'system' && rec.subtype === 'turn_duration' && a.kind === 'main') {
    a.pending.clear();
    a.status = 'idle';
    setCurrent(a, { cat: 'idle', label: 'Waiting for you' }, t || Date.now());
    return true;
  }
  return false;
}

/** @param {Agent} a @returns {import('./types.js').PublicAgent} */
function publicAgent(a) {
  return {
    id: a.id, kind: a.kind, type: a.type, description: a.description, depth: a.depth,
    status: a.status, current: a.current, background: a.background,
    history: a.history.map(({ cat, label, detail, t, done, error }) => ({ cat, label, detail, t, done, error })),
    startedAt: a.startedAt, lastAt: a.lastAt, endedAt: a.endedAt, toolCount: a.toolCount, pending: a.pending.size,
    model: a.model || a.metaModel || '',
  };
}

// ---------------------------------------------------- one session -----
class SessionWatch {
  /**
   * @param {string} deskId
   * @param {string} cwd
   * @param {(deskId: string, snap: import('./types.js').AgentSnapshot) => void} onChange
   * @param {{ sessionId?: string, onSession?: ((deskId: string, newId: string) => void) | null, projectsDir?: string }} [opts]
   */
  constructor(deskId, cwd, onChange, { sessionId = deskId, onSession = null, projectsDir = PROJECTS } = {}) {
    this.deskId = deskId;
    this.projects = projectsDir; // ~/.claude/projects or ~/.claude-work/projects
    this.sessionId = sessionId; // changes if the user runs /clear
    this.cwd = cwd;
    this.onChange = onChange;
    this.onSession = onSession; // (deskId, newSessionId) after a /clear
    /** @type {string | null} */
    this.dir = null;
    /** @type {Tail | null} */
    this.tail = null;
    this.main = newAgent('main', 'main');
    /** @type {Map<string, SubWatch>} */
    this.subs = new Map(); // agent id -> { agent, tail, metaMtime }
    /** @type {Map<string | undefined, ToolInput>} */
    this.spawned = new Map(); // Agent tool_use id -> input
    /** @type {Set<string | undefined>} */
    this.results = new Set(); // Agent tool_use ids that got their result
    /** @type {Map<string, number>} */
    this.odd = new Map(); // what was not recognised (unrecognised()) -> how many records
    /** @type {Set<string> | null} */
    this.seenFiles = null;
    /** @type {Map<string, number>} */
    this.newFiles = new Map(); // new log file in the folder -> when first seen (maybe a /clear)
    this.lastScan = 0;
    this.lastLocate = 0;
    this.running = false;
    this.dirty = true;
    /** @type {NodeJS.Timeout | null} */
    this.timer = null;
    this.setRunning(false);
  }

  /** @param {boolean} running */
  setRunning(running) {
    // A session that ends may have run /clear just before: look for the new
    // file now, as there may be no next scan to find it.
    if (this.running && !running) this.checkClear();
    this.running = running;
    if (running && this.main.status === 'idle') {
      setCurrent(this.main, { cat: 'idle', label: 'Waiting for you' }, Date.now());
    }
    clearInterval(this.timer);
    this.timer = setInterval(() => this.poll(), running ? 500 : 4000);
    this.timer.unref?.();
    this.dirty = true;
    this.poll();
  }

  // Session not running: nothing in it can still be working.
  settle() {
    if (this.running) return;
    if (this.main.status !== 'idle') {
      this.main.status = 'idle';
      this.main.pending.clear();
      setCurrent(this.main, { cat: 'idle', label: 'Session stopped' }, Date.now());
      this.dirty = true;
    }
    for (const s of this.subs.values()) {
      if (s.agent.status !== 'done') { finish(s.agent, s.agent.lastAt || Date.now()); this.dirty = true; }
      else s.agent.finished = true; // quiet before → over now
    }
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  locate() {
    if (this.tail) return true;
    const now = Date.now();
    if (now - this.lastLocate < 1500) return false;
    this.lastLocate = now;
    const projects = this.projects;
    const guess = path.join(projects, this.cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    let dir = fs.existsSync(path.join(guess, this.sessionId + '.jsonl')) ? guess : null;
    if (!dir) {
      try {
        dir = fs.readdirSync(projects).map((p) => path.join(projects, p))
          .find((p) => fs.existsSync(path.join(p, this.sessionId + '.jsonl'))) || null;
      } catch { dir = null; }
    }
    if (!dir) return false;
    this.dir = dir;
    this.tail = new Tail(path.join(dir, this.sessionId + '.jsonl'));
    return true;
  }

  // Look for a /clear file now, without the 2 s wait of followClear(): when
  // the session ends, and when the app quits.
  checkClear() {
    try { this.followClear(true); } catch (err) { console.error('[claude-office] agent watcher:', err); }
  }

  // After /clear Claude writes a new file that says it was derived from ours.
  // A file that is already there at the first look is never followed: the
  // desk may have been opened on the older conversation on purpose.
  /** @param {boolean} [force] Look even if the last look was less than 2 s ago. */
  followClear(force = false) {
    const now = Date.now();
    if (!this.dir || (!force && now - this.lastScan < 2000)) return;
    this.lastScan = now;
    let names;
    try { names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.jsonl')); } catch { return; }
    if (!this.seenFiles) { this.seenFiles = new Set(names); return; }
    for (const n of names) {
      if (this.seenFiles.has(n)) continue;
      if (!this.newFiles.has(n)) this.newFiles.set(n, now);
      const head = readHead(path.join(this.dir, n));
      // Only a /clear continues this desk. A fork or a background session
      // also says "derived-from", but the desk's terminal stays on our file.
      const matches = !!head && head.includes('"derived-from"') && head.split('\n').some((l) => {
        if (!l.includes('"derived-from"')) return false;
        try {
          /** @type {TranscriptRecord} */
          const r = JSON.parse(l);
          return r.type === 'derived-from' &&
            (r.sessions || []).some((x) => x.id === this.sessionId && x.via === 'clear');
        } catch { return false; }
      });
      // Still being written? Look again for a little while before giving up on it.
      if (!matches && now - /** @type {number} */ (this.newFiles.get(n)) < 20000) continue;
      this.seenFiles.add(n);
      this.newFiles.delete(n);
      if (matches) {
        this.sessionId = n.replace(/\.jsonl$/, '');
        this.tail = new Tail(path.join(this.dir, n));
        this.main = newAgent('main', 'main');
        this.subs.clear();
        this.spawned.clear();
        this.results.clear();
        this.odd.clear();
        this.dirty = true;
        this.onSession?.(this.deskId, this.sessionId);
      }
    }
  }

  // Count what a read gave that apply() does not recognise. apply() skips
  // the parts it cannot read and goes on with the next block and record.
  /** @param {Tail} tail @param {unknown[]} recs What tail.read() just gave. */
  countOdd(tail, recs) {
    /** @param {string} name */
    const add = (name) => {
      const key = short(name, ODD_NAME);
      this.odd.set(key, (this.odd.get(key) || 0) + 1);
      this.dirty = true;
    };
    for (let i = 0; i < tail.notJson; i++) add('not JSON');
    for (const rec of recs) {
      const odd = unrecognised(rec);
      if (odd !== null) add(odd);
    }
  }

  // poll() calls this once locate() has found the folder.
  pollSubagents() {
    const dir = path.join(/** @type {string} */ (this.dir), this.sessionId, 'subagents');
    let names;
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const n of names) {
      const m = /^agent-(.+)\.jsonl$/.exec(n);
      if (!m) continue;
      let s = this.subs.get(m[1]);
      if (s && s.agent.finished && s.metaMtime) continue; // over for good: stop polling it
      if (!s) {
        let mtime = Date.now();
        try { mtime = fs.statSync(path.join(dir, n)).mtimeMs; } catch { /* just created */ }
        s = { agent: newAgent(m[1], 'sub'), tail: new Tail(path.join(dir, n)), metaMtime: 0, lastWrite: mtime };
        s.agent.status = 'working';
        setCurrent(s.agent, { cat: 'think', label: 'Starting' }, Date.now());
        this.subs.set(m[1], s);
        this.dirty = true;
      }
      const recs = s.tail.read();
      if (recs.length) s.lastWrite = Date.now();
      this.countOdd(s.tail, recs);
      for (const rec of recs) {
        if (rec && rec.type === 'user' && !s.agent.description && rec.parentUuid === null && typeof rec.message?.content === 'string') {
          s.agent.prompt = short(rec.message.content, 140);
        }
        if (apply(s.agent, rec, null)) this.dirty = true;
      }
      const metaFile = path.join(dir, `agent-${m[1]}.meta.json`);
      try {
        const mt = fs.statSync(metaFile).mtimeMs;
        if (mt !== s.metaMtime) {
          s.metaMtime = mt;
          /** @type {import('./types.js').AgentMeta} */
          const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
          s.agent.type = meta.agentType || s.agent.type;
          s.agent.description = meta.description || s.agent.description;
          s.agent.depth = meta.spawnDepth || 1;
          s.agent.toolUseId = meta.toolUseId || null;
          s.agent.background = meta.requestShape === 'background';
          s.agent.metaModel = meta.model || '';
          if (meta.finished) finish(s.agent, s.agent.lastAt || Date.now());
          this.dirty = true;
        }
      } catch { /* no meta yet */ }
      // A foreground agent is over once its caller got the result.
      const a = s.agent;
      if (!a.finished && a.toolUseId && !a.background && this.results.has(a.toolUseId)) {
        finish(a, Date.now());
        this.dirty = true;
      }
      // Killed or crashed (background agents never get "finished" then).
      if (a.status !== 'done' && Date.now() - s.lastWrite > QUIET_MS) {
        finish(a, s.lastWrite, false, 'No activity — stopped?');
        this.dirty = true;
      }
    }
  }

  poll() {
    try {
      if (!this.locate()) { this.emit(); return; }
      this.followClear();
      const tail = /** @type {Tail} */ (this.tail);
      const recs = tail.read();
      this.countOdd(tail, recs);
      for (const rec of recs) if (apply(this.main, rec, this)) this.dirty = true;
      this.pollSubagents();
      this.settle();
      this.emit();
    } catch (err) {
      console.error('[claude-office] agent watcher:', err);
    }
  }

  emit() {
    if (!this.dirty) return;
    this.dirty = false;
    this.onChange(this.deskId, this.snapshot());
  }

  /** @returns {import('./types.js').AgentSnapshot} */
  snapshot() {
    const subs = [...this.subs.values()].map((s) => s.agent);
    const working = subs.filter((a) => a.status !== 'done');
    const done = subs.filter((a) => a.status === 'done')
      .sort((x, y) => (y.endedAt || 0) - (x.endedAt || 0));
    working.sort((x, y) => (x.startedAt || 0) - (y.startedAt || 0));
    return {
      deskId: this.deskId,
      sessionId: this.sessionId,
      found: !!this.tail,
      running: this.running,
      main: publicAgent(this.main),
      subs: [...working, ...done.slice(0, SHOWN_DONE)].map((a) => ({ ...publicAgent(a), prompt: a.prompt || '' })),
      counts: { working: working.length, done: done.length, total: subs.length },
      usage: usageOf(subs),
      unrecognised: {
        count: [...this.odd.values()].reduce((sum, n) => sum + n, 0),
        kinds: [...this.odd.keys()].slice(0, SHOWN_ODD), // already cut (countOdd())
      },
    };
  }
}

// Per agent type, in this conversation: how often it ran and on which models.
// The Workflow tab uses it for "used / not used" on each role.
/** @param {Agent[]} subs */
function usageOf(subs) {
  // A Map, so a type named "constructor" or "__proto__" is a type like any other.
  /** @type {Map<string, import('./types.js').Usage>} */
  const out = new Map();
  for (const a of subs) {
    if (a.type === 'agent') continue; // meta not read yet
    let u = out.get(a.type);
    if (!u) out.set(a.type, u = { count: 0, models: [], lastAt: 0 });
    u.count++;
    const m = a.model || a.metaModel;
    if (m && !u.models.includes(m)) u.models.push(m);
    u.lastAt = Math.max(u.lastAt, a.lastAt || a.startedAt || 0);
  }
  return Object.fromEntries(out); // own keys, also "__proto__"
}

/** @param {string} file @returns {string | null} */
function readHead(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return n ? buf.toString('utf8', 0, n) : null;
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

module.exports = { SessionWatch, describe, apply, newAgent, Tail, unrecognised, typedTexts };
