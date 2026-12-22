// Workflow tab — presets, the main agent's settings and role cards for one desk.
// Everything here turns into launch flags (workflows.js). Each setting says
// whether Claude Code enforces it or only reads it as an instruction.
import { pathParts } from './office-layout.js';

const WF = window.OfficeWorkflows;

/** @typedef {import('../types.js').Workflow} Workflow */
/** @typedef {import('../types.js').Role} Role */

const { esc } = window.OfficeShared;
/** @template T @param {T} o @returns {T} */
const clone = (o) => JSON.parse(JSON.stringify(o));
/** @param {[string, string][]} list @param {string} value */
const options = (list, value) => list.map(([k, label]) =>
  `<option value="${esc(k)}"${k === value ? ' selected' : ''}>${esc(label)}</option>`).join('');

// "claude-opus-5-5" -> "Opus 5.5"
/** @param {string | null | undefined} id */
export function prettyModel(id) {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(String(id || ''));
  if (!m) return String(id || '');
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}`;
}

/** @type {Record<string, [string, string]>} */
const BADGES = {
  enforced: ['Enforced', 'Claude Code applies this; Claude cannot change it.'],
  start: ['Enforced at start', 'Applied when a new conversation starts.'],
  default: ['Default', 'The role starts with this, but Claude may pass another value on a call.'],
  instruction: ['Instruction', 'Text Claude reads. It usually follows it, but nothing forces it.'],
};
/** @param {string} k */
const badge = (k) => `<span class="wf-badge ${k}" title="${esc(BADGES[k][1])}">${esc(BADGES[k][0])}</span>`;

// What decides a workflow's shape, without its name or check command.
/** @param {Workflow} w */
const shape = (w) => JSON.stringify([w.model, w.effort, w.planFirst, w.rounds,
  w.roles.map((r) => [r.key, r.enabled, r.model, r.effort, r.access, r.prompt, r.description])]);

/**
 * @param {HTMLElement} root
 * @param {{
 *   office: import('../types.js').OfficeApi,
 *   deskRules: import('../types.js').DeskRule[],
 *   toast: (msg: string) => void,
 *   getSnap: (id: string | null) => import('../types.js').AgentSnapshot | undefined,
 *   onApply: (id: string, o: { restart: boolean, newConversation: boolean }) => Promise<void>,
 *   onPaste: (id: string, text: string) => void,
 *   onClose: () => void,
 * }} opts
 */
export function createWorkflowView(root, { office, deskRules, toast, getSnap, onApply, onPaste, onClose }) {
  /** @type {string | null} */
  let deskId = null;
  /** @type {import('../types.js').WorkflowInfo | null} */
  let info = null;      // from office.workflow(): saved state of the desk
  // The workflow being edited. null until load() found a desk: typed as set,
  // because every handler below runs on controls that render() drew from a
  // draft (render() itself checks it).
  let draft = /** @type {Workflow} */ (/** @type {unknown} */ (null));
  let rules = '';       // main agent rules (the role text)
  /** @type {string | null} */
  let baseline = null;  // shape of the preset / template the draft came from
  /** @type {boolean | null} */
  let boxTouched = null; // the "Default for new desks" box, once the user clicks it
  let plain = false;    // "Normal Claude": no workflow, only the rules
  let saving = false;
  /** @type {string | null} */
  let tplName = null;   // inline "Save as template" input, when open
  /** @type {Set<string>} */
  const openCards = new Set();

  root.innerHTML = `
    <div class="wf-head">
      <div class="wf-title">Workflow</div>
      <button type="button" class="btn ghost small wf-x" data-act="close" title="Close (Ctrl+Shift+W)">✕</button>
    </div>
    <div class="wf-scroll"></div>
    <div class="wf-foot"></div>`;
  // The elements are in the HTML above.
  const scrollEl = /** @type {HTMLDivElement} */ (root.querySelector('.wf-scroll'));
  const footEl = /** @type {HTMLDivElement} */ (root.querySelector('.wf-foot'));

  const templates = () => info?.templates || [];
  /** @param {string} p */
  const isTemplate = (p) => p.startsWith('template:');

  function presetChoices() {
    /** @type {{ key: string, name: string, template?: import('../types.js').Template }[]} */
    const list = [{ key: 'none', name: 'Normal Claude' }];
    for (const [k, p] of Object.entries(WF.PRESETS)) list.push({ key: k, name: p.name });
    for (const t of templates()) list.push({ key: 'template:' + t.id, name: t.name, template: t });
    return list;
  }

  // Is what is on screen already the folder's default? For Normal Claude that
  // means the folder has no default workflow.
  function isFolderDefault() {
    if (!info) return false;
    if (plain) return !info.projectDefault;
    return !!info.projectDefault && JSON.stringify(info.projectDefault) === JSON.stringify(WF.normalize(draft));
  }
  const boxOn = () => (boxTouched === null ? isFolderDefault() : boxTouched);
  const boxChanged = () => boxTouched !== null && boxTouched !== isFolderDefault();

  /** @param {string} key */
  function pick(key) {
    boxTouched = null;
    plain = key === 'none';
    if (plain) { render(); return; }
    const check = draft?.check || '';
    if (isTemplate(key)) {
      const t = templates().find((x) => 'template:' + x.id === key);
      if (!t) return;
      draft = WF.normalize({ ...clone(t.workflow), preset: key, name: t.name });
      if (!draft.check) draft.check = check;
    } else {
      draft = WF.fromPreset(key, check);
    }
    baseline = shape(draft);
    render();
  }

  // After an edit: if the shape no longer matches its preset, it is a custom team.
  function edited() {
    if (baseline !== null && shape(draft) !== baseline) {
      draft.preset = 'custom';
      draft.name = 'Custom team';
      baseline = null;
    }
    draft = WF.normalize(draft);
    render();
  }

  // ------------------------------------------------------------ render --
  /** @param {Role} r */
  function usageLine(r) {
    const usage = getSnap(deskId)?.usage;
    const u = usage && Object.hasOwn(usage, r.key) ? usage[r.key] : undefined; // a role may be named "constructor"
    if (!info?.started && !u) return '<span class="wf-muted">not used yet</span>';
    if (!u) return '<span class="wf-unused">not used in this conversation</span>';
    const models = u.models.map(prettyModel);
    const want = r.model !== 'inherit' ? r.model : null;
    const off = want && u.models.length && !u.models.every((m) => m.includes(want));
    return `<span class="wf-used">used ×${u.count}</span>` +
      (models.length ? ` · ran on <b class="${off ? 'wf-off' : ''}">${esc(models.join(', '))}</b>` +
        (off ? ' <span class="wf-off" title="Claude chose another model for this call">(not the set model)</span>' : '') : '');
  }

  /** @param {Role} r @param {number} i */
  function roleCard(r, i) {
    const lib = Object.hasOwn(WF.LIBRARY, r.key) ? WF.LIBRARY[r.key] : undefined;
    const access = Object.hasOwn(WF.ACCESS, r.access) ? WF.ACCESS[r.access] : WF.ACCESS.read;
    const open = openCards.has(r.key);
    return `<div class="wf-card${r.enabled ? '' : ' off'}${open ? ' open' : ''}" data-i="${i}">
      <div class="wf-card-row">
        <label class="wf-check" title="Use this role"><input type="checkbox" data-f="enabled"${r.enabled ? ' checked' : ''}></label>
        <button type="button" class="wf-card-name" data-act="toggle-card">${esc(r.label)}${lib?.experimental ? ' <span class="wf-exp">experimental</span>' : ''}</button>
        <select data-f="model" title="Model">${options(WF.ROLE_MODELS, r.model)}</select>
        <select data-f="effort" title="Effort">${options(WF.EFFORTS, r.effort)}</select>
      </div>
      <div class="wf-card-meta">
        <span class="wf-lbl" title="${esc(access.note)}"><span class="wf-access">${esc(access.label)}</span> ${badge('enforced')}</span>
        <span class="wf-lbl">model ${badge('default')}</span>
        <span class="wf-lbl">used when needed ${badge('instruction')}</span>
      </div>
      <div class="wf-usage">${r.enabled ? usageLine(r) : '<span class="wf-muted">off</span>'}</div>
      ${open ? `<div class="wf-card-body">
        <label>Agent name <small>(what the lead calls it)</small>
          <input data-f="key" value="${esc(r.key)}" maxlength="40" ${lib ? 'disabled' : ''}></label>
        <label>When to use it <small>(Claude reads this to decide)</small>
          <input data-f="description" value="${esc(r.description)}" maxlength="400"></label>
        <label>Instructions ${badge('instruction')}
          <textarea data-f="prompt" rows="5" maxlength="8000">${esc(r.prompt)}</textarea></label>
        <label>Access ${badge('enforced')}
          <select data-f="access">${options(Object.entries(WF.ACCESS).map(([k, a]) => [k, `${a.label}: ${a.note}`]), r.access)}</select></label>
        <div class="wf-card-actions"><button type="button" class="btn ghost small danger" data-act="remove-role">Remove role</button></div>
      </div>` : ''}
    </div>`;
  }

  function render() {
    if (!draft) { scrollEl.innerHTML = '<div class="wf-empty">Open a desk to see its workflow.</div>'; footEl.innerHTML = ''; return; }
    const active = info?.workflow;
    const changed = (plain ? !!active : !active || JSON.stringify(WF.normalize(draft)) !== JSON.stringify(active)) ||
      (info?.rules || '') !== rules.trim() || boxChanged();
    const snap = getSnap(deskId);
    const mainModel = snap?.main?.model;
    const steps = WF.steps(draft);
    const weight = WF.weight(draft);
    const hasReviewer = draft.roles.some((r) => r.enabled && r.key === 'reviewer');
    const libLeft = Object.entries(WF.LIBRARY).filter(([k]) => !draft.roles.some((r) => r.key === k));
    const ruleRole = deskRules.find((r) => r.prompt === rules);
    const problems = plain ? [] : WF.problems(draft, rules);

    // The focused control: an input, textarea, select or button. Its caret is
    // read only after checking that it has one.
    const keepFocus = /** @type {HTMLInputElement | null} */ (document.activeElement && root.contains(document.activeElement) ? document.activeElement : null);
    const focusSel = keepFocus && (keepFocus.dataset.f ? `[data-i="${/** @type {HTMLElement | null} */ (keepFocus.closest('[data-i]'))?.dataset.i}"] [data-f="${keepFocus.dataset.f}"]` : keepFocus.id ? '#' + keepFocus.id : null);
    /** @type {[number | null, number | null] | null} */
    const caret = keepFocus && 'selectionStart' in keepFocus ? [keepFocus.selectionStart, keepFocus.selectionEnd] : null;
    const scrollTop = scrollEl.scrollTop;

    scrollEl.innerHTML = `
      <div class="wf-presets">${presetChoices().map((p) =>
        `<button type="button" class="wf-preset${(plain ? p.key === 'none' : draft.preset === p.key) ? ' on' : ''}${p.template ? ' tpl' : ''}" data-preset="${esc(p.key)}"${p.template ? ` title="Your template. Right-click to remove."` : ''}>${esc(p.name)}</button>`).join('')}
      </div>
      <div class="wf-blurb">${esc(plain ? 'Claude as usual. Only the rules below are added: no model, effort, check command or roles are set.'
        : (Object.hasOwn(WF.PRESETS, draft.preset) && WF.PRESETS[draft.preset].blurb) || (isTemplate(draft.preset) ? 'Your saved template.' : 'Your own mix of roles.'))}</div>
      ${plain ? '' : `
      <div class="wf-strip" aria-label="Order of the steps">${steps.map((s, i) =>
        `${i ? '<span class="wf-arrow">→</span>' : ''}<span class="wf-step${s.you ? ' you' : ''}${s.muted ? ' muted' : ''}">${esc(s.label)}${s.rounds ? ` <small>≤${s.rounds}×</small>` : ''}</span>`).join('')}
      </div>

      <section class="wf-sec">
        <div class="wf-sec-head"><span>Check command</span>${badge('instruction')}</div>
        <input id="wf-check" value="${esc(draft.check)}" maxlength="300" placeholder="e.g. npm test, pytest, dotnet test — a command that says pass or fail">
        <div class="wf-hint">The check matters more than the team. Claude runs it after changes and fixes until it passes.</div>
      </section>`}

      <section class="wf-sec">
        <div class="wf-sec-head"><span>Main agent</span><small class="wf-muted">${plain ? 'Claude' : 'the team lead'}</small></div>
        ${plain ? '' : `<div class="wf-grid">
          <label>Model <select id="wf-model">${options(WF.MAIN_MODELS, draft.model)}</select></label>
          <label>Effort <select id="wf-effort">${options(WF.EFFORTS, draft.effort)}</select></label>
          <div class="wf-cell">${draft.model || draft.effort ? badge('enforced') : '<span class="wf-muted">not set</span>'}</div>
        </div>`}
        ${mainModel ? `<div class="wf-usage">last ran on <b>${esc(prettyModel(mainModel))}</b></div>` : ''}
        <div class="wf-sub-head"><span>Rules</span>${badge('instruction')}</div>
        <div class="wf-rolechips">${deskRules.map((r) =>
          `<button type="button" class="role-chip small${ruleRole?.key === r.key ? ' selected' : ''}" data-rule="${esc(r.key)}">${esc(r.label)}</button>`).join('')}
        </div>
        <textarea id="wf-rules" rows="3" maxlength="20000" placeholder="Rules for the main agent, e.g. Ask before changing the database.">${esc(rules)}</textarea>
        ${info?.started ? '<div class="wf-warn">This conversation has started. Claude Code keeps the rules it started with, so new rules apply only in a new conversation (or after compaction).</div>' : ''}
        ${plain ? '' : `<label class="wf-toggle"><input type="checkbox" id="wf-plan"${draft.planFirst ? ' checked' : ''}> Plan first — start in plan mode, you approve the plan ${badge('start')}</label>`}
        ${hasReviewer && !plain ? `<label class="wf-inline">Review rounds <select id="wf-rounds">${options([['1', '1'], ['2', '2'], ['3', '3']], String(draft.rounds))}</select> then ask you ${badge('instruction')}</label>` : ''}
      </section>
      ${plain ? '' : `
      <section class="wf-sec">
        <div class="wf-sec-head"><span>Roles</span><small class="wf-muted">sub-agents the lead can call</small></div>
        ${draft.roles.length ? draft.roles.map(roleCard).join('') : '<div class="wf-muted wf-pad">No roles: one Claude does all the work.</div>'}
        <div class="wf-add">
          <select id="wf-add-role">
            <option value="">+ Add role…</option>
            ${libLeft.map(([k, r]) => `<option value="${esc(k)}">${esc(r.label)}${r.experimental ? ' (experimental)' : ''} — ${esc(r.description)}</option>`).join('')}
            <option value="__empty">Empty role card</option>
          </select>
        </div>
      </section>

      <div class="wf-weight${weight.heavy ? ' heavy' : ''}">Weight: ${esc(weight.text)}</div>`}
      ${problems.map((p) => `<div class="wf-error">${esc(p)}</div>`).join('')}`;

    const folder = pathParts(info?.cwd || '').pop() || info?.cwd || '';
    footEl.innerHTML = `
      <label class="wf-toggle"><input type="checkbox" id="wf-projdef"${boxOn() ? ' checked' : ''}> Default for new desks in <b title="${esc(info?.cwd || '')}">${esc(folder)}</b></label>
      ${tplName !== null
        ? `<div class="wf-row"><input id="wf-tpl-name" value="${esc(tplName)}" maxlength="40" placeholder="Template name"><button type="button" class="btn ghost small" data-act="tpl-save">Save</button><button type="button" class="btn ghost small" data-act="tpl-cancel">Cancel</button></div>`
        : ''}
      <div class="wf-actions">
        ${tplName === null && !plain ? '<button type="button" class="btn ghost small" data-act="tpl-open" title="Save this setup to use in any folder, in both profiles">Save as template</button>' : ''}
        <span class="wf-spacer"></span>
        ${info?.started ? `<button type="button" class="btn ghost small" data-act="apply-new" title="Save, then start a new conversation on this desk so the new rules apply. The old one stays saved.">Apply in new conversation</button>` : ''}
        <button type="button" class="btn primary small" data-act="apply"${problems.length || saving || !changed ? ' disabled' : ''}>${!changed ? 'Applied' : info?.running ? 'Apply and restart' : 'Apply'}</button>
      </div>
      ${info?.started ? `<div class="wf-foot-note">${plain ? '' : 'Model, effort and roles apply after the restart. '}<button type="button" class="link" data-act="paste" title="Puts the rules into Claude's prompt box. You press Enter.">Paste rules as a message now</button></div>` : ''}`;

    scrollEl.scrollTop = scrollTop;
    if (focusSel) {
      /** @type {HTMLInputElement | null} */
      const el = root.querySelector(focusSel);
      if (el) { el.focus(); if (caret && 'setSelectionRange' in el) try { el.setSelectionRange(...caret); } catch { /* select */ } }
    }
  }

  // ------------------------------------------------------------ events --
  // An event's target here is an element (in the change and input handlers:
  // an input, textarea or select).
  root.addEventListener('click', async (e) => {
    /** @type {HTMLElement | null} */
    const t = /** @type {Element} */ (e.target).closest('[data-preset],[data-rule],[data-act]');
    if (!t) return;
    if (t.dataset.preset) { pick(t.dataset.preset); return; }
    if (t.dataset.rule) {
      const r = deskRules.find((x) => x.key === t.dataset.rule);
      rules = r ? r.prompt : '';
      render();
      return;
    }
    const act = t.dataset.act;
    /** @type {HTMLElement | null} */
    const card = t.closest('[data-i]');
    const i = card ? Number(card.dataset.i) : -1;
    if (act === 'close') onClose();
    else if (act === 'toggle-card' && i >= 0) {
      const k = draft.roles[i].key;
      if (openCards.has(k)) openCards.delete(k); else openCards.add(k);
      render();
    } else if (act === 'remove-role' && i >= 0) {
      openCards.delete(draft.roles[i].key);
      draft.roles.splice(i, 1);
      edited();
    } else if (act === 'tpl-open') { tplName = draft.preset === 'custom' ? '' : draft.name; render(); /** @type {HTMLInputElement | null} */ (root.querySelector('#wf-tpl-name'))?.focus(); }
    else if (act === 'tpl-cancel') { tplName = null; render(); }
    else if (act === 'tpl-save') saveTemplate();
    else if (act === 'apply') apply(false);
    else if (act === 'apply-new') apply(true);
    else if (act === 'paste') {
      const text = [rules, plain ? '' : WF.leadText(draft)].filter(Boolean).join('\n\n');
      if (text) onPaste(/** @type {string} */ (deskId), text); else toast('There are no rules to paste.');
    }
  });

  // Right-click a template to remove it (two clicks, like "Free desk").
  /** @type {string | null} */
  let armedTpl = null;
  root.addEventListener('contextmenu', async (e) => {
    /** @type {HTMLElement | null} */
    const b = /** @type {Element} */ (e.target).closest('.wf-preset.tpl');
    if (!b) return;
    e.preventDefault();
    const id = /** @type {string} */ (b.dataset.preset).slice('template:'.length); // every preset button has one
    if (armedTpl !== id) {
      armedTpl = id;
      toast('Right-click the template again to remove it.');
      setTimeout(() => { if (armedTpl === id) armedTpl = null; }, 3000);
      return;
    }
    armedTpl = null;
    const res = await office.removeTemplate(id);
    if (info) info.templates = res.templates;
    toast('Template removed.');
    render();
  });

  root.addEventListener('input', (e) => {
    const el = /** @type {HTMLInputElement} */ (e.target);
    if (el.id === 'wf-check') { draft.check = el.value; renderSoon(); return; }
    if (el.id === 'wf-rules') { rules = el.value; renderSoon(); return; }
    if (el.id === 'wf-tpl-name') { tplName = el.value; return; }
    /** @type {HTMLElement | null} */
    const card = el.closest('[data-i]');
    if (card && el.matches('input[type=text], input:not([type]), textarea')) {
      const r = draft.roles[Number(card.dataset.i)];
      if (el.dataset.f === 'description' || el.dataset.f === 'prompt') r[el.dataset.f] = el.value;
    }
  });

  /** @type {ReturnType<typeof setTimeout> | null} */
  let renderTimer = null;
  function renderSoon() { clearTimeout(renderTimer); renderTimer = setTimeout(render, 250); }

  root.addEventListener('change', (e) => {
    const el = /** @type {HTMLInputElement} */ (e.target);
    if (el.id === 'wf-model') { draft.model = el.value; edited(); return; }
    if (el.id === 'wf-effort') { draft.effort = el.value; edited(); return; }
    if (el.id === 'wf-plan') { draft.planFirst = el.checked; edited(); return; }
    if (el.id === 'wf-rounds') { draft.rounds = Number(el.value); edited(); return; }
    if (el.id === 'wf-projdef') { boxTouched = el.checked; render(); return; }
    if (el.id === 'wf-add-role') {
      const k = el.value;
      if (!k) return;
      if (k === '__empty') {
        let n = 1;
        while (draft.roles.some((r) => r.key === `role-${n}`)) n++;
        draft.roles.push({ key: `role-${n}`, label: `Role ${n}`, enabled: true, model: 'inherit', effort: '', access: 'read', description: 'Describe when the lead should use this role.', prompt: '' });
        openCards.add(`role-${n}`);
      } else if (Object.hasOwn(WF.LIBRARY, k)) {
        const lib = WF.LIBRARY[k];
        draft.roles.push({ key: k, ...clone(lib), enabled: true });
      }
      edited();
      return;
    }
    /** @type {HTMLElement | null} */
    const card = el.closest('[data-i]');
    if (!card) return;
    const r = draft.roles[Number(card.dataset.i)];
    const f = el.dataset.f;
    if (f === 'enabled') r.enabled = el.checked;
    // The selects offer only valid values (and edited() normalizes them).
    else if (f === 'model' || f === 'effort' || f === 'access') r[f] = /** @type {import('../types.js').AccessKey} */ (el.value);
    else if (f === 'key') {
      const k = WF.slug(el.value);
      if (k && /^[a-z]/.test(k) && !draft.roles.some((x, j) => x.key === k && x !== r)) {
        openCards.delete(r.key); openCards.add(k);
        r.key = k; r.label = el.value.trim().slice(0, 40) || k;
      } else toast('Use a name that starts with a letter and is not used by another role.');
    } else if (f === 'description' || f === 'prompt') r[f] = el.value;
    edited();
  });

  root.addEventListener('keydown', (e) => {
    if (/** @type {Element} */ (e.target).id === 'wf-tpl-name' && e.key === 'Enter') { e.preventDefault(); saveTemplate(); }
    if (/** @type {Element} */ (e.target).id === 'wf-tpl-name' && e.key === 'Escape') { e.stopPropagation(); tplName = null; render(); }
  });

  async function saveTemplate() {
    const name = (tplName || '').trim();
    if (!name) { toast('Give the template a name.'); return; }
    const res = await office.saveTemplate(name, draft);
    if (!res.ok) { toast(res.error); return; }
    /** @type {import('../types.js').WorkflowInfo} */ (info).templates = res.templates; // loaded: the tab shows a desk
    const t = res.templates.find((x) => x.name.toLowerCase() === name.toLowerCase());
    tplName = null;
    if (t) { draft.preset = 'template:' + t.id; draft.name = t.name; baseline = shape(draft); }
    toast(`Saved template “${name}”. It is shared by both profiles.`);
    render();
  }

  // Runs from the tab's own buttons, so a desk is loaded (deskId is set).
  // Works on the desk it started for: the user may open another desk while it
  // waits, and then deskId names that one.
  /** @param {boolean} newConversation */
  async function apply(newConversation) {
    if (saving) return;
    const id = /** @type {string} */ (deskId);
    saving = true;
    try {
      const res = await office.applyWorkflow(id, {
        workflow: plain ? null : draft, rules, newConversation,
        // Only when the box changed: applying a desk must not clear the folder's default.
        projectDefault: boxChanged() ? /** @type {boolean} */ (boxTouched) : undefined, // changed: not null
      });
      if (!res.ok) { toast(res.error); return; }
      const wasRunning = (await reload(id))?.running;
      await onApply(id, { restart: wasRunning || newConversation, newConversation });
      await reload(id);
    } finally { saving = false; render(); }
  }

  // A desk's saved state, drawn only if the tab still shows that desk.
  /** @param {string} id */
  async function reload(id) {
    const got = await office.workflow(id);
    if (id === deskId) use(got, false, true);
    return got;
  }

  /** @param {string | null} id @param {{ keepDraft?: boolean }} [opts] */
  async function load(id, { keepDraft = false } = {}) {
    const same = id === deskId;
    deskId = id;
    const got = id ? await office.workflow(id) : null;
    // Another desk was opened while this one was read: its own load draws the tab.
    if (id !== deskId) return;
    use(got, keepDraft, same);
  }

  /** @param {import('../types.js').WorkflowInfo | null} got @param {boolean} keepDraft @param {boolean} same */
  function use(got, keepDraft, same) {
    info = got;
    if (!info) { draft = /** @type {Workflow} */ (/** @type {unknown} */ (null)); render(); return; } // see draft above
    if (!(keepDraft && same && draft)) {
      draft = info.workflow ? clone(info.workflow) : (info.projectDefault ? clone(info.projectDefault) : WF.fromPreset(WF.DEFAULT_PRESET));
      rules = info.rules || '';
      const base = Object.hasOwn(WF.PRESETS, draft.preset) ? WF.fromPreset(draft.preset) : null;
      const tpl = isTemplate(draft.preset) && templates().find((t) => 'template:' + t.id === draft.preset);
      baseline = base ? shape(base) : tpl ? shape(WF.normalize(tpl.workflow)) : null;
      plain = !info.workflow; // a desk with no workflow is Normal Claude
      boxTouched = null;
      tplName = null;
      if (!same) openCards.clear();
    }
    render();
  }

  return {
    /** @param {string} id */
    show: (id) => load(id),
    // New agent data: refresh "used / not used" without losing edits.
    refresh() { if (deskId && draft && !root.contains(document.activeElement)) render(); },
    get deskId() { return deskId; },
  };
}
