#!/usr/bin/env node
// Fake `claude`: writes a session log like Claude Code does, with sub-agents.
const fs = require('fs'), path = require('path'), os = require('os');
// FAKE_CLAUDE_ARGS=<file>: append the arguments of each launch (one JSON line), for tests.
if (process.env.FAKE_CLAUDE_ARGS) fs.appendFileSync(process.env.FAKE_CLAUDE_ARGS, JSON.stringify(process.argv.slice(2)) + '\n');
const flag = process.argv.findIndex((a) => a === '--session-id' || a === '--resume');
const id = flag !== -1 ? process.argv[flag + 1] : require('crypto').randomUUID();
const dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
const sub = path.join(dir, id, 'subagents');
fs.mkdirSync(sub, { recursive: true });
const main = path.join(dir, id + '.jsonl');
const ts = () => new Date().toISOString();
/** @param {string} f @param {object} o */
const w = (f, o) => fs.appendFileSync(f, JSON.stringify({ timestamp: ts(), cwd: process.cwd(), ...o }) + '\n');
/** @param {string} name @param {object} input @param {string} idd */
const tu = (name, input, idd, model = 'claude-opus-5-5') => ({ type: 'assistant', message: { model, content: [{ type: 'tool_use', id: idd, name, input }], stop_reason: 'tool_use' } });
/** @param {string} idd */
const tr = (idd) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: idd, content: 'ok' }] } });
let n = 0;
/** @type {[number, () => void][]} */
const steps = [];
/** @param {number} ms @param {() => void} fn */
const at = (ms, fn) => steps.push([ms, fn]);
console.log('\x1b[38;2;217;119;87m✻ Fake Claude\x1b[0m  (test session ' + id.slice(0, 8) + ')\r');
at(300, () => w(main, { type: 'user', message: { content: 'refactor the order module and check the docs' } }));
at(900, () => w(main, { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '' }] } }));
at(1800, () => w(main, tu('Read', { file_path: '/home/f/Projects/shop/Order.cs' }, 'm1')));
at(2400, () => w(main, tr('m1')));
const agents = [['a1', 'Explore', 'Find order usages', 'claude-haiku-5-5'], ['a2', 'web-fetch', 'Read EF Core docs page', 'claude-sonnet-5-5'],
  ['a3', 'general-purpose', 'Write unit tests', 'claude-opus-5-5'], ['a4', 'reviewer', 'Review the diff', 'claude-sonnet-5-5']];
at(3000, () => agents.forEach(([a, type, desc, model], i) => {
  w(main, tu('Agent', { description: desc, subagent_type: type }, 'T' + a));
  fs.writeFileSync(path.join(sub, `agent-${a}.meta.json`), JSON.stringify({ agentType: type, description: desc, model, toolUseId: 'T' + a, spawnDepth: 1, requestShape: 'foreground' }));
  w(path.join(sub, `agent-${a}.jsonl`), { type: 'user', parentUuid: null, message: { content: desc } });
}));
at(3800, () => w(path.join(sub, 'agent-a1.jsonl'), tu('Grep', { pattern: 'OrderService' }, 's1')));
at(4200, () => w(path.join(sub, 'agent-a2.jsonl'), tu('WebFetch', { url: 'https://learn.microsoft.com/ef/core/' }, 's2')));
at(4600, () => w(path.join(sub, 'agent-a3.jsonl'), tu('Bash', { command: 'dotnet test', description: 'Run the test suite' }, 's3')));
at(5000, () => w(path.join(sub, 'agent-a4.jsonl'), tu('Read', { file_path: '/tmp/review.diff' }, 's6', 'claude-sonnet-5-5')));
at(7000, () => { w(path.join(sub, 'agent-a2.jsonl'), tr('s2')); w(path.join(sub, 'agent-a2.jsonl'), tu('SubagentHandback', { message: 'done' }, 's4')); w(main, tr('Ta2')); });
at(8000, () => { w(path.join(sub, 'agent-a1.jsonl'), tr('s1')); w(path.join(sub, 'agent-a1.jsonl'), tu('Read', { file_path: '/home/f/Projects/shop/OrderService.cs' }, 's5')); });
setInterval(() => process.stdout.write(`\r\x1b[2m working… ${++n}s\x1b[0m`), 1000);
const t0 = Date.now();
for (const [ms, fn] of steps) setTimeout(fn, ms);
process.stdin.on('data', () => {});
