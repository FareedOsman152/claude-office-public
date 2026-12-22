// Terminals: one xterm per session, kept alive while the app runs (also the
// sessions of the profile you are not looking at). Keyed by desk id.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { ui, outputSeen, sessionStarted, inputSent } from './ui-state.js';

/**
 * An element of index.html by id, typed as PageElements (types.js) says.
 * @template {keyof import('../types.js').PageElements} K
 * @param {K} id
 * @returns {import('../types.js').PageElements[K]}
 */
const $ = (id) => /** @type {import('../types.js').PageElements[K]} */ (document.getElementById(id));

/**
 * One session's terminal.
 * @typedef {{ term: Terminal, fit: FitAddon, el: HTMLDivElement, id: string, exited: boolean }} Term
 */

// Registers the office.onData / office.onExit listeners.
/**
 * @param {{
 *   office: import('../types.js').OfficeApi,
 *   toast: (msg: string) => void,
 *   desks: import('../types.js').DeskView[],
 * }} opts
 */
export function createTerminals({ office, toast, desks }) {
  /** @type {Map<string, Term>} */
  const terms = new Map(); // desk id -> { term, fit, el, slot, exited }
  const THEME = {
    background: '#1a1816', foreground: '#ece4d8', cursor: '#d97757', cursorAccent: '#1a1816',
    selectionBackground: '#5a4f45',
    black: '#3a3531', red: '#e0806a', green: '#9cbf8f', yellow: '#e2bd72', blue: '#8fb0cf',
    magenta: '#c29dc8', cyan: '#86bdb8', white: '#e6ddd0',
    brightBlack: '#6f665c', brightRed: '#f0957f', brightGreen: '#b1d3a4', brightYellow: '#f0cf8a',
    brightBlue: '#a6c4e0', brightMagenta: '#d3b2d8', brightCyan: '#9fd1cc', brightWhite: '#faf5ec',
  };

  /** @param {import('../types.js').PublicDesk} desk @returns {Term} */
  function getTerm(desk) {
    let t = terms.get(desk.id);
    if (t) return t;
    const el = document.createElement('div');
    el.className = 'term';
    el.hidden = true;
    $('terms').appendChild(el);
    const term = new Terminal({
      // The first one the system has: Linux, then macOS (Menlo), then Windows.
      fontFamily: '"JetBrainsMono Nerd Font Mono", "Ubuntu Mono", "DejaVu Sans Mono", Menlo, "Cascadia Mono", Consolas, monospace',
      fontSize: 14, lineHeight: 1.15, cursorBlink: true, allowProposedApi: true,
      scrollback: 8000, theme: THEME, macOptionIsMeta: true,
      // On ConPTY only (Windows): elsewhere the options stay without it.
      ...(ui.windowsPty ? { windowsPty: ui.windowsPty } : {}),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_e, url) => office.openExternal(url)));
    term.open(el);
    t = { term, fit, el, id: desk.id, exited: false };
    terms.set(desk.id, t);

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && e.shiftKey && k === 'c') {
        const sel = term.getSelection();
        if (sel) navigator.clipboard.writeText(sel);
        return false;
      }
      if (e.ctrlKey && e.shiftKey && k === 'v') {
        navigator.clipboard.readText().then((txt) => txt && term.paste(txt));
        return false;
      }
      if (e.ctrlKey && e.shiftKey && 'onaspw'.includes(k)) return false; // handled globally
      return true;
    });
    term.onData((data) => {
      if (t.exited) {
        if (data === '\r') resume(t);
        return;
      }
      inputSent(ui.activity.get(desk.id), data);
      office.input(desk.id, data);
    });
    term.onResize(({ cols, rows }) => office.resize(desk.id, cols, rows));
    term.onBell(() => { if (ui.currentSlot === null || desks[ui.currentSlot].data?.id !== desk.id) ui.attention.add(desk.id); });
    return t;
  }

  /** @param {string} id */
  function disposeTerm(id) {
    const t = terms.get(id);
    if (!t) return;
    t.term.dispose();
    t.el.remove();
    terms.delete(id);
    ui.activity.delete(id);
    ui.attention.delete(id);
  }

  /** @param {string} id */
  function slotOf(id) {
    const i = desks.findIndex((d) => d.data?.id === id);
    return i === -1 ? null : i;
  }

  /** @param {Term} t */
  async function resume(t) {
    t.exited = false;
    t.term.write('\r\n\x1b[38;2;185;174;159m— resuming —\x1b[0m\r\n');
    ui.activity.set(t.id, sessionStarted(ui.activity.get(t.id), performance.now())); // no prompt yet
    const res = await office.start(t.id, t.term.cols, t.term.rows);
    if (!res.ok) failStart(t, res.error);
  }

  /** @param {Term} t @param {string} error */
  function failStart(t, error) {
    t.exited = true;
    t.term.write(`\r\n\x1b[38;2;240;149;127m${error}\x1b[0m\r\n`);
    toast(error);
  }

  office.onData((id, data) => {
    const t = terms.get(id);
    if (t) t.term.write(data);
    ui.activity.set(id, outputSeen(ui.activity.get(id), performance.now()));
  });

  office.onExit((id, code, stopped) => {
    const t = terms.get(id);
    if (stopped || !t) return; // also when it is in the other profile
    t.exited = true;
    t.term.write('\r\n\x1b[38;2;185;174;159m— Session stopped. Press Enter to resume it. —\x1b[0m\r\n');
  });

  return { terms, getTerm, disposeTerm, slotOf, failStart };
}
