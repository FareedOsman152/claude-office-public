// Claude Office — the 3D office and the terminals behind each desk.
import { DESKS, createScene, createPicking, createDeskMoving, createTagMarks, createRenderLoop } from './scene.js';
import { createTerminals } from './terminals.js';
import { createNewSession } from './new-session.js';
import { SPARK, sparkSvgPath } from './spark.js';
import { createAgentsView, icon } from './agents-view.js';
import { createSessionsView } from './sessions-view.js';
import { createWorkflowView } from './workflow-view.js';
import { ui, markDirty, activeProfile, isWorking, deskStatus, sessionStarted } from './ui-state.js';
import { officeLayout, layoutKey, membersLine, dropDeskOn, isPinned } from './office-layout.js';
import { MARKS, MARK_KEYS, markButtons, isStarred } from './marks.js';
import { deskKeys, deskOfKey } from './desk-keys.js';

const office = window.office;
const { esc, tildify } = window.OfficeShared;
// Started without a working GPU? Then draw less: lower resolution, cheaper shadows, 24 fps.
const SOFT = new URLSearchParams(location.search).has('soft');
document.body.classList.toggle('soft', SOFT);
/**
 * An element of index.html by id, typed as PageElements (types.js) says.
 * @template {keyof import('../types.js').PageElements} K
 * @param {K} id
 * @returns {import('../types.js').PageElements[K]}
 */
const $ = (id) => /** @type {import('../types.js').PageElements[K]} */ (document.getElementById(id));

/** @typedef {import('../types.js').PublicDesk} PublicDesk */
/** @typedef {import('../types.js').ProfileSummary} ProfileSummary */
/** @typedef {import('../types.js').DeskView} DeskView */
/** @typedef {ReturnType<typeof createSessionsView>} SessionsView */
/** @typedef {ReturnType<typeof createWorkflowView>} WorkflowView */

$('brand-path').setAttribute('d', sparkSvgPath(SPARK));

// State only app.js uses (what the page shares is in ui-state.js).
// The two views are made at boot. A cast to the view below marks a place
// that runs only after boot made it.
/**
 * @type {{
 *   switchKey: string, switching: boolean, layoutKey: string, placeOfSlot: number[],
 *   sessionsView: SessionsView | null, workflowView: WorkflowView | null,
 *   toastTimer: ReturnType<typeof setTimeout> | null, groupAsk: ReturnType<typeof setTimeout> | null,
 * }}
 */
const local = {
  switchKey: '',       // what the profile switch shows now, to skip redraws
  switching: false,    // a profile switch is under way
  layoutKey: '',       // what the desk layout was made from (layoutKey()), to skip remaking it
  placeOfSlot: [],     // where each desk stands now
  sessionsView: null,  // the projects sidebar, made at boot
  workflowView: null,  // the Workflow tab, made at boot
  toastTimer: null,    // hides the toast
  groupAsk: null,      // "Click again to group" shows: ends it
};

// ===================================================================
//  Scene
// ===================================================================
// The room, the desks and the camera: scene.js.
const world = createScene({ office, SOFT, toast, setHover });
const { renderer, desks, leaving, makeEmployee, flyToDesk, flyBack, flyHome } = world;

