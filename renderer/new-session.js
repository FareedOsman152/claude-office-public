// The New session window: name, role, workflow and folder of a new desk.
import { ui, activeProfile } from './ui-state.js';
import { MARKS, MARK_KEYS } from './marks.js';

/**
 * An element of index.html by id, typed as PageElements (types.js) says.
 * @template {keyof import('../types.js').PageElements} K
 * @param {K} id
 * @returns {import('../types.js').PageElements[K]}
 */
const $ = (id) => /** @type {import('../types.js').PageElements[K]} */ (document.getElementById(id));
const { esc, tildify, untildify } = window.OfficeShared;

// Adds the window's listeners. Boot passes the desk rules (the role chips)
// with setDeskRules(). The templates come with each folder's default
// (fillWorkflowPicker()).
/**
 * @param {{
 *   office: import('../types.js').OfficeApi,
 *   toast: (msg: string) => void,
 *   closePanel: () => void,
 *   openDeskById: (id: string) => void,
 * }} opts
 */
export function createNewSession({ office, toast, closePanel, openDeskById }) {
  /** @type {import('../types.js').DeskRule[]} */
  let deskRules = [];
  let chosenRole = 'assistant';
  /** @type {number | null} */
  let targetSlot = null;

  function renderDeskRules() {
    const box = $('f-roles');
    box.innerHTML = '';
    for (const r of [...deskRules, { key: 'custom', label: 'Custom…' }]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'role-chip' + (r.key === chosenRole ? ' selected' : '');
      b.textContent = r.label;
      b.onclick = () => { chosenRole = r.key; renderDeskRules(); $('custom-fields').hidden = chosenRole !== 'custom'; };
      box.appendChild(b);
    }
  }

  /** @param {number | null} [slot] @param {string | null} [cwd] */
  async function openNewDialog(slot = null, cwd = null) {
    if (ui.currentSlot !== null) closePanel();
    targetSlot = slot;
    const { slot: s, replaces } = await office.previewDesk(slot);
    const note = $('seat-note');
    if (replaces) {
      const marked = MARK_KEYS.some((key) => MARKS[key].has(replaces)); // only when every desk is
      note.className = 'seat-note warn';
      note.innerHTML = `All desks are busy. <b>Desk ${s + 1}</b> — “${esc(replaces.name)}”, the oldest session${marked ? '; all of them are pinned or important' : ' that is not pinned or important'} — will be freed for the newcomer. ` +
        `Its conversation stays saved (<code>${esc(/** @type {import('../types.js').ProfileSummary} */ (activeProfile()).cmd)} --resume</code>).`; // known since init()
    } else {
      note.className = 'seat-note';
      note.innerHTML = `They'll sit at <b>desk ${s + 1}</b>.`;
    }
    $('form-error').hidden = true;
    $('f-name').value = '';
    chosenRole = 'assistant';
    renderDeskRules();
    $('custom-fields').hidden = true;
    if (cwd) $('f-cwd').value = tildify(cwd, ui.homeDir) || '~';
    $('f-check').value = '';
    wfChoice = null;
    fillWorkflowPicker();
    $('modal').hidden = false;
    setTimeout(() => $('f-name').focus(), 30);
  }
  function closeNewDialog() { $('modal').hidden = true; }

  $('btn-new').addEventListener('click', () => openNewDialog());
  $('btn-cancel').addEventListener('click', closeNewDialog);
  $('modal').addEventListener('mousedown', (e) => { if (e.target === $('modal')) closeNewDialog(); });
  $('btn-browse').addEventListener('click', async () => {
    const dir = await office.pickFolder(untildify($('f-cwd').value, ui.homeDir));
    if (dir) { $('f-cwd').value = tildify(dir, ui.homeDir); fillWorkflowPicker(); }
  });
  $('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await office.newSession({
      name: $('f-name').value,
      role: chosenRole,
      customLabel: $('f-custom-label').value,
      customPrompt: $('f-custom-prompt').value,
      cwd: $('f-cwd').value.trim() || '~',
      slot: targetSlot,
      workflow: $('f-workflow').value,
      check: $('f-check').value,
    });
    if (!res.ok) {
      $('form-error').textContent = res.error;
      $('form-error').hidden = false;
      return;
    }
    closeNewDialog();
    ui.recentDirs.unshift($('f-cwd').value);
    if (res.evicted) toast(`“${res.evicted.name}” handed desk ${res.slot + 1} to the newcomer.`);
    setTimeout(() => openDeskById(res.id), 350);
  });

  // The workflow picker in the New session window. The folder's default is
  // chosen first when there is one, else Normal Claude (no workflow).
  const WFS = window.OfficeWorkflows;
  /** @type {string | null} */
  let wfChoice = null; // what the user picked here, kept while the folder changes
  let pickerSeq = 0;
  async function fillWorkflowPicker() {
    const seq = ++pickerSeq;
    const res = await office.projectDefault($('f-cwd').value.trim() || '~');
    if (seq !== pickerSeq) return;
    const def = res.workflow;
    const opts = [['none', 'Normal Claude (no workflow)']];
    if (def) opts.push(['project', `Folder default: ${def.name}`]);
    for (const [k, p] of Object.entries(WFS.PRESETS)) opts.push([k, p.name]);
    for (const t of res.templates) opts.push(['template:' + t.id, `Template: ${t.name}`]);
    const sel = $('f-workflow');
    const want = wfChoice && opts.some(([k]) => k === wfChoice) ? wfChoice : def ? 'project' : 'none';
    sel.innerHTML = opts.map(([k, l]) => `<option value="${esc(k)}"${k === want ? ' selected' : ''}>${esc(l)}</option>`).join('');
    if (def?.check && !$('f-check').value) $('f-check').placeholder = `Check command: ${def.check}`;
    else $('f-check').placeholder = 'Check command, e.g. npm test';
    noteWorkflow(def);
  }
  /** @param {import('../types.js').Workflow | null} def */
  function noteWorkflow(def) {
    const k = $('f-workflow').value;
    $('f-check').disabled = k === 'none';
    $('f-workflow-note').textContent = k === 'none' ? 'Claude as usual: only the role text. Pick a workflow to add a check, a plan step or roles.'
      : k === 'project' ? `This folder's default. ${WFS.weight(/** @type {import('../types.js').Workflow} */ (def)).text}` // offered only with a default
      : WFS.PRESETS[k]?.blurb || 'Your saved template.';
  }
  $('f-workflow').addEventListener('change', async () => {
    wfChoice = $('f-workflow').value;
    noteWorkflow((await office.projectDefault($('f-cwd').value.trim() || '~')).workflow);
  });
  /** @type {ReturnType<typeof setTimeout> | null} */
  let cwdTimer = null;
  $('f-cwd').addEventListener('input', () => { clearTimeout(cwdTimer); cwdTimer = setTimeout(fillWorkflowPicker, 250); });

  /** @param {string[]} list */
  function fillRecentDirs(list) {
    $('recent-dirs').innerHTML = list.map((d) => `<option value="${esc(tildify(d, ui.homeDir))}">`).join('');
    $('f-cwd').value = tildify(list[0] || ui.homeDir, ui.homeDir) || '~';
  }

  return {
    openNewDialog, closeNewDialog, fillRecentDirs,
    /** @param {import('../types.js').DeskRule[]} list */
    setDeskRules: (list) => { deskRules = list; },
  };
}
