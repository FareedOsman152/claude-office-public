// Agents panel — what the main Claude and each sub-agent is doing right now.
// Top: a small 3D orbit (main Claude in the middle, sub-agents circling it).
// Below: one card per agent with an icon for its current activity.
import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { SPARK, sparkShape, sparkSvgPath } from './spark.js';
import { recoverContext } from './gl-recovery.js';

/** @typedef {import('../types.js').PublicAgent} PublicAgent */
/** @typedef {import('../types.js').AgentSnapshot} AgentSnapshot */
/**
 * One agent in the 3D orbit.
 * @typedef {object} OrbitNode
 * @property {THREE.Group} group
 * @property {THREE.Group} spin
 * @property {THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>} head
 * @property {THREE.MeshStandardMaterial} mat
 * @property {HTMLDivElement} tag
 * @property {CSS2DObject} label
 * @property {THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial> | null} line
 * @property {number} size
 * @property {number} angle
 * @property {number} targetAngle
 * @property {number} scale
 * @property {string} tagKey
 * @property {PublicAgent} [agent]
 * @property {boolean} [leaving]
 */

// ---------------------------------------------------------------- icons ----
const SPARK_PATH = sparkSvgPath(SPARK, 10.5, 12, 12);
/** @param {string} d */
const P = (d) => `<path d="${d}"/>`;
/** @param {number} cx @param {number} cy @param {number} r */
const C = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
/** @type {Record<string, { color: string, name: string, svg: string }>} */
export const CATS = {
  think:  { color: '#d97757', name: 'Thinking', svg: `<path class="fill" d="${SPARK_PATH}"/>` },
  read:   { color: '#8fb0cf', name: 'Reading', svg: P('M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z') + P('M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z') },
  edit:   { color: '#e2bd72', name: 'Editing', svg: P('M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z') + P('m15 5 4 4') },
  write:  { color: '#e2bd72', name: 'Writing', svg: P('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z') + P('M14 2v4a2 2 0 0 0 2 2h4') + P('M12 18v-6') + P('M9 15h6') },
  run:    { color: '#9cbf8f', name: 'Running', svg: P('m4 17 6-6-6-6') + P('M12 19h8') },
  search: { color: '#86bdb8', name: 'Searching', svg: C(11, 11, 7) + P('m21 21-4.3-4.3') },
  web:    { color: '#b39ddb', name: 'Web', svg: C(12, 12, 10) + P('M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20') + P('M2 12h20') },
  agent:  { color: '#d3a6d8', name: 'Delegating', svg: C(12, 18, 3) + C(6, 6, 3) + C(18, 6, 3) + P('M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9') + P('M12 12v3') },
  plan:   { color: '#c9a27e', name: 'Planning', svg: P('m3 17 2 2 4-4') + P('m3 7 2 2 4-4') + P('M13 6h8') + P('M13 12h8') + P('M13 18h8') },
  ask:    { color: '#f0957f', name: 'Needs you', svg: C(12, 12, 10) + P('M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3') + P('M12 17h.01') },
  skill:  { color: '#f0cf8a', name: 'Skill', svg: P('M13 2 3 14h9l-1 8 10-12h-9l1-8z') },
  mcp:    { color: '#a6b0c8', name: 'Connector', svg: P('M12 22v-5') + P('M9 8V2') + P('M15 8V2') + P('M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z') },
  tool:   { color: '#a6b0c8', name: 'Tool', svg: P('M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z') },
  reply:  { color: '#ece4d8', name: 'Replying', svg: P('M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z') },
  idle:   { color: '#7d7368', name: 'Idle', svg: P('M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z') },
  done:   { color: '#7fae7a', name: 'Done', svg: C(12, 12, 10) + P('m9 12 2 2 4-4') },
};
/** @param {string | undefined} k */
const cat = (k) => (typeof k === 'string' && Object.hasOwn(CATS, k) ? CATS[k] : CATS.tool); // not "constructor"
/** @param {string | undefined} k */
export const icon = (k, cls = '') =>
  `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${cat(k).svg}</svg>`;

const { esc, elapsed } = window.OfficeShared;
/** @type {Record<string, string>} */
const STATUS_TEXT = { working: 'Working', ask: 'Needs you', idle: 'Idle', done: 'Done' };

// The warning when Claude's log has records this panel cannot read (agents.js
// counts them: unrecognised()). Names come from the log: escaped.
/** @param {AgentSnapshot['unrecognised']} u */
export function driftHtml(u) {
  const records = u.count === 1 ? '1 record' : `${u.count} records`;
  const kinds = u.kinds.length ? ` (${u.kinds.map(esc).join(', ')})` : '';
  return `<b>Format not recognised</b>Claude wrote ${records} this panel cannot read${kinds}. ` +
    'What it shows may be incomplete. The session itself is not affected.';
}