// ===================================================================
//  Desk state → visuals
// ===================================================================
/** @param {DeskView} desk */
function renderTag(desk) {
  const d = desk.data;
  if (!d) {
    desk.tag.className = 'tag empty';
    desk.tag.removeAttribute('title'); // else it still shows the folder of the session that was here
    desk.tag.innerHTML = `Desk ${desk.slot + 1} · free`;
    desk.tagKey = 'empty';
    return;
  }
  const status = deskStatus(d);
  const subs = d.running ? (agentSnaps.get(d.id)?.counts.working || 0) : 0;
  const key = [d.id, d.name, d.roleLabel, status, ui.attention.has(d.id), ui.hoverSlot === desk.slot, subs, desk.proj, isPinned(d), isStarred(d)].join('|');
  if (key === desk.tagKey) return;
  desk.tagKey = key;
  desk.tag.className = `tag ${status}${ui.attention.has(d.id) ? ' attention' : ''}${isStarred(d) ? ' starred' : ''}${ui.hoverSlot === desk.slot ? ' hover' : ''}`;
  desk.tag.style.setProperty('--proj', desk.proj || 'transparent'); // the stripe in the group's colour
  desk.tag.title = `${d.name}\n${d.cwd}\n${status === 'sleeping' ? 'Not running — click to resume' : status}\n${isStarred(d) ? 'Important\n' : ''}${isPinned(d) ? 'Pinned\n' : ''}Desk ${desk.slot + 1}: ${deskKeys(desk.slot)}`;
  // A pinned desk has its place: no grip.
  const grip = isPinned(d) ? `<span class="tag-pin" title="Pinned to the front. Unpin to change its place.">${MARKS.pin.icon}</span>`
    : '<span class="tag-grip" title="Drag to change this employee\'s place">⠿</span>';
  // The place does not tell the desk's number, so the tag shows it.
  desk.tag.innerHTML =
    `<div class="tag-name">${grip}<span class="dot"></span><bdi>${esc(d.name)}</bdi><span class="badge">done</span>` +
    (subs ? `<span class="tag-agents" title="${subs} sub-agent${subs > 1 ? 's' : ''} working">${icon('agent')}${subs}</span>` : '') +
    `<span class="tag-num">${desk.slot + 1}</span></div>` +
    `<div class="tag-role" style="background:${d.color}">${esc(d.roleLabel)}</div>` +
    (isStarred(d) ? `<span class="tag-star" title="Important">${MARKS.star.icon}</span>` : '') + markButtons(d);
}

/** @param {(PublicDesk | null)[]} list @param {ProfileSummary[]} nextProfiles */
function applyDesks(list, nextProfiles) {
  const before = activeProfile()?.key;
  ui.profiles = nextProfiles;
  const now = /** @type {ProfileSummary} */ (activeProfile()); // main always marks one profile active
  // Terminals of the other profile stay alive in the background; only the ones
  // whose desk is gone everywhere are thrown away.
  const kept = new Set(ui.profiles.flatMap((p) => p.desks.map((d) => d.id)));
  if (before !== now.key) {
    closePanel();
    closeNewDialog();
    askGroup(false);
    setHover(null);
    local.sessionsView?.setProfile(now);
  }
  arrangeDesks(list, before !== now.key);
  list.forEach((d, slot) => {
    const desk = desks[slot];
    const oldId = desk.data?.id;
    desk.data = d;
    if (oldId !== d?.id) {
      if (desk.char) { desk.char.leaving = true; leaving.push(desk.char); desk.char = null; }
      if (d) {
        desk.char = makeEmployee(d.color);
        desk.chair.add(desk.char.root);
        desk.char.root.position.set(0, 0, 0);
        // @ts-expect-error a desk from state.json may have no colour: set(undefined) changes nothing
        desk.mug.material.color.set(d.color);
      }
      if (oldId && !kept.has(oldId)) disposeTerm(oldId);
    }
    renderTag(desk);
  });
  markDirty();
  const busy = list.filter(Boolean).length;
  $('headcount').textContent = `${now.label} · ${busy} / ${DESKS} desks busy`;
  renderProfileSwitch();
  if (ui.currentSlot !== null) {
    const d = desks[ui.currentSlot].data;
    if (!d) closePanel(); else fillPanelHead(d);
  }
}

// Desks of one project folder stand together, until you move one by hand;
// pinned ones stand in front (office-layout.js). Only when the folders, names, places or pins changed:
// desks:changed also comes when e.g. `running` flips. The desks glide to their new places, except at the first load or a profile
// switch, behind an open terminal (the office is not drawn then) and without a GPU.
/** @param {(PublicDesk | null)[]} list @param {boolean} switched first load or another profile */
function arrangeDesks(list, switched) {
  const places = activeProfile()?.places ?? null;
  $('btn-group').hidden = !places;
  const key = layoutKey(list, places);
  if (key === local.layoutKey) return;
  local.layoutKey = key;
  const layout = officeLayout(list, ui.homeDir, places);
  local.placeOfSlot = layout.placeOfSlot;
  world.arrange(layout, {
    glide: !SOFT && !switched && ui.currentSlot === null,
    title: (g) => `${tildify(g.key, ui.homeDir)}\n${membersLine(g.names)}`,
  });
  setHover(null); // the desk under a still pointer may have moved away; the next pointer move sets it again
}

