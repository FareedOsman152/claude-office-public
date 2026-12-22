// A large transcript, made at run time (too big to commit). Deterministic:
// the same arguments always give the same bytes.
//
// Every line is exactly `lineBytes` long (newline included), so a test can
// work out which lines fall inside a byte window. Line 0 is the first user
// prompt; then pairs of a Read tool call and its result; the last line is a
// reply that ends the turn.
const T0 = Date.parse('2026-12-01T10:00:00.000Z');

function recordFor(i, count) {
  const timestamp = new Date(T0 + i * 1000).toISOString();
  const base = { parentUuid: null, isSidechain: false, cwd: '/work/big', sessionId: 'big-session', timestamp };
  if (i === 0) return { ...base, type: 'user', message: { role: 'user', content: 'FIRST PROMPT: only in the head of the file' } };
  if (i === count - 1) {
    return { ...base, type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'All files read.' }], stop_reason: 'end_turn' } };
  }
  const id = `toolu_${Math.ceil(i / 2)}`;
  if (i % 2 === 1) {
    return { ...base, type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: `/work/big/file-${id}.js` } }], stop_reason: 'tool_use' } };
  }
  return { ...base, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } };
}

// { text, lines: [{ offset, rec }] } with `count` lines of `lineBytes` bytes each.
function bigTranscript(count, lineBytes = 1000) {
  const parts = [];
  const lines = [];
  for (let i = 0; i < count; i++) {
    const rec = { ...recordFor(i, count), pad: '' };
    const need = lineBytes - 1 - Buffer.byteLength(JSON.stringify(rec));
    if (need < 0) throw new Error(`lineBytes ${lineBytes} is too small for line ${i}`);
    rec.pad = 'x'.repeat(need);
    const s = JSON.stringify(rec) + '\n';
    if (Buffer.byteLength(s) !== lineBytes) throw new Error('line length mismatch');
    parts.push(s);
    lines.push({ offset: i * lineBytes, rec });
  }
  return { text: parts.join(''), lines };
}

module.exports = { bigTranscript };