// Each sub-agent keeps one colour for its whole life.
const AGENT_COLORS = ['#7c9cb8', '#8fa98c', '#a78bb5', '#d4a85a', '#6fa3a0', '#c98b95', '#9aa36b', '#c49a7a'];

// ================================================================ view ====
/** @param {HTMLElement} root @param {{ soft?: boolean }} [opts] */
export function createAgentsView(root, { soft = false } = {}) {
  root.innerHTML = `
    <div class="ag-head">
      <div class="ag-title">Agents</div>
      <div class="ag-counts" id="ag-counts"></div>
    </div>
    <div class="ag-drift" id="ag-drift" role="status" hidden></div>
    <div class="ag-orbit" id="ag-orbit"></div>
    <div class="ag-list" id="ag-list"></div>
    <div class="ag-legend" id="ag-legend"></div>`;
  // The elements are in the HTML above.
  const orbitEl = /** @type {HTMLDivElement} */ (root.querySelector('#ag-orbit'));
  const listEl = /** @type {HTMLDivElement} */ (root.querySelector('#ag-list'));
  const countsEl = /** @type {HTMLDivElement} */ (root.querySelector('#ag-counts'));
  const driftEl = /** @type {HTMLDivElement} */ (root.querySelector('#ag-drift'));
  /** @type {HTMLDivElement} */ (root.querySelector('#ag-legend')).innerHTML = ['think', 'read', 'edit', 'run', 'search', 'web', 'agent', 'ask']
    .map((k) => `<span style="color:${cat(k).color}">${icon(k)}${cat(k).name}</span>`).join('');

  /** @type {AgentSnapshot | null} */
  let snap = null;
  /** @type {string | null} */
  let deskId = null; // the desk being shown (even before its log exists)
  let color = '#d97757';
  let visible = false;
  /** @type {Set<string>} */
  const expanded = new Set();
  /** @type {Map<string, string>} */
  const colorOf = new Map();
  /** @param {string} id */
  const agentColor = (id) => {
    if (!colorOf.has(id)) colorOf.set(id, AGENT_COLORS[colorOf.size % AGENT_COLORS.length]);
    return /** @type {string} */ (colorOf.get(id)); // set above
  };

  // -------------------------------------------------------------- cards --
  /** @type {Map<string, { el: HTMLDivElement, key: string }>} */
  const cards = new Map(); // agent id -> { el, key }
  listEl.addEventListener('click', (e) => {
    /** @type {HTMLElement | null} */
    const card = /** @type {Element} */ (e.target).closest('.ag-card'); // a click's target is an element
    if (!card) return;
    const id = /** @type {string} */ (card.dataset.id); // every card has one
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    renderList();
  });

  /** @param {PublicAgent} a @param {string} accent */
  function cardHtml(a, accent) {
    const c = cat(a.current?.cat);
    const isMain = a.kind === 'main';
    const name = isMain ? 'Claude' : (a.description || a.type);
    const sub = isMain ? 'Main agent' : `${a.type}${a.background ? ' · background' : ''}`;
    const open = expanded.has(a.id);
    const trail = a.history.slice(-10).map((h) =>
      `<span class="ag-chip${h.error ? ' err' : ''}" style="color:${cat(h.cat).color}" title="${esc(h.label)}">${icon(h.cat)}</span>`).join('');
    const hist = open ? `<ol class="ag-hist">${a.history.slice().reverse().map((h) => `
        <li class="${h.error ? 'err' : ''}"><span style="color:${cat(h.cat).color}">${icon(h.cat)}</span>
          <span class="h-label"><bdi>${esc(h.label)}</bdi>${h.detail && h.detail !== h.label ? `<small><bdi>${esc(h.detail)}</bdi></small>` : ''}</span>
          <span class="h-t" data-t="${h.t || ''}"></span></li>`).join('') || '<li class="none">No actions yet</li>'}</ol>` : '';
    return `
      <div class="ag-avatar" style="--c:${c.color};--ring:${accent}">${icon(a.current?.cat)}</div>
      <div class="ag-main">
        <div class="ag-row1">
          <span class="ag-name"><bdi>${esc(name)}</bdi></span>
          <span class="ag-status ${a.status}">${Object.hasOwn(STATUS_TEXT, a.status) ? STATUS_TEXT[a.status] : a.status}</span>
        </div>
        <div class="ag-sub">${esc(sub)} · ${a.toolCount} action${a.toolCount === 1 ? '' : 's'}
          <span class="ag-time" data-from="${a.status === 'idle' ? '' : (a.startedAt || '')}" data-to="${a.status === 'done' ? (a.endedAt || '') : ''}"
            data-idle="${a.status === 'idle' ? (a.lastAt || '') : ''}"></span></div>
        <div class="ag-now" style="color:${c.color}"><bdi>${esc(a.current?.label || '')}</bdi>
          <span class="ag-for" data-t="${a.status === 'done' || a.status === 'idle' ? '' : (a.current?.t || '')}"></span></div>
        ${a.current?.detail ? `<div class="ag-detail"><bdi>${esc(a.current.detail)}</bdi></div>` : ''}
        ${trail ? `<div class="ag-trail">${trail}</div>` : ''}
        ${hist}
      </div>`;
  }

  function renderList() {
    if (!snap) { listEl.innerHTML = '<div class="ag-empty">Open a session to see its agents.</div>'; cards.clear(); return; }
    if (!snap.found) {
      listEl.innerHTML = '<div class="ag-empty">Waiting for Claude to start this session…</div>';
      cards.clear();
      return;
    }
    if (listEl.querySelector('.ag-empty')) listEl.innerHTML = '';
    const agents = [snap.main, ...snap.subs];
    const ids = new Set(agents.map((a) => a.id));
    for (const [id, c] of cards) if (!ids.has(id)) { c.el.remove(); cards.delete(id); }
    agents.forEach((a, i) => {
      const accent = a.kind === 'main' ? color : agentColor(a.id);
      const html = cardHtml(a, accent);
      let c = cards.get(a.id);
      if (!c) {
        const el = document.createElement('div');
        el.dataset.id = a.id;
        c = { el, key: '' };
        cards.set(a.id, c);
      }
      c.el.className = `ag-card ${a.kind} ${a.status}${expanded.has(a.id) ? ' open' : ''}${a.depth > 1 ? ' nested' : ''}`;
      if (c.key !== html) { c.el.innerHTML = html; c.key = html; }
      if (listEl.children[i] !== c.el) listEl.insertBefore(c.el, listEl.children[i] || null);
    });
    if (snap.counts.done > snap.subs.filter((a) => a.status === 'done').length) {
      let more = listEl.querySelector('.ag-more');
      if (!more) { more = document.createElement('div'); more.className = 'ag-more'; }
      more.textContent = `${snap.counts.done - snap.subs.filter((a) => a.status === 'done').length} older finished agents not shown`;
      listEl.appendChild(more);
    } else listEl.querySelector('.ag-more')?.remove();
    tickTimes();
  }

  function renderCounts() {
    if (!snap || !snap.found) { countsEl.innerHTML = ''; return; }
    const w = snap.counts.working + (snap.main.status === 'working' || snap.main.status === 'ask' ? 1 : 0);
    countsEl.innerHTML = `<span class="${w ? 'on' : ''}">${w} working</span> · ${snap.counts.total} sub-agent${snap.counts.total === 1 ? '' : 's'}`;
  }

  // Only while the session runs. The count is for the whole conversation, so a
  // resumed one also shows it for odd records from an earlier run.
  let driftShown = '';
  function renderDrift() {
    const u = snap?.running ? snap.unrecognised : null;
    const html = u && u.count > 0 ? driftHtml(u) : '';
    if (html !== driftShown) { driftEl.innerHTML = html; driftShown = html; }
    driftEl.hidden = !html;
  }

  // live clocks ("Working 12s")
  function tickTimes() {
    const now = Date.now();
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (listEl.querySelectorAll('.ag-time'))) {
      const from = Number(el.dataset.from), to = Number(el.dataset.to) || now, idle = Number(el.dataset.idle);
      el.textContent = idle ? `· active ${elapsed(idle, now)} ago` : from ? `· ${elapsed(from, to)}` : '';
    }
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (listEl.querySelectorAll('.ag-for'))) {
      const t = Number(el.dataset.t);
      el.textContent = t ? elapsed(t, now) : '';
    }
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (listEl.querySelectorAll('.h-t'))) {
      const t = Number(el.dataset.t);
      el.textContent = t ? elapsed(t, now) + ' ago' : '';
    }
  }
  setInterval(() => { if (visible) tickTimes(); }, 1000);

  // ------------------------------------------------------------ 3D orbit --
  /** @type {THREE.WebGLRenderer | null} */
  let gl = null;
  try {
    gl = new THREE.WebGLRenderer({ antialias: !soft, alpha: true });
  } catch { gl = null; }
  /** @type {{ nodes: Map<string, OrbitNode>, t: number }} */
  const orbit = { nodes: new Map(), t: 0 };
  // Set below when there is a GL context; every use is behind a check of gl.
  let /** @type {THREE.Scene} */ scene, /** @type {THREE.PerspectiveCamera} */ camera, /** @type {CSS2DRenderer} */ labels,
    /** @type {OrbitNode} */ mainNode, /** @type {THREE.Mesh} */ ring, /** @type {THREE.ExtrudeGeometry | null} */ GEO = null, lastDraw = 0;
  if (gl) {
    gl.setPixelRatio(soft ? 0.75 : Math.min(devicePixelRatio, 2));
    gl.toneMapping = THREE.NeutralToneMapping;
    orbitEl.appendChild(gl.domElement);
    recoverContext(gl.domElement, { onRestored: () => { lastDraw = 0; } });
    labels = new CSS2DRenderer();
    Object.assign(labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
    orbitEl.appendChild(labels.domElement);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(34, 2, 0.1, 50);
    camera.position.set(0, 3.4, 8.6);
    camera.lookAt(0, -0.15, 0);
    scene.add(new THREE.HemisphereLight(0xfff3e4, 0x3a3029, 2.0));
    const key = new THREE.DirectionalLight(0xffe8d0, 1.8);
    key.position.set(-3, 6, 5);
    scene.add(key);

    ring = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.012, 6, 120),
      new THREE.MeshBasicMaterial({ color: 0x5a4f45, transparent: true, opacity: 0.8 }));
    ring.rotation.x = Math.PI / 2;
    scene.add(ring);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(3.3, 64),
      new THREE.MeshBasicMaterial({ color: 0x2a2622, transparent: true, opacity: 0.55 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.9;
    scene.add(floor);
    GEO = sparkGeo();
    mainNode = makeNode(color, 1.25);
    scene.add(mainNode.group);
  }

  function sparkGeo() {
    const g = new THREE.ExtrudeGeometry(sparkShape(SPARK, 0.5), {
      depth: 0.08, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.02, bevelSegments: 2, curveSegments: 5,
    });
    g.center();
    return g;
  }

  /** @param {string} c @param {number} size @returns {OrbitNode} */
  function makeNode(c, size) {
    const group = new THREE.Group();
    const spin = new THREE.Group();
    const m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, transparent: true });
    const head = new THREE.Mesh(/** @type {THREE.ExtrudeGeometry} */ (GEO), m); // only called with gl: GEO is set
    spin.add(head);
    spin.scale.setScalar(size);
    group.add(spin);
    const tag = document.createElement('div');
    tag.className = 'orb-tag';
    const label = new CSS2DObject(tag);
    label.position.set(0, 0.95 * size, 0);
    label.center.set(0.5, 1);
    group.add(label);
    let line = null;
    if (size < 1) {
      const lg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      line = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 0.45 }));
      scene.add(line);
    }
    return { group, spin, head, mat: m, tag, label, line, size, angle: 0, targetAngle: 0, scale: 0.01, tagKey: '' };
  }

  // Take a node out of the scene and free its GPU memory (the shared spark
  // geometry stays).
  /** @param {OrbitNode} n */
  function dropNode(n) {
    scene.remove(n.group);
    n.label.element.remove();
    n.mat.dispose();
    if (n.line) { scene.remove(n.line); n.line.geometry.dispose(); n.line.material.dispose(); }
  }

  /** @param {OrbitNode} n @param {PublicAgent} a */
  function nodeTag(n, a) {
    const c = cat(a.current?.cat);
    const key = `${a.current?.cat}|${a.status}`;
    if (key === n.tagKey) return;
    n.tagKey = key;
    n.tag.className = `orb-tag ${a.status}`;
    n.tag.style.setProperty('--c', c.color);
    n.tag.innerHTML = icon(a.current?.cat);
  }

  function syncOrbit() {
    if (!gl || !snap) return;
    mainNode.mat.color.set(color);
    nodeTag(mainNode, snap.main);
    mainNode.agent = snap.main;
    const subs = snap.subs.filter((a) => a.status !== 'done').concat(snap.subs.filter((a) => a.status === 'done').slice(0, 4));
    const ids = new Set(subs.map((a) => a.id));
    for (const [id, n] of orbit.nodes) {
      if (!ids.has(id)) n.leaving = true;
    }
    subs.forEach((a, i) => {
      let n = orbit.nodes.get(a.id);
      if (!n) {
        n = makeNode(agentColor(a.id), 0.62);
        n.angle = (i / Math.max(1, subs.length)) * Math.PI * 2;
        scene.add(n.group);
        orbit.nodes.set(a.id, n);
      }
      n.leaving = false;
      n.agent = a;
      n.targetAngle = (i / subs.length) * Math.PI * 2;
      nodeTag(n, a);
    });
  }

  function resize() {
    if (!gl) return;
    const w = orbitEl.clientWidth, h = orbitEl.clientHeight;
    if (!w || !h) return;
    gl.setSize(w, h);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(orbitEl);

  /** @param {PublicAgent | undefined} a */
  const busy = (a) => a && (a.status === 'working' || a.status === 'ask');
  let lastT = performance.now();
  function frame() {
    requestAnimationFrame(frame);
    if (!gl || !visible || !snap) return;
    const now = performance.now();
    const anyBusy = busy(snap.main) || snap.subs.some(busy);
    const minGap = soft ? (anyBusy ? 90 : 400) : (anyBusy ? 0 : 100);
    if (now - lastDraw < minGap) return;
    lastDraw = now;
    const dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    orbit.t += dt;
    const t = orbit.t;

    animateNode(mainNode, dt, t);
    mainNode.group.position.y = 0.15 + Math.sin(t * 1.6) * (busy(mainNode.agent) ? 0.08 : 0.03);
    mainNode.spin.rotation.y = Math.sin(t * 0.5) * 0.35;

    const spinRate = 0.25;
    for (const [id, n] of orbit.nodes) {
      animateNode(n, dt, t);
      let d = n.targetAngle - (n.angle % (Math.PI * 2));
      d = Math.atan2(Math.sin(d), Math.cos(d));
      n.angle += d * Math.min(1, dt * 3);
      const a = n.angle + t * spinRate;
      const done = n.agent?.status === 'done';
      const r = done ? 3.05 : 2.6;
      n.group.position.set(Math.cos(a) * r, Math.sin(t * 2 + n.angle * 3) * (busy(n.agent) ? 0.12 : 0.03), Math.sin(a) * r);
      n.spin.rotation.y = -a + Math.PI / 2;
      if (n.line) {
        const p = n.line.geometry.attributes.position;
        p.setXYZ(0, 0, 0.15, 0);
        p.setXYZ(1, n.group.position.x, n.group.position.y, n.group.position.z);
        p.needsUpdate = true;
        n.line.material.opacity = done ? 0.08 : 0.4;
      }
      if (n.leaving && n.scale < 0.03) {
        dropNode(n);
        orbit.nodes.delete(id);
      }
    }
    ring.rotation.z = t * 0.05;
    gl.render(scene, camera);
    labels.render(scene, camera);
  }

  /** @param {OrbitNode} n @param {number} dt @param {number} t */
  function animateNode(n, dt, t) {
    const a = n.agent;
    const target = n.leaving ? 0.001 : a?.status === 'done' ? 0.65 : 1;
    n.scale += (target - n.scale) * Math.min(1, dt * 4);
    n.group.scale.setScalar(Math.max(0.001, n.scale));
    const speed = busy(a) ? (/** @type {PublicAgent} */ (a).current?.cat === 'think' ? 3.2 : 1.6) : a?.status === 'done' ? 0 : 0.2; // busy(a): a is set
    n.head.rotation.z += dt * speed;
    n.mat.opacity = a?.status === 'done' ? 0.4 : 1;
    if (a?.status === 'ask') n.head.scale.setScalar(1 + Math.abs(Math.sin(t * 5)) * 0.12);
    else n.head.scale.setScalar(1);
  }
  requestAnimationFrame(frame);
  if (!gl) orbitEl.classList.add('no-gl');

  // ------------------------------------------------------------- api ----
  return {
    /** @param {string | undefined} deskColor None: keep the last colour. @param {AgentSnapshot | null} s @param {string | null} [id] */
    show(deskColor, s, id = s?.deskId ?? null) {
      color = deskColor || color;
      if (s?.sessionId !== snap?.sessionId || id !== deskId) {
        expanded.clear();
        for (const n of orbit.nodes.values()) dropNode(n);
        orbit.nodes.clear();
      }
      deskId = id;
      snap = s;
      renderCounts(); renderDrift(); renderList(); syncOrbit();
      requestAnimationFrame(resize);
    },
    /** @param {AgentSnapshot} s */
    update(s) {
      if (!s || s.deskId !== deskId) return;
      if (s.sessionId !== snap?.sessionId) { this.show(color, s, deskId); return; }
      snap = s;
      renderCounts(); renderDrift(); renderList(); syncOrbit();
    },
    /** @param {boolean} v */
    setVisible(v) { visible = v; if (v) requestAnimationFrame(resize); },
    get deskId() { return deskId; },
  };
}