// ---- Moving a desk by hand
/** @param {number[] | null} places null: group the desks by project again */
async function savePlaces(places) {
  const res = await office.setPlaces(/** @type {ProfileSummary} */ (activeProfile()).key, places); // known since boot
  if (!res.ok) toast(res.error);
  world.putBack(); // when nothing changed: a desk you let go stands between two places
}
/** @param {number} slot @param {number} place */
function moveDesk(slot, place) {
  const drop = dropDeskOn(desks.map((d) => d.data), local.placeOfSlot, slot, place);
  if (drop && 'places' in drop) { savePlaces(drop.places); return; }
  world.putBack();
  if (drop) toast(`“${desks[drop.heldBy].data?.name}” is pinned to its place. Unpin it first.`);
}
$('btn-group').addEventListener('click', () => {
  if (local.groupAsk) { askGroup(false); savePlaces(null); } else askGroup(true);
});
// The question before the desks are grouped again: 3 s, or until you switch the office.
/** @param {boolean} on */
function askGroup(on) {
  clearTimeout(local.groupAsk ?? undefined);
  local.groupAsk = on ? setTimeout(() => askGroup(false), 3000) : null;
  $('btn-group').textContent = on ? 'Click again to group' : 'Group by project';
}

// ---- Personal / Work switch (top bar and sidebar)
function renderProfileSwitch() {
  // The dot tells what happens in the office you are not looking at.
  const info = ui.profiles.map((p) => {
    const live = p.desks.filter((d) => d.running);
    const state = p.active ? '' : p.desks.some((d) => ui.attention.has(d.id)) ? 'done'
      : live.some((d) => isWorking(d.id)) ? 'working' : live.length ? 'running' : '';
    const note = /** @type {Record<string, string>} */ ({ done: ' · finished work is waiting', working: ' · working', running: ` · ${live.length} running` })[state] || '';
    return { ...p, state, title: `${p.label}: ${p.dir} (${p.cmd})${note}\nSwitch: Ctrl+Shift+P` };
  });
  const key = JSON.stringify(info.map((p) => [p.key, p.active, p.state, p.title]));
  if (key === local.switchKey) return;
  local.switchKey = key;
  for (const el of document.querySelectorAll('.profile-switch')) {
    el.innerHTML = info.map((p) =>
      `<button type="button" data-key="${esc(p.key)}" class="${p.active ? 'on' : ''}" aria-pressed="${p.active}" title="${esc(p.title)}">` +
      `${esc(p.label)}${p.state ? `<span class="ps-dot ${p.state}"></span>` : ''}</button>`).join('');
  }
}
/** @param {string | undefined} key */
async function switchProfile(key) {
  if (local.switching || !key || key === activeProfile()?.key) return;
  local.switching = true;
  try {
    const res = await office.switchProfile(/** @type {import('../types.js').ProfileKey} */ (key)); // a key from ui.profiles (a button or the other profile)
    if (!res.ok) { toast(res.error); return; }
    applyDesks(res.desks, res.profiles);
    ui.recentDirs = res.recentDirs;
    fillRecentDirs(ui.recentDirs);
  } finally { local.switching = false; }
}
document.addEventListener('click', (e) => {
  /** @type {HTMLElement | null | undefined} */
  const b = /** @type {Element} */ (e.target).closest?.('.profile-switch button'); // a click's target is an element
  if (b) switchProfile(b.dataset.key);
});

