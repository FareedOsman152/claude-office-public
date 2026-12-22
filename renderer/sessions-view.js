// Projects sidebar — every Claude Code session on this machine, grouped by
// project folder (like Claude Code desktop). Click a session to open it on a desk.
import { MARKS } from './marks.js';

const { esc, ago, tildify } = window.OfficeShared;
const SHOWN = 8;            // sessions per project before "Show more"
const LIVE_MS = 2 * 60e3;   // written to in the last 2 min = probably open somewhere else

const ICON = {
  chevron: '<svg viewBox="0 0 24 24" class="dr-chev"><path d="m9 6 6 6-6 6"/></svg>',
  folder: '<svg viewBox="0 0 24 24" class="dr-folder"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
};

/** @typedef {import('../types.js').ProjectRow} ProjectRow */
/** @typedef {import('../types.js').SessionRow} SessionRow */

/**
 * @param {HTMLElement} el
 * @param {{
 *   home: string,
 *   onOpen: (s: SessionRow, p: ProjectRow) => void,
 *   onNew: (p: ProjectRow) => void,
 *   toast: (msg: string) => void,
 * }} opts
 */
export function createSessionsView(el, { home, onOpen, onNew, toast }) {
  el.innerHTML = `
    <div class="dr-head">
      <div class="dr-title">Projects</div>
      <button class="btn ghost small dr-close" title="Close (Esc)">✕</button>
    </div>
    <div class="dr-profile"><div class="profile-switch" role="group" aria-label="Claude profile"></div></div>
    <div class="dr-search-wrap"><input class="dr-search" placeholder="Search sessions and folders…" spellcheck="false" /></div>
    <div class="dr-list"></div>
    <div class="dr-foot">Sessions from <code class="dr-src"></code> · click one to open it on a desk</div>`;
  // The elements are in the HTML above.
  const list = /** @type {HTMLDivElement} */ (el.querySelector('.dr-list'));
  const search = /** @type {HTMLInputElement} */ (el.querySelector('.dr-search'));
  /** @type {ProjectRow[]} */
  let projects = [];
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  /** @type {string | null} */
  let armed = null; // session id waiting for a confirming second click
  /** @type {Set<string>} */
  const showAll = new Set();
  /** @type {Set<string> | null} */
  let openSet = null;
  let openKey = 'drOpen'; // which folders are open is remembered per profile
  let asked = 0;          // newest refresh; slower answers (other profile) are dropped

  /** @param {string} p */
  const tidyPath = (p) => {
    if (/\/\.config\/Claude\/scratch-workspaces\//.test(p)) return 'Claude desktop scratch folder';
    return tildify(p, home);
  };

  function render() {
    const q = search.value.trim().toLowerCase();
    if (!openSet) openSet = new Set(projects.slice(0, 3).map((p) => p.cwd));
    const html = [];
    for (const p of projects) {
      const matchFolder = q && p.cwd.toLowerCase().includes(q);
      const sessions = q && !matchFolder ? p.sessions.filter((s) => s.title.toLowerCase().includes(q)) : p.sessions;
      if (q && !sessions.length) continue;
      const open = q ? true : openSet.has(p.cwd);
      const all = q || showAll.has(p.cwd);
      const shown = all ? sessions : sessions.slice(0, SHOWN);
      const running = p.sessions.some((s) => s.running);
      html.push(`
        <div class="dr-proj${open ? ' open' : ''}${p.exists ? '' : ' missing'}" data-cwd="${esc(p.cwd)}">
          <div class="dr-proj-head" title="${esc(p.cwd)}${p.exists ? '' : '\n(folder no longer exists)'}">
            ${ICON.chevron}${ICON.folder}
            <span class="dr-proj-name"><bdi>${esc(p.cwd === home ? 'Home' : p.name)}</bdi></span>
            ${running ? '<span class="dr-run-dot" title="A session here is running"></span>' : ''}
            <span class="dr-count">${p.sessions.length}</span>
            ${p.exists ? `<button class="dr-add" title="New session in this folder">${ICON.plus}</button>` : ''}
          </div>
          ${p.cwd === home ? "" : `<div class="dr-proj-path">${esc(tidyPath(p.cwd))}</div>`}
          ${open ? `<div class="dr-sessions">${shown.map((s) => row(s)).join('')}
            ${!all && sessions.length > SHOWN ? `<button class="dr-more">Show ${sessions.length - SHOWN} more</button>` : ''}</div>` : ''}
        </div>`);
    }
    if (!html.length) html.push(`<div class="dr-empty">${q ? 'No sessions match.' : 'No Claude sessions found yet.'}</div>`);
    const scroll = list.scrollTop;
    list.innerHTML = html.join('');
    list.scrollTop = scroll;
  }

  /** @param {SessionRow} s */
  function row(s) {
    const live = !s.running && Date.now() - s.lastAt < LIVE_MS;
    const where = s.slot !== null ? `On desk ${s.slot + 1}${s.running ? ' · running' : ''}` : live ? 'Active elsewhere (changed in the last 2 min)' : 'Click to open on a desk';
    return `
      <div class="dr-sess${s.slot !== null ? ' on-desk' : ''}${s.running ? ' running' : ''}${live ? ' live' : ''}${armed === s.id ? ' armed' : ''}"
           data-id="${esc(s.id)}" title="${esc(s.title)}\n${where}">
        <span class="dr-dot"${s.color ? ` style="background:${esc(s.color)}"` : ''}></span>
        ${s.starred ? `<span class="dr-star" title="Important">${MARKS.star.icon}</span>` : ''}
        <span class="dr-stitle"><bdi>${esc(s.title)}</bdi></span>
        ${live ? '<span class="dr-live">live</span>' : ''}
        ${s.slot !== null ? `<span class="dr-desk">${s.slot + 1}</span>` : ''}
        <span class="dr-time">${armed === s.id ? 'open?' : ago(s.lastAt)}</span>
      </div>`;
  }

  // A click's target is an element. openSet is set: render() made the rows.
  list.addEventListener('click', (e) => {
    /** @type {HTMLElement | null} */
    const proj = /** @type {Element} */ (e.target).closest('.dr-proj');
    if (!proj) return;
    const p = projects.find((x) => x.cwd === proj.dataset.cwd);
    if (!p) return;
    if (/** @type {Element} */ (e.target).closest('.dr-add')) { onNew(p); return; }
    if (/** @type {Element} */ (e.target).closest('.dr-more')) { showAll.add(p.cwd); render(); return; }
    if (/** @type {Element} */ (e.target).closest('.dr-proj-head')) {
      if (/** @type {Set<string>} */ (openSet).has(p.cwd)) /** @type {Set<string>} */ (openSet).delete(p.cwd); else /** @type {Set<string>} */ (openSet).add(p.cwd);
      localStorage.setItem(openKey, JSON.stringify([.../** @type {Set<string>} */ (openSet)]));
      render();
      return;
    }
    /** @type {HTMLElement | null} */
    const r = /** @type {Element} */ (e.target).closest('.dr-sess');
    if (!r) return;
    const s = p.sessions.find((x) => x.id === r.dataset.id);
    if (!s) return;
    if (!p.exists) { toast(`The folder ${p.cwd} no longer exists, so this session can't be resumed.`); return; }
    const live = !s.running && s.slot === null && Date.now() - s.lastAt < LIVE_MS;
    if (live && armed !== s.id) {
      armed = s.id;
      toast('This session changed in the last 2 minutes — it may be open in another terminal. Click again to open it anyway.');
      render();
      setTimeout(() => { if (armed === s.id) { armed = null; render(); } }, 4000);
      return;
    }
    armed = null;
    onOpen(s, p);
  });
  search.addEventListener('input', render);
  /** @type {HTMLButtonElement} */ (el.querySelector('.dr-close')).addEventListener('click', () => api.close());

  async function refresh() {
    const n = ++asked;
    /** @type {ProjectRow[]} */
    let res;
    try { res = await window.office.projects(); } catch { res = []; }
    if (n !== asked) return;
    projects = res;
    render();
  }

  const api = {
    get isOpen() { return !el.hidden; },
    open() {
      el.hidden = false;
      document.body.classList.add('drawer-open');
      refresh();
      clearInterval(timer);
      timer = setInterval(refresh, 4000);
      setTimeout(() => search.focus(), 30);
    },
    close() {
      el.hidden = true;
      document.body.classList.remove('drawer-open');
      clearInterval(timer);
      timer = null;
    },
    toggle() { if (api.isOpen) api.close(); else api.open(); },
    refresh() { if (api.isOpen) refresh(); },
    // Show another profile's sessions ({ key, dir }).
    /** @param {import('../types.js').ProfileSummary} p */
    setProfile(p) {
      asked++;
      projects = [];
      armed = null;
      showAll.clear();
      search.value = '';
      openKey = p.key === 'personal' ? 'drOpen' : `drOpen.${p.key}`;
      try {
        /** @type {unknown} */
        const saved = JSON.parse(localStorage.getItem(openKey) || 'null');
        openSet = Array.isArray(saved) ? new Set(saved) : null; // null → open the 3 newest projects
      } catch { openSet = null; }
      /** @type {HTMLElement} */ (el.querySelector('.dr-src')).textContent = `${p.dir}/projects`;
      list.innerHTML = '';
      api.refresh();
    },
  };
  return api;
}