// ===================================================================
//  Picking (click a desk / an employee)
// ===================================================================
/** @param {number | null} slot */
function setHover(slot) {
  if (ui.hoverSlot === slot) return;
  ui.hoverSlot = slot;
  markDirty();
  renderer.domElement.style.cursor = slot === null ? 'grab' : 'pointer';
  desks.forEach(renderTag);
}
createPicking(world, { setHover, openDesk });
createDeskMoving(world, { openDesk, moveDesk });
createTagMarks(world, { toggleMark });
$('btn-view').addEventListener('click', flyHome);

// ===================================================================
//  Terminals (one xterm per session, kept alive while the app runs)
// ===================================================================
// terminals.js; this also adds the office.onData / onExit listeners.
const { terms, getTerm, disposeTerm, slotOf, failStart } = createTerminals({ office, toast, desks });

// ===================================================================
//  Panel
// ===================================================================
/** @param {PublicDesk} d */
function fillPanelHead(d) {
  // @ts-expect-error a desk from state.json may have no colour: the page ignores "undefined"
  $('panel-dot').style.background = d.color;
  $('panel-name').textContent = $('panel-name').title = d.name; // the title: a narrow window cuts it off
  $('panel-role').textContent = d.roleLabel;
  $('panel-cwd').textContent = tildify(d.cwd, ui.homeDir) || '~';
  $('panel-wf').hidden = !d.workflowName;
  $('panel-wf').textContent = d.workflowName || '';
  $('panel-wf').title = `Workflow of this desk: ${d.workflowName} (Ctrl+Shift+W)`;
  for (const key of MARK_KEYS) {
    const m = MARKS[key], on = m.has(d), btn = $(`btn-${key}`);
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? m.on : m.off;
  }
}

// ---- Marks: the buttons on the name tags and in the panel's header (marks.js)
// main.js answers with desks:changed, and that draws the change.
/** @param {PublicDesk} d @param {import('./marks.js').MarkKey} mark */
async function toggleMark(d, mark) {
  const res = await office.markDesk(d.id, MARKS[mark].toggled(d));
  if (!res.ok) toast(res.error);
}
for (const key of MARK_KEYS) {
  $(`btn-${key}`).innerHTML = MARKS[key].icon;
  $(`btn-${key}`).addEventListener('click', () => {
    const d = ui.currentSlot !== null && desks[ui.currentSlot].data;
    if (!d) return;
    toggleMark(d, key);
    terms.get(d.id)?.term.focus(); // else Space would press the button again
  });
}

// ---- Agents panel (right side of an open session)
const agentsView = createAgentsView($('agents'), { soft: SOFT });
/** @type {Map<string, import('../types.js').AgentSnapshot>} */
const agentSnaps = new Map(); // desk id -> latest snapshot from the main process
ui.agentsOpen = localStorage.getItem('agentsOpen') !== '0';
function applyAgentsOpen() {
  document.body.classList.toggle('agents-hidden', !ui.agentsOpen);
  $('btn-agents').classList.toggle('on', ui.agentsOpen && !ui.workflowOpen);
  agentsView.setVisible(ui.agentsOpen && !ui.workflowOpen && ui.currentSlot !== null);
}
function toggleAgents() {
  ui.agentsOpen = !ui.agentsOpen;
  localStorage.setItem('agentsOpen', ui.agentsOpen ? '1' : '0');
  applyAgentsOpen();
}
applyAgentsOpen();
office.onAgents((deskId, snap) => {
  const prev = agentSnaps.get(deskId);
  const before = prev?.counts.working;
  agentSnaps.set(deskId, snap);
  // Claude ended its turn (a reply, even a short one, or a question for you)
  // while you were not looking at this desk: mark it unread. Not when you
  // restarted it: the old session's end is no finished work (sessionStarted()).
  const viewing = ui.currentSlot !== null && desks[ui.currentSlot].data?.id === deskId;
  if (prev?.main?.status === 'working' && ['idle', 'ask'].includes(snap.main?.status) && !viewing && !ui.activity.get(deskId)?.noPrompt) {
    ui.attention.add(deskId);
  }
  if (ui.currentSlot !== null && desks[ui.currentSlot].data?.id === deskId) {
    agentsView.update(snap);
    if (ui.workflowOpen) local.workflowView?.refresh();
  }
  if (before !== snap.counts.working && ui.currentSlot === null) desks.forEach(renderTag);
});
/** @param {PublicDesk} d */
async function showAgents(d) {
  const snap = agentSnaps.get(d.id) || await office.agents(d.id);
  if (snap) agentSnaps.set(d.id, snap);
  if (ui.currentSlot !== null && desks[ui.currentSlot].data?.id === d.id) agentsView.show(d.color, snap, d.id);
}
$('btn-agents').addEventListener('click', () => {
  if (ui.workflowOpen) { toggleWorkflow(false); if (!ui.agentsOpen) toggleAgents(); } else toggleAgents();
});

// ---- Workflow tab (replaces the agents panel while it is open)
// While a desk is open it has data: applyDesks() closes the panel when it loses it.
function applyWorkflowOpen() {
  $('workflow').hidden = !ui.workflowOpen;
  document.body.classList.toggle('wf-open', ui.workflowOpen);
  $('btn-workflow').classList.toggle('on', ui.workflowOpen);
  $('btn-agents').classList.toggle('on', ui.agentsOpen && !ui.workflowOpen);
  agentsView.setVisible(ui.agentsOpen && !ui.workflowOpen && ui.currentSlot !== null);
  if (ui.workflowOpen && ui.currentSlot !== null) /** @type {WorkflowView} */ (local.workflowView).show(/** @type {PublicDesk} */ (desks[ui.currentSlot].data).id);
}
/** @param {boolean} [force] */
function toggleWorkflow(force) {
  if (ui.currentSlot === null) return;
  ui.workflowOpen = typeof force === 'boolean' ? force : !ui.workflowOpen;
  applyWorkflowOpen();
  if (!ui.workflowOpen) terms.get(/** @type {string} */ (desks[ui.currentSlot].data?.id))?.term.focus(); // undefined finds nothing
}
$('btn-workflow').addEventListener('click', () => toggleWorkflow());
$('panel-wf').addEventListener('click', () => toggleWorkflow(true));

// Open a desk a moment later, unless it is no longer in the office on screen.
/** @param {string} id */
function openDeskById(id) {
  const slot = slotOf(id);
  if (slot !== null) openDesk(slot);
}
/** @param {number} slot */
async function openDesk(slot) {
  const d = desks[slot].data;
  if (!d) return openNewDialog(slot);
  setHover(null);
  ui.currentSlot = slot;
  ui.attention.delete(d.id);
  office.setViewing(d.id);
  fillPanelHead(d);
  flyToDesk(slot);
  document.body.classList.add('panel-open');
  $('panel').hidden = false;

  const t = getTerm(d);
  for (const other of terms.values()) other.el.hidden = other !== t;
  agentsView.setVisible(ui.agentsOpen && !ui.workflowOpen);
  showAgents(d);
  if (ui.workflowOpen) /** @type {WorkflowView} */ (local.workflowView).show(d.id);
  await new Promise(requestAnimationFrame);
  try { t.fit.fit(); } catch { /* not visible yet */ }
  t.term.focus();
  if (!d.running && !t.exited) {
    ui.activity.set(d.id, sessionStarted(ui.activity.get(d.id), performance.now())); // no prompt yet
    const res = await office.start(d.id, t.term.cols, t.term.rows);
    if (!res.ok) failStart(t, res.error);
  } else if (d.running) {
    office.resize(d.id, t.term.cols, t.term.rows);
  }
}

// A click on a desktop notification (main.js notifyDesk()): open its desk,
// in the other office if it is there.
office.onShowDesk(async (id) => {
  if (slotOf(id) === null) await switchProfile(ui.profiles.find((p) => !p.active && p.desks.some((d) => d.id === id))?.key);
  const slot = slotOf(id);
  if (slot === null || slot === ui.currentSlot) return;
  if (ui.currentSlot !== null) closePanel();
  openDesk(slot);
});

function closePanel() {
  if (ui.currentSlot === null) return;
  ui.currentSlot = null;
  office.setViewing(null);
  agentsView.setVisible(false);
  $('panel').hidden = true;
  document.body.classList.remove('panel-open', 'stage-off');
  flyBack();
}

// status text in the panel header ("Working…", "Ready", "Stopped")
setInterval(() => {
  if (ui.currentSlot === null) return;
  const d = desks[ui.currentSlot].data;
  const t = d && terms.get(d.id);
  const status = t?.exited ? 'sleeping' : deskStatus(d);
  const el = $('panel-status');
  el.className = 'status ' + status;
  el.textContent = { working: 'Working…', running: 'Ready', sleeping: 'Stopped', empty: '' }[status];
}, 300);

new ResizeObserver(() => {
  if (ui.currentSlot === null) return;
  const d = desks[ui.currentSlot].data;
  const t = d && terms.get(d.id);
  if (t) try { t.fit.fit(); } catch { /* hidden */ }
}).observe($('terms'));

$('btn-back').addEventListener('click', closePanel);
/** @param {string} id */
async function restartDesk(id, note = 'restarting') {
  const t = terms.get(id);
  if (!t) return;
  t.exited = false;
  t.term.write(`\r\n\x1b[38;2;185;174;159m— ${note} —\x1b[0m\r\n`);
  ui.activity.set(t.id, sessionStarted(ui.activity.get(t.id), performance.now())); // no prompt yet
  const res = await office.restart(t.id, t.term.cols, t.term.rows);
  if (!res.ok) failStart(t, res.error);
}
$('btn-restart').addEventListener('click', async () => {
  if (ui.currentSlot === null) return;
  const id = /** @type {PublicDesk} */ (desks[ui.currentSlot].data).id; // an open desk has data
  await restartDesk(id);
  terms.get(id)?.term.focus();
});
$('btn-dismiss').addEventListener('click', async () => {
  if (ui.currentSlot === null) return;
  const slot = ui.currentSlot;
  const d = /** @type {PublicDesk} */ (desks[slot].data); // an open desk has data
  const btn = $('btn-dismiss');
  if (btn.dataset.confirm !== d.id) {
    btn.dataset.confirm = d.id;
    btn.textContent = 'Click again to free';
    setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Free desk'; }, 3000);
    return;
  }
  btn.dataset.confirm = ''; btn.textContent = 'Free desk';
  closePanel();
  await office.dismiss(d.id);
  toast(`“${d.name}” left desk ${slot + 1}. The conversation is saved. To open it in a terminal: ${/** @type {ProfileSummary} */ (activeProfile()).cmd} --resume`); // known since boot
});

// ===================================================================
//  New-session dialog
// ===================================================================
// new-session.js; this also adds the window's listeners.
const { openNewDialog, closeNewDialog, fillRecentDirs, setDeskRules } =
  createNewSession({ office, toast, closePanel, openDeskById });

// ===================================================================
//  Keyboard shortcuts
// ===================================================================
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (e.ctrlKey && e.shiftKey && k === 'n') { e.preventDefault(); e.stopPropagation(); openNewDialog(); }
  else if (e.ctrlKey && e.shiftKey && k === 'o') { e.preventDefault(); e.stopPropagation(); closePanel(); }
  else if (e.ctrlKey && e.shiftKey && k === 's') { e.preventDefault(); e.stopPropagation(); local.sessionsView?.toggle(); }
  else if (e.ctrlKey && e.shiftKey && k === 'p') {
    e.preventDefault(); e.stopPropagation();
    switchProfile(ui.profiles.find((p) => !p.active)?.key);
  }
  else if (e.key === 'Escape' && local.sessionsView?.isOpen && $('modal').hidden) { e.preventDefault(); local.sessionsView.close(); }
  else if (e.ctrlKey && e.shiftKey && k === 'a' && ui.currentSlot !== null) {
    e.preventDefault(); e.stopPropagation();
    if (ui.workflowOpen) toggleWorkflow(false);
    else toggleAgents();
  }
  else if (e.ctrlKey && e.shiftKey && k === 'w' && ui.currentSlot !== null) { e.preventDefault(); e.stopPropagation(); toggleWorkflow(); }
  else if (e.key === 'Escape' && !$('modal').hidden) closeNewDialog();
  else if (deskOfKey(e) !== null) {
    e.preventDefault(); e.stopPropagation();
    const slot = /** @type {number} */ (deskOfKey(e));
    if (desks[slot].data) { if (ui.currentSlot !== null) closePanel(); openDesk(slot); }
  }
}, true);

/** @param {string} msg @param {number} [ms] how long it shows */
function toast(msg, ms = 5000) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(local.toastTimer);
  local.toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// ===================================================================
//  Animation loop
// ===================================================================
// The render loop and the 250 ms status timer: scene.js.
const loop = createRenderLoop(world, { SOFT, renderTag, renderProfileSwitch });

// ===================================================================
//  Boot
// ===================================================================
(async () => {
  const init = await office.init();
  ui.homeDir = init.home;
  ui.windowsPty = init.windowsPty; // before a desk can be opened (its terminal made: openDesk())
  setDeskRules(init.deskRules);
  local.workflowView = createWorkflowView($('workflow'), {
    office, deskRules: init.deskRules, toast,
    getSnap: (id) => agentSnaps.get(/** @type {string} */ (id)), // null finds nothing
    onClose: () => toggleWorkflow(false),
    onApply: async (id, { restart, newConversation }) => {
      if (restart) await restartDesk(id, newConversation ? 'new conversation' : 'restarting with the new workflow');
      toast(newConversation ? 'Workflow applied. A new conversation started on this desk; the old one stays saved.'
        : restart ? 'Workflow applied. The session restarted with it.' : 'Workflow saved. It applies when the session starts.');
    },
    onPaste: (id, text) => {
      const t = terms.get(id);
      if (!t || t.exited) { toast('The session is not running. Open it first.'); return; }
      office.input(id, '\x1b[200~' + text.replace(/\x1b/g, '') + '\x1b[201~');
      toggleWorkflow(false);
      t.term.focus();
      toast('The rules are in Claude\'s prompt box. Press Enter to send them.');
    },
  });
  ui.recentDirs = init.recentDirs;
  fillRecentDirs(ui.recentDirs);
  applyDesks(init.desks, init.profiles);
  office.onDesks((list, next) => { applyDesks(list, next); /** @type {SessionsView} */ (local.sessionsView).refresh(); }); // made just below, before an event can come
  local.sessionsView = createSessionsView($('drawer'), {
    home: ui.homeDir,
    toast,
    onNew: (p) => { /** @type {SessionsView} */ (local.sessionsView).close(); openNewDialog(null, p.cwd); },
    onOpen: async (s, p) => {
      const res = await office.openExisting({ id: s.id, cwd: p.cwd, title: s.title });
      if (!res.ok) { toast(res.error); return; }
      /** @type {SessionsView} */ (local.sessionsView).close();
      if (res.evicted) toast(`“${res.evicted.name}” handed desk ${res.slot + 1} to “${s.title}”. Its conversation stays saved in the list.`);
      if (ui.currentSlot !== null && ui.currentSlot !== res.slot) closePanel();
      if (ui.currentSlot !== res.slot) setTimeout(() => openDeskById(res.id), ui.currentSlot === null ? 50 : 350);
    },
  });
  local.sessionsView.setProfile(/** @type {ProfileSummary} */ (activeProfile())); // applyDesks() above set the profiles
  local.switchKey = ''; // the sidebar has its own switch: draw it too
  renderProfileSwitch();
  for (const b of /** @type {const} */ (['btn-sessions', 'btn-sessions2'])) $(b).addEventListener('click', () => /** @type {SessionsView} */ (local.sessionsView).toggle());
  if (init.autoOpen != null) setTimeout(() => openDesk(Number(init.autoOpen)), 800);
  if (!init.claudeBin) toast('Could not find the `claude` command — install Claude Code or add it to PATH.');
  if (init.stateNotice) toast(init.stateNotice, 20000); // long: it names a file
  renderer.domElement.style.cursor = 'grab';
  loop.animate();
})();
