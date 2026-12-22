// The 3D office: the room, the desks and their employees, the monitor
// screens, camera moves, picking a desk with the pointer, and the render loop.
// app.js calls each create*() at the point where that code used to run, so the
// order of everything that happens at start stays the same.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { SPARK, sparkShape } from './spark.js';
import { recoverContext } from './gl-recovery.js';
import { ui, markDirty, deskStatus, finishedWork } from './ui-state.js';
import { isStarred } from './marks.js';
import { PALETTE, FREE_FLOOR, PLACES, placeCell } from './office-layout.js';
import { backInside, isMoveKey, keyStep, viewBetween, fitView, createViewMemory } from './camera-moves.js';

/**
 * An element of index.html by id, typed as PageElements (types.js) says.
 * @template {keyof import('../types.js').PageElements} K
 * @param {K} id
 * @returns {import('../types.js').PageElements[K]}
 */
const $ = (id) => /** @type {import('../types.js').PageElements[K]} */ (document.getElementById(id));

/** @typedef {import('../types.js').DeskView} DeskView */
/** @typedef {import('../types.js').Employee} Employee */
/** @typedef {import('../types.js').OfficeMaterial} OfficeMaterial */
/** @typedef {ReturnType<typeof createScene>} World */
export const DESKS = PLACES;
const LIFT = 0.25; // how high a desk is while you move it
const STAR_ROOM = 18; // px left of a starred tag: its star sticks out there, more while the pointer is on it
const CLICK_PX = 5; // a press that moves less than this is a click, not a drag

// ===================================================================
//  Scene
// ===================================================================
// The room and the desks. With no WebGL it tells the main process (which
// starts again with software rendering) and throws.
/**
 * @param {{
 *   office: import('../types.js').OfficeApi,
 *   SOFT: boolean,
 *   toast: (msg: string) => void,
 *   setHover: (slot: number | null) => void,
 * }} opts
 */
export function createScene({ office, SOFT, toast, setHover }) {
  const stage = $('stage');
  /** @type {THREE.WebGLRenderer} */
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: !SOFT, alpha: true, powerPreference: 'high-performance' });
  } catch (err) {
    // GPU/driver can't give us WebGL → the main process relaunches with software
    // rendering, or asks first when sessions are running (graphics.js).
    office.webglFailed(String(err));
    throw err;
  }
  renderer.setPixelRatio(SOFT ? 0.8 : Math.min(window.devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = !SOFT;
  renderer.shadowMap.type = SOFT ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.05;
  stage.appendChild(renderer.domElement);
  recoverContext(renderer.domElement, {
    onRestored: () => markDirty(),
    onGiveUp: () => toast('The graphics driver stopped, so the 3D office is hidden. Your sessions are still running: open them from ☰ or with their shortcuts (Alt+1 for desk 1).'),
  });

  const labels = new CSS2DRenderer();
  labels.setSize(innerWidth, innerHeight);
  Object.assign(labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  stage.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x161412, 45, 90);

  const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.1, 200);
  const HOME_VIEW = { pos: new THREE.Vector3(3.5, 14, 16), target: new THREE.Vector3(-0.5, 0.6, -3.5) };
  /** @type {import('./camera-moves.js').View} the start view as it was last used */
  let startView = HOME_VIEW;
  const homeView = () => (startView = fitView(HOME_VIEW, innerWidth / innerHeight));
  camera.position.copy(homeView().pos);

  // Listens on the stage, not on the canvas: a drag or the wheel must also work
  // when the pointer is on a name tag, and the tags cover much of the office.
  const controls = new OrbitControls(camera, stage);
  controls.target.copy(HOME_VIEW.target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  // All the way around (the walls in the way are hidden, see hideWalls()), and
  // over the whole floor: right or middle button, or Shift + drag.
  controls.screenSpacePanning = false; // along the floor, not up and down
  controls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
  controls.zoomToCursor = true;
  controls.minDistance = 4;
  controls.maxDistance = 40;
  controls.minPolarAngle = 0.05;
  controls.maxPolarAngle = 1.5; // just above the floor
  controls.rotateSpeed = 0.6;
  // The mouse handlers update the camera themselves, so the update() in the
  // render loop can find nothing new: without this the wheel zoom was not drawn.
  controls.addEventListener('change', markDirty);
  controls.update();

  // ---- light: a calm evening office (dark mode)
  scene.add(new THREE.HemisphereLight(0xc9d4e8, 0x2a221c, 1.3));
  const sun = new THREE.DirectionalLight(0xffe0bd, 1.55);
  sun.position.set(-10, 17, 6);
  sun.target.position.set(1, 0, -5);
  sun.castShadow = !SOFT;
  sun.shadow.mapSize.setScalar(SOFT ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -19, right: 19, top: 17, bottom: -17, near: 1, far: 50 });
  sun.shadow.bias = -0.0004;
  sun.shadow.radius = 4;
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(0x8fa6cf, 0.35);
  fill.position.set(12, 8, 14);
  scene.add(fill);

  // ---- materials
  /**
   * @param {THREE.ColorRepresentation} color
   * @param {{ roughness?: number, metalness?: number, flatShading?: boolean, map?: THREE.Texture }} [extra]
   * @returns {OfficeMaterial}
   */
  const mat = (color, extra = {}) => {
    if (SOFT) { // Lambert is far cheaper per pixel when there is no GPU
      const { roughness, metalness, ...rest } = extra;
      return new THREE.MeshLambertMaterial({ color, ...rest });
    }
    return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra });
  };
  const M = {
    wallBack: mat(0x3a3430), wallSide: mat(0x332e2a), trim: mat(0x4a423b),
    deskTop: mat(0x7a5f45, { roughness: 0.7 }), deskLeg: mat(0x57514a, { roughness: 0.5 }),
    monitor: mat(0x1e1c1a, { roughness: 0.45 }), keyboard: mat(0x5a554e), chair: mat(0x55606e),
    chairDark: mat(0x3a3f46), pot: mat(0x9a6450), potDark: mat(0x7a4c3c),
    leaf: mat(0x6f8f66, { flatShading: true }), leafDark: mat(0x55724e, { flatShading: true }),
    frame: mat(0x4d4640, { roughness: 0.6 }),
    shelf: mat(0x6e5238), glass: new THREE.MeshBasicMaterial({ color: 0x1d2a3f }),
    clockFace: mat(0xd8cfc2), clockInk: mat(0x2b2724),
  };

  /** @param {number} w @param {number} h @param {number} d @param {THREE.Material} material */
  function box(w, h, d, material, r = 0) {
    const g = r > 0 ? new RoundedBoxGeometry(w, h, d, 3, r) : new THREE.BoxGeometry(w, h, d);
    const m = new THREE.Mesh(g, material);
    m.castShadow = true; m.receiveShadow = true;
    return m;
  }
  /** @template {THREE.Object3D} T @param {T} obj @param {number} x @param {number} y @param {number} z */
  function at(obj, x, y, z) { obj.position.set(x, y, z); return obj; }

  // ---- room
  const ROOM = { minX: -13, maxX: 13, minZ: -15.1, maxZ: 7.5 };
  // The walls, with what hangs on them. Seen from outside, a wall would hide
  // the whole office, so it is not drawn then.
  const backWall = new THREE.Group(), leftWall = new THREE.Group();
  scene.add(backWall, leftWall);
  function hideWalls() {
    backWall.visible = camera.position.z > ROOM.minZ;
    leftWall.visible = camera.position.x > ROOM.minX;
  }
  // Canvases used as textures are kept in normal memory. On the GPU their picture
  // would be lost in a graphics crash, and the floor would come back black.
  /** @type {CanvasRenderingContext2DSettings} */
  const IN_MEMORY = { willReadFrequently: true };
  // getContext('2d') below is on a new canvas: it has no other kind of context,
  // so it does not give null.

  function floorTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 1024;
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d', IN_MEMORY));
    const planks = 8;
    const h = c.height / planks;
    for (let row = 0; row < planks; row++) {
      let x = -((row * 337) % 512);
      while (x < c.width) {
        const len = 380 + ((row * 131 + x * 7) % 260);
        const l = 78 + ((row * 17 + Math.abs(x) * 3) % 9) - 4;
        g.fillStyle = `hsl(28, 24%, ${l - 50}%)`;
        g.fillRect(x, row * h, len, h);
        g.fillStyle = 'rgba(0, 0, 0, .10)';
        for (let k = 0; k < 6; k++) g.fillRect(x, row * h + 6 + k * (h / 6), len, 1);
        g.fillStyle = 'rgba(110, 80, 50, .35)';
        g.fillRect(x, row * h, 2, h);
        x += len;
      }
      g.fillStyle = 'rgba(110, 80, 50, .35)';
      g.fillRect(0, row * h, c.width, 2);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(3, 8 / 3); // 8.5 units of floor per repeat, as wide as the planks were
    t.anisotropy = 8;
    return t;
  }
  {
    const w = ROOM.maxX - ROOM.minX, d = ROOM.maxZ - ROOM.minZ;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat(0xffffff, { map: floorTexture(), roughness: 0.8 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set((ROOM.minX + ROOM.maxX) / 2, 0, (ROOM.minZ + ROOM.maxZ) / 2);
    floor.receiveShadow = true;
    scene.add(floor);
    // floor edge, so the room reads like a diorama
    scene.add(at(box(w + 0.4, 0.4, d + 0.4, M.trim), floor.position.x, -0.21, floor.position.z));

    const H = 6;
    const back = at(box(w + 0.4, H, 0.4, M.wallBack), floor.position.x, H / 2, ROOM.minZ - 0.2);
    const left = at(box(0.4, H, d, M.wallSide), ROOM.minX - 0.2, H / 2, floor.position.z);
    backWall.add(back, at(box(w, 0.22, 0.06, M.trim), floor.position.x, 0.11, ROOM.minZ + 0.03));
    leftWall.add(left, at(box(0.06, 0.22, d, M.trim), ROOM.minX + 0.03, 0.11, floor.position.z));

    // windows on the back wall
    for (const x of [-7, 0, 7]) {
      const win = new THREE.Group();
      win.add(at(box(3.6, 2.9, 0.12, M.frame), 0, 0, 0));
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(3.3, 2.6), M.glass);
      glass.position.z = 0.07;
      win.add(glass);
      win.add(at(box(0.08, 2.6, 0.06, M.frame), 0, 0, 0.1));
      win.add(at(box(3.3, 0.08, 0.06, M.frame), 0, 0.2, 0.1));
      win.add(at(box(3.9, 0.12, 0.35, M.frame), 0, -1.5, 0.15));
      win.position.set(x, 3.3, ROOM.minZ + 0.06);
      backWall.add(win);
    }
  }

  // ---- decor: plants, bookshelf, clock, water cooler
  /** @param {number} x @param {number} z */
  function plant(x, z, s = 1) {
    const g = new THREE.Group();
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.32, 0.8, 20), M.pot);
    pot.position.y = 0.4; pot.castShadow = pot.receiveShadow = true;
    g.add(pot);
    /** @type {THREE.Object3D} */ (g.add(at(new THREE.Mesh(new THREE.TorusGeometry(0.41, 0.05, 8, 24), M.potDark), 0, 0.8, 0)).children.at(-1)).rotation.x = Math.PI / 2; // the one just added
    const leaves = [[0, 1.5, 0, 0.55], [0.3, 1.2, 0.15, 0.42], [-0.28, 1.3, -0.1, 0.45], [0.05, 1.95, 0.05, 0.4], [-0.1, 1.1, 0.3, 0.35]];
    leaves.forEach(([lx, ly, lz, r], i) => {
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 0), i % 2 ? M.leafDark : M.leaf);
      m.position.set(lx, ly, lz); m.rotation.set(i, i * 2, 0); m.castShadow = true;
      g.add(m);
    });
    g.position.set(x, 0, z); g.scale.setScalar(s);
    scene.add(g);
  }
  plant(-11.8, -14, 1.15); plant(11.8, -14, 1.0); plant(-11.8, 6.4, 0.9); plant(5.3, -14.2, 0.75);

  // a bookshelf against the left wall
  /** @param {number} z */
  function bookshelf(z) {
    const g = new THREE.Group();
    const W = 3.4, H = 3.2, D = 0.8;
    g.add(at(box(D, H, 0.1, M.shelf), 0, H / 2, -W / 2));
    g.add(at(box(D, H, 0.1, M.shelf), 0, H / 2, W / 2));
    const bookColors = [0xd97757, 0x7c9cb8, 0x8fa98c, 0xd4a85a, 0xa78bb5, 0xc98b95, 0xeae0cf, 0x6fa3a0];
    for (let i = 0; i < 4; i++) {
      const y = 0.1 + i * 1.0;
      g.add(at(box(D, 0.08, W, M.shelf), 0, y, 0));
      if (i === 3) break;
      let z = -W / 2 + 0.15;
      let k = i * 3;
      while (z < W / 2 - 0.35) {
        const bw = 0.12 + ((k * 7) % 5) * 0.03;
        const bh = 0.55 + ((k * 13) % 4) * 0.08;
        const b = box(0.55, bh, bw, mat(bookColors[k % bookColors.length]));
        b.position.set(0.05, y + 0.04 + bh / 2, z + bw / 2);
        if (k % 9 === 4) { b.rotation.x = 0.18; b.position.z += 0.05; }
        g.add(b);
        z += bw + 0.02; k++;
      }
    }
    g.position.set(ROOM.minX + D / 2 + 0.05, 0, z);
    scene.add(g);
  }
  bookshelf(-1.4); bookshelf(-8.6);

  // clock on the back wall (shows the real time)
  const clock = new THREE.Group();
  {
    const face = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 0.08, 40), M.clockFace);
    face.rotation.x = Math.PI / 2;
    clock.add(face);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.06, 10, 40), M.monitor);
    clock.add(rim);
    for (let i = 0; i < 12; i++) {
      const t = new THREE.Mesh(new THREE.BoxGeometry(0.04, i % 3 ? 0.08 : 0.15, 0.02), M.clockInk);
      const a = (i / 12) * Math.PI * 2;
      t.position.set(Math.sin(a) * 0.62, Math.cos(a) * 0.62, 0.05);
      t.rotation.z = -a;
      clock.add(t);
    }
    /** @param {number} len @param {number} w @param {THREE.ColorRepresentation} color */
    const hand = (len, w, color) => {
      const pivot = new THREE.Group();
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, len, 0.02), mat(color));
      m.position.y = len / 2 - 0.05;
      pivot.add(m); pivot.position.z = 0.07;
      clock.add(pivot);
      return pivot;
    };
    clock.userData.h = hand(0.38, 0.06, 0x3b3632);
    clock.userData.m = hand(0.55, 0.04, 0x3b3632);
    clock.position.set(-3.5, 4.4, ROOM.minZ + 0.1);
    backWall.add(clock);
  }
  function tickClock() {
    const d = new Date();
    const m = d.getMinutes() + d.getSeconds() / 60;
    const h = (d.getHours() % 12) + m / 60;
    clock.userData.m.rotation.z = -(m / 60) * Math.PI * 2;
    clock.userData.h.rotation.z = -(h / 12) * Math.PI * 2;
  }

  {
    // water cooler in the corner
    const g = new THREE.Group();
    g.add(at(box(0.8, 1.3, 0.8, M.frame, 0.06), 0, 0.65, 0));
    const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.8, 20),
      new THREE.MeshStandardMaterial({ color: 0xa9cde0, transparent: true, opacity: 0.75, roughness: 0.2 }));
    bottle.position.y = 1.72;
    g.add(bottle);
    g.position.set(11.8, 0, -4.5);
    scene.add(g);
  }

  // ---- desks and employees
  const COLS = [-8.4, -4.2, 0, 4.2, 8.4];
  const ROWS = [1.0, -4.6, -10.2]; // front, middle, back
  /** @type {THREE.Mesh[]} */
  const pickables = [];
  /** @type {DeskView[]} */
  const desks = []; // per slot: { group, screen, tagWrap, tag, char, data, ... }

  /** @returns {import('../types.js').DeskScreen} */
  function makeScreen() {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 150;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return { canvas: c, ctx: /** @type {CanvasRenderingContext2D} */ (c.getContext('2d', IN_MEMORY)), tex, lines: [], t: 0, last: '' };
  }

  // Where a desk on this place stands (office-layout.js numbers the places).
  /** @param {number} place */
  function placePosition(place) {
    const { row, col } = placeCell(place);
    return new THREE.Vector3(COLS[col], 0, ROWS[row]);
  }

  const tagPoint = new THREE.Vector3(); // used again for every tag
  /** @param {number} slot @returns {DeskView} */
  function buildDesk(slot) {
    const group = new THREE.Group();
    group.position.copy(placePosition(slot)); // arrange() places it at the first load

    // table
    group.add(at(box(2.9, 0.1, 1.35, M.deskTop, 0.03), 0, 0.95, 0));
    for (const sx of [-1.3, 1.3]) group.add(at(box(0.08, 0.9, 1.15, M.deskLeg), sx, 0.45, 0));
    group.add(at(box(2.5, 0.5, 0.05, M.deskLeg), 0, 0.62, -0.5));

    // monitor facing the chair (+z)
    const screen = makeScreen();
    group.add(at(box(0.1, 0.35, 0.1, M.monitor), 0, 1.17, -0.35));
    group.add(at(box(0.5, 0.04, 0.3, M.monitor, 0.015), 0, 1.02, -0.35));
    group.add(at(box(1.35, 0.82, 0.07, M.monitor, 0.03), 0, 1.68, -0.38));
    const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.24, 0.72),
      new THREE.MeshBasicMaterial({ map: screen.tex, toneMapped: false }));
    screenMesh.position.set(0, 1.68, -0.34);
    group.add(screenMesh);

    // keyboard + mug
    group.add(at(box(0.9, 0.04, 0.3, M.keyboard, 0.015), -0.05, 1.02, 0.22));
    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.07, 0.18, 14), mat(0x8a8178));
    mug.position.set(0.95, 1.09, 0.05); mug.castShadow = true;
    group.add(mug);

    // chair
    const chair = new THREE.Group();
    chair.add(at(box(0.85, 0.12, 0.8, M.chair, 0.05), 0, 0.62, 0));
    chair.add(at(box(0.85, 0.55, 0.1, M.chair, 0.05), 0, 0.92, 0.38));
    chair.add(at(box(0.08, 0.5, 0.08, M.chairDark), 0, 0.33, 0));
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.05, 5), M.chairDark);
    base.position.y = 0.06; base.castShadow = true;
    chair.add(base);
    chair.position.set(0, 0, 1.05);
    group.add(chair);

    // invisible, generous hit box: clicking anywhere on the desk opens it
    const hit = new THREE.Mesh(new THREE.BoxGeometry(3.0, 2.8, 2.6), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.set(0, 1.4, 0.4);
    hit.userData.slot = slot;
    group.add(hit);
    pickables.push(hit);

    // name tag
    const tagWrap = document.createElement('div');
    tagWrap.className = 'tag-wrap';
    tagWrap.dataset.slot = String(slot); // createPicking() reads it
    const tag = document.createElement('div');
    tag.className = 'tag empty';
    tagWrap.appendChild(tag);
    tag.addEventListener('pointerenter', () => setHover(slot));
    tag.addEventListener('pointerleave', () => setHover(null));
    const label = new CSS2DObject(tagWrap);
    label.position.set(0, 2.95, 1.05);
    label.center.set(0.5, 1);
    group.add(label);

    /** @type {DeskView} */
    const desk = { slot, group, chair, screen, tagWrap, tag, label, char: null, data: null, mug };
    // A tag is centred over its desk, so a wide one on the first place would
    // have its star outside the window: move it in from the left edge, by at
    // most half its width (then it leaves the window with its desk). `translate`
    // adds to the transform CSS2DRenderer writes, and its % is the tag's
    // width: nothing is measured, and it holds when a badge widens the tag.
    label.onAfterRender = (_renderer, _scene, cam) => {
      let move = '';
      if (desk.data && isStarred(desk.data)) {
        const x = (tagPoint.setFromMatrixPosition(label.matrixWorld).project(cam).x + 1) / 2 * innerWidth;
        move = `clamp(0px, calc(50% + ${(STAR_ROOM - x).toFixed(1)}px), 50%)`;
      }
      if (move !== tagMove) tagWrap.style.translate = tagMove = move;
    };
    let tagMove = '';

    scene.add(group);
    return desk;
  }

  for (let i = 0; i < DESKS; i++) desks.push(buildDesk(i));

  // ---- project groups: a floor mat per run, a label per group, desks moved
  // to their places (office-layout.js decides; arrange() draws it).
  const matMats = PALETTE.map((p) => mat(p.floor)); // made once, shared by every rebuild
  // A rim in the group's colour around its mat: some floor colours are close to
  // the wood, and the rim still shows where the group ends.
  const rimMats = PALETTE.map((p) => mat(new THREE.Color(p.chip).multiplyScalar(0.5)));
  const freeMat = mat(FREE_FLOOR);
  const mats = new THREE.Group();
  scene.add(mats);
  const MAT_Y = 0.02, MAT_H = 0.04;
  const MAT_D = 4.4;
  /** @param {number} row */
  const matZ = (row) => ROWS[row] + 0.6; // the middle of the mats in a row: a chair needs more room than a monitor
  /** @type {HTMLElement[]} labels of the last arrange(), to take them away */
  let projLabels = [];
  // Where each desk is going: flyToDesk() aims here, not at a desk half way.
  const targets = desks.map((d) => d.group.position.clone());
  const GLIDE_MS = 450;
  /** @type {{ t0: number, from: THREE.Vector3[] } | null} */
  let glide = null;

  const RIM = 0.07; // how far the rim shows around a mat
  /** @param {number} w @param {number} d @param {OfficeMaterial} material @param {number} x @param {number} z @param {OfficeMaterial} [rim] */
  function addMat(w, d, material, x, z, rim) {
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, MAT_H, d, 2, 0.02), material);
    m.position.set(x, MAT_Y, z);
    m.receiveShadow = true;
    mats.add(m);
    if (!rim) return;
    // wider and lower than the mat, so only its edge shows
    const r = new THREE.Mesh(new RoundedBoxGeometry(w + 2 * RIM, MAT_H / 2, d + 2 * RIM, 2, 0.01), rim);
    r.position.set(x, MAT_Y - MAT_H / 4, z);
    r.receiveShadow = true;
    mats.add(r);
  }
  // Left and right edge of the mat over columns first..last: neighbouring mats
  // in a row stay 0.5 apart.
  /** @param {number} first @param {number} last */
  const matEdges = (first, last) => [COLS[first] - 2.1 + 0.25, COLS[last] + 2.1 - 0.25];

  /**
   * Put the desks on their places and draw the mats and labels.
   * @param {import('../types.js').OfficeLayout} layout
   * @param {{ glide: boolean, title: (g: import('../types.js').LayoutGroup) => string }} opts
   *   glide: move the desks there in 450 ms; else at once.
   */
  function arrange(layout, { glide: animate, title }) {
    // mats: rebuilt at once
    for (const m of /** @type {THREE.Mesh[]} */ ([...mats.children])) { m.geometry.dispose(); mats.remove(m); }
    for (const r of layout.runs) {
      const [x0, x1] = matEdges(r.firstCol, r.lastCol);
      const c = r.group === null ? null : layout.groups[r.group].color;
      addMat(x1 - x0, MAT_D, c === null ? freeMat : matMats[c], (x0 + x1) / 2, matZ(r.row), c === null ? undefined : rimMats[c]);
    }
    for (const g of layout.groups) {
      for (const c of g.connectors) {
        const [x0, x1] = matEdges(c.firstCol, c.lastCol);
        const z0 = matZ(c.row + 1) + MAT_D / 2, z1 = matZ(c.row) - MAT_D / 2; // the gap between the two rows
        addMat(x1 - x0, z1 - z0, matMats[g.color], (x0 + x1) / 2, (z0 + z1) / 2, rimMats[g.color]); // its rim ends under the two mats
      }
    }

    // labels: one per group, on its first run
    for (const el of projLabels) el.remove();
    projLabels = [];
    for (const d of desks) d.proj = '';
    for (const g of layout.groups) {
      const chip = PALETTE[g.color].chip;
      for (const s of g.slots) desks[s].proj = chip;
      const el = document.createElement('div');
      el.className = 'proj-label';
      el.style.setProperty('--proj', chip);
      el.textContent = g.text;
      el.title = title(g);
      projLabels.push(el);
      // Stacked right above the name tag of one of its desks (labelSlot): a label on the floor in front of the front
      // row ended up far from its desks on screen.
      const wrap = desks[g.labelSlot].tagWrap;
      wrap.insertBefore(el, wrap.firstChild);
    }

    // desks: glide to the new places, or go there at once
    layDown(); // a desk in your hand goes to its place too
    desks.forEach((d, slot) => targets[slot].copy(placePosition(layout.placeOfSlot[slot])));
    settle(animate);
  }
  // Move the desks from where they are to their places.
  /** @param {boolean} animate */
  function settle(animate) {
    if (animate && desks.some((d, slot) => !d.group.position.equals(targets[slot]))) {
      glide = { t0: performance.now(), from: desks.map((d) => d.group.position.clone()) };
    } else {
      glide = null;
      desks.forEach((d, slot) => d.group.position.copy(targets[slot]));
    }
    markDirty();
  }
  /** @param {number} now */
  function stepGlide(now) {
    if (!glide) return;
    const k = Math.min(1, (now - glide.t0) / GLIDE_MS);
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; // ease-in-out
    const from = glide.from;
    desks.forEach((d, slot) => d.group.position.lerpVectors(from[slot], targets[slot], e));
    if (k < 1) return;
    // Exactly on the place: the lerp can end a last bit off (-8.4 → 4.2 gives
    // 4.200000000000001), and the next arrange() would glide over that.
    desks.forEach((d, slot) => d.group.position.copy(targets[slot]));
    glide = null;
    markDirty();
  }

  // ---- moving a desk by hand (createDeskMoving() reads the pointer)
  // The desk in your hand, and the place it goes to when you let go.
  /** @type {{ slot: number, place: number } | null} */
  let lifted = null;
  // Shows that place on the floor.
  const dropMark = new THREE.Mesh(new THREE.PlaneGeometry(3.7, MAT_D),
    new THREE.MeshBasicMaterial({ color: 0xf3e6d2, transparent: true, opacity: 0.28, depthWrite: false, toneMapped: false }));
  dropMark.rotation.x = -Math.PI / 2;
  dropMark.visible = false;
  scene.add(dropMark);

  /** @param {number} slot @param {number} x @param {number} z */
  function carryDesk(slot, x, z) {
    if (!lifted) settle(false); // a glide would pull the desk out of your hand
    const p = desks[slot].group.position;
    p.set(THREE.MathUtils.clamp(x, ROOM.minX, ROOM.maxX), LIFT, THREE.MathUtils.clamp(z, ROOM.minZ, ROOM.maxZ));
    let place = 0;
    for (let i = 1; i < PLACES; i++) {
      if (placePosition(i).distanceTo(p) < placePosition(place).distanceTo(p)) place = i;
    }
    lifted = { slot, place };
    desks[slot].label.renderOrder = 1; // its tag in front of the others
    const to = placePosition(place);
    dropMark.position.set(to.x, MAT_Y + MAT_H, to.z + 0.6); // + 0.6: as matZ()
    dropMark.visible = true;
    markDirty();
  }
  function layDown() {
    if (lifted) desks[lifted.slot].label.renderOrder = 0;
    lifted = null;
    dropMark.visible = false;
  }
  // Let go of the desk. It stays where it is until arrange() or putBack().
  /** @returns {{ slot: number, place: number } | null} */
  function dropDesk() {
    const was = lifted;
    layDown();
    markDirty();
    return was;
  }
  // A desk that was let go goes to its place, unless arrange() moves it already.
  function putBack() {
    dropDesk();
    if (!glide) settle(!SOFT && ui.currentSlot === null);
  }

  // ---- the employee: a Claude spark head on a soft body
  const sparkGeo = (() => {
    const g = new THREE.ExtrudeGeometry(sparkShape(SPARK, 0.5), {
      depth: 0.07, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.02, bevelSegments: 3, curveSegments: 6,
    });
    g.center();
    return g;
  })();

  // ---- status marks around the head (unlit materials: cheap, fine without a GPU)
  // Working: a bright arc that runs around the head over a faint track.
  const RING_R = 0.6; // in head units; the spark itself reaches ~0.53
  const ringTrackGeo = new THREE.TorusGeometry(RING_R, 0.018, 6, 48);
  const ringArcGeo = new THREE.TorusGeometry(RING_R, 0.035, 6, 40, Math.PI * 1.25);
  const ringTrackMat = new THREE.MeshBasicMaterial({ color: 0xf3e6d2, transparent: true, opacity: 0.16, depthWrite: false, toneMapped: false });

  // Unread: a yellow speech bubble with "!" above the head. One shared texture.
  const unreadTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    g.beginPath();
    g.ellipse(64, 56, 50, 42, 0, 0, Math.PI * 2);
    g.moveTo(34, 84); g.lineTo(22, 118); g.lineTo(60, 96);
    g.closePath();
    g.fillStyle = '#f2c14e'; g.fill();
    g.lineWidth = 6; g.strokeStyle = '#3a2a10'; g.stroke();
    g.fillStyle = '#2a1e0a';
    g.beginPath(); g.roundRect(56, 24, 16, 38, 8); g.fill();
    g.beginPath(); g.arc(64, 76, 8.5, 0, Math.PI * 2); g.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  })();
  const unreadMat = new THREE.SpriteMaterial({ map: unreadTex, toneMapped: false });

  /** @param {THREE.ColorRepresentation | undefined} color undefined (a desk without a colour in state.json): white. @returns {Employee} */
  function makeEmployee(color) {
    const base = new THREE.Color(color);
    const bodyColor = base.clone().lerp(new THREE.Color(0xd8d0c4), 0.3);
    const root = new THREE.Group();

    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.38, 6, 16), mat(bodyColor, { roughness: 0.7 }));
    body.position.y = 1.05; body.castShadow = true;
    root.add(body);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.2, 10), mat(bodyColor));
    neck.position.y = 1.5;
    root.add(neck);

    const arms = [-1, 1].map((side) => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.3, 1.22, -0.05);
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.42, 4, 8), mat(bodyColor));
      arm.position.set(0, -0.08, -0.26);
      arm.rotation.x = Math.PI / 2 - 0.35;
      arm.castShadow = true;
      pivot.add(arm);
      root.add(pivot);
      return pivot;
    });

    // head: always turns to face you (y), spins in its own plane while thinking (z)
    const headYaw = new THREE.Group();
    headYaw.position.y = 1.95;
    headYaw.scale.setScalar(1.35);
    const head = new THREE.Mesh(sparkGeo, mat(base, { roughness: 0.55 }));
    head.castShadow = true;
    headYaw.add(head);
    root.add(headYaw);

    // marks: hidden until the status asks for them (see animateEmployee)
    const ring = new THREE.Group();
    ring.add(new THREE.Mesh(ringTrackGeo, ringTrackMat));
    const arcColor = base.clone().lerp(new THREE.Color(0xffffff), 0.35);
    const arc = new THREE.Mesh(ringArcGeo, new THREE.MeshBasicMaterial({ color: arcColor, toneMapped: false }));
    ring.add(arc);
    ring.position.z = 0.02;
    ring.visible = false;
    headYaw.add(ring);
    const unread = new THREE.Sprite(unreadMat);
    unread.position.set(0.66, 0.18, 0.1); // beside the head, like a speech bubble
    unread.scale.setScalar(0.001);
    unread.visible = false;
    headYaw.add(unread);

    root.position.set(0, 0, 1.0);
    root.scale.setScalar(0.001);
    return { root, body, arms, headYaw, head, ring, arc, unread, ringK: 0, unreadK: 0, phase: Math.random() * 10, appear: 0, leaving: false };
  }
  /** @type {Employee[]} */
  const leaving = []; // employees whose desk was freed: they shrink away in the render loop

  // ---- monitor screens
  /** @param {DeskView} desk @param {number} now */
  function drawScreen(desk, now) {
    const { ctx, canvas, tex } = desk.screen;
    // null only for an empty desk, and that returns before a field is read without ?.
    const d = /** @type {import('../types.js').PublicDesk} */ (desk.data);
    const status = deskStatus(d);
    const W = canvas.width, H = canvas.height;
    const blink = Math.floor(now / 530) % 2;
    const key = status === 'working' ? Math.floor(now / 110) : `${status}|${d?.id}|${blink}`;
    if (key === desk.screen.last) return;
    desk.screen.last = key;

    if (status === 'empty') {
      ctx.fillStyle = '#1d1b19'; ctx.fillRect(0, 0, W, H);
      tex.needsUpdate = true; return;
    }
    ctx.fillStyle = status === 'sleeping' ? '#25221f' : '#2b2724';
    ctx.fillRect(0, 0, W, H);
    // @ts-expect-error a desk from state.json may have no colour: the canvas ignores undefined
    ctx.fillStyle = d.color;
    ctx.fillRect(0, 0, W, 14);
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.font = 'bold 10px Ubuntu, sans-serif';
    ctx.fillText(d.name.slice(0, 28), 8, 10.5);

    if (status === 'sleeping') {
      ctx.fillStyle = 'rgba(255,255,255,.35)';
      ctx.font = '600 22px Ubuntu, sans-serif';
      ctx.fillText('z z z', W / 2 - 28, H / 2 + 14);
    } else {
      const lines = desk.screen.lines;
      if (status === 'working') {
        lines.push({ indent: (Math.random() * 4) | 0, len: 20 + Math.random() * 120, hue: Math.random() });
        if (lines.length > 11) lines.shift();
      }
      lines.forEach((l, i) => {
        // @ts-expect-error a desk from state.json may have no colour: the canvas ignores undefined
        ctx.fillStyle = l.hue < 0.33 ? d.color : l.hue < 0.66 ? '#b8ad9e' : '#e8dfd2';
        ctx.globalAlpha = 0.55 + 0.45 * (i / lines.length);
        ctx.fillRect(10 + l.indent * 12, 22 + i * 10, l.len, 5);
      });
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#e8dfd2';
      ctx.font = 'bold 11px monospace';
      const y = H - 12;
      ctx.fillText('>', 10, y + 4);
      if (blink || status === 'working') ctx.fillRect(22, y - 5, 7, 11);
    }
    tex.needsUpdate = true;
  }

  // ---- camera moves (the rules are in camera-moves.js)
  /** @typedef {import('./camera-moves.js').View} View */
  /** @type {{ from: View, to: View, t0: number, ms: number } | null} */
  let tween = null;
  const viewMemory = createViewMemory(homeView);
  /** @returns {View} */
  const currentView = () => ({ pos: camera.position.clone(), target: controls.target.clone() });
  /** @param {View} to */
  function flyTo(to, ms = 650) {
    tween = { from: currentView(), to, t0: performance.now(), ms };
    // Use up what is left of the last drag, else it pushes the flight off its
    // goal. It moves the camera, but the flight sets it again in the next frame.
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = true;
  }
  /** @param {number} now */
  function stepTween(now) {
    if (!tween) return;
    const k = Math.min(1, (now - tween.t0) / tween.ms);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    const v = viewBetween(tween.from, tween.to, e);
    camera.position.copy(v.pos);
    controls.target.copy(v.target);
    if (k < 1) return;
    stopFlight();
    refitStart(); // the window may have changed during the flight
  }
  function stopFlight() {
    tween = null;
    viewMemory.landed();
  }
  /** @param {number} slot */
  function flyToDesk(slot) {
    if (lifted) putBack(); // opened with a shortcut while you moved a desk
    const g = targets[slot]; // during a glide: where the desk is going
    viewMemory.leave(currentView());
    flyTo({ pos: new THREE.Vector3(g.x + 1.2, 3.6, g.z + 4.6), target: new THREE.Vector3(g.x, 1.5, g.z + 0.4) });
  }
  // Is this the start view, not one you moved to?
  /** @param {View} v */
  const isStart = ({ pos, target }) =>
    Math.hypot(pos.x - startView.pos.x, pos.y - startView.pos.y, pos.z - startView.pos.z) < 0.01 &&
    Math.hypot(target.x - startView.target.x, target.y - startView.target.y, target.z - startView.target.z) < 0.01;
  function flyBack() {
    const v = viewMemory.back();
    flyTo(isStart(v) ? viewMemory.goHome() : v, 700); // the window may have another shape now
  }
  // The window has another shape: the start view must still show every desk.
  function refitStart() {
    if (tween || !isStart(currentView())) return;
    const v = homeView();
    camera.position.copy(v.pos);
    controls.target.copy(v.target);
  }
  function flyHome() { flyTo(viewMemory.goHome(), 700); }

  // Moving by hand ends a flight at once: the camera must not pull against you.
  // Not on a mere press: a click on a desk during the flight back is no move.
  /** @type {{ x: number, y: number } | null} */
  let pressedAt = null;
  stage.addEventListener('pointerdown', (e) => { pressedAt = { x: e.clientX, y: e.clientY }; });
  stage.addEventListener('pointermove', (e) => {
    if (tween && e.buttons && pressedAt && Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) > CLICK_PX) stopFlight();
  });
  stage.addEventListener('wheel', () => { if (tween) stopFlight(); }, { passive: true });

  /** @type {Set<string>} the arrow and W A S D keys held down */
  const heldKeys = new Set();
  addEventListener('keydown', (e) => {
    if (ui.currentSlot !== null || !$('modal').hidden || e.ctrlKey || e.altKey || e.metaKey) return;
    // Not while typing, and the sidebar scrolls with the arrows.
    if (e.target instanceof Element && e.target.closest('input, textarea, select, #drawer')) return;
    if (e.code === 'Home') { e.preventDefault(); flyHome(); }
    if (!isMoveKey(e.code)) return;
    e.preventDefault();
    if (tween) stopFlight();
    heldKeys.add(e.code);
  });
  addEventListener('keyup', (e) => { heldKeys.delete(e.code); });
  addEventListener('blur', () => heldKeys.clear()); // the keyup goes to the other window

  /** @param {{ x: number, z: number }} step */
  function shiftView({ x, z }) {
    camera.position.x += x; camera.position.z += z;
    controls.target.x += x; controls.target.z += z;
  }
  // One frame of the camera; true when it moved.
  /** @param {number} dt seconds since the last frame */
  function stepCamera(dt) {
    if (ui.currentSlot !== null || !$('modal').hidden) heldKeys.clear();
    if (heldKeys.size) shiftView(keyStep(heldKeys, currentView(), dt));
    const moved = controls.update();
    shiftView(backInside(controls.target, ROOM));
    hideWalls();
    return moved;
  }

  return {
    renderer, labels, scene, camera, controls, desks, pickables, leaving,
    makeEmployee, tickClock, drawScreen, stepTween, stepCamera, flyToDesk, flyBack, flyHome, refitStart, arrange, stepGlide,
    carryDesk, dropDesk, putBack,
    get lifted() { return lifted; },
    get tween() { return tween; },
    get glide() { return glide; },
  };
}

// ===================================================================
//  Picking (click a desk / an employee)
// ===================================================================
/**
 * @param {Pick<World, 'renderer' | 'camera' | 'pickables'>} world
 * @param {{ setHover: (slot: number | null) => void, openDesk: (slot: number) => void }} opts
 */
export function createPicking({ renderer, camera, pickables }, { setHover, openDesk }) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  /** @type {{ x: number, y: number, tag: Element | null } | null} */
  let downAt = null;

  /** @param {PointerEvent} ev @returns {number | null} */
  function pickSlot(ev) {
    const r = renderer.domElement.getBoundingClientRect();
    pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(pickables, false)[0];
    return hit ? hit.object.userData.slot : null;
  }
  // On the stage, so name tags count too. A tag gets no click event of its own:
  // OrbitControls captures the pointer on the stage, so a drag can start on a tag.
  const stage = $('stage');
  stage.addEventListener('pointerdown', (e) => {
    downAt = { x: e.clientX, y: e.clientY, tag: e.target instanceof Element ? e.target.closest('.tag, .proj-label') : null };
  });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (ui.currentSlot !== null || e.buttons) return;
    setHover(pickSlot(e));
  });
  stage.addEventListener('pointerup', (e) => {
    const down = downAt;
    downAt = null;
    if (e.button !== 0 || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_PX) return;
    if (down.tag?.matches('.proj-label')) return; // names a group, opens nothing
    const wrap = /** @type {HTMLElement | null | undefined} */ (down.tag?.closest('.tag-wrap'));
    const slot = wrap ? Number(wrap.dataset.slot) : pickSlot(e);
    if (slot !== null) openDesk(slot);
  });
}

// ===================================================================
//  Moving a desk by hand (drag the grip on its name tag)
// ===================================================================
/**
 * @param {World} world
 * @param {{ openDesk: (slot: number) => void, moveDesk: (slot: number, place: number) => void }} opts
 */
export function createDeskMoving(world, { openDesk, moveDesk }) {
  const { renderer, camera, desks } = world;
  const raycaster = new THREE.Raycaster();
  // x, y: where you pressed. dx, dy: from there to the point the tag hangs on,
  // in pixels: a tag has the same size everywhere, so the grip stays under the pointer.
  /** @type {{ x: number, y: number, dx: number, dy: number, moving: boolean } | null} */
  let drag = null;

  // Where the point a tag hangs on is on the screen.
  /** @param {DeskView} desk */
  function anchorOf({ group, label }) {
    const r = renderer.domElement.getBoundingClientRect();
    const v = group.position.clone().add(label.position).project(camera);
    return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
  }
  // The point at this height that shows at x, y on the screen. null: above the horizon.
  /** @param {number} x @param {number} y @param {number} height */
  function pointAt(x, y, height) {
    const r = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
    return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -height), new THREE.Vector3());
  }

  for (const desk of desks) {
    const { tag, slot, label } = desk;
    // Listens on the tag: the grip in it is drawn anew when the tag changes.
    tag.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !(e.target instanceof Element) || !e.target.closest('.tag-grip')) return;
      e.stopPropagation(); // else the stage turns the camera
      tag.setPointerCapture(e.pointerId);
      const a = anchorOf(desk);
      drag = { x: e.clientX, y: e.clientY, dx: a.x - e.clientX, dy: a.y - e.clientY, moving: false };
    });
    tag.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (ui.currentSlot !== null) { stop(); return; } // a shortcut opened a desk meanwhile
      if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= CLICK_PX) return;
      if (drag.moving && !world.lifted) { stop(); return; } // the desks were arranged anew meanwhile
      const p = pointAt(e.clientX + drag.dx, e.clientY + drag.dy, label.position.y + LIFT);
      if (!p) return;
      drag.moving = true;
      document.body.classList.add('moving-desk');
      world.carryDesk(slot, p.x - label.position.x, p.z - label.position.z);
    });
    tag.addEventListener('pointerup', () => {
      if (!drag) return;
      const { moving } = drag;
      stop();
      if (ui.currentSlot !== null) return;
      if (!moving) { openDesk(slot); return; } // a click on the grip is a click on the desk
      const to = world.dropDesk();
      if (to) moveDesk(to.slot, to.place);
    });
    tag.addEventListener('pointercancel', cancel);
  }
  function stop() {
    drag = null;
    document.body.classList.remove('moving-desk');
  }
  function cancel() {
    if (!drag) return;
    stop();
    world.putBack();
  }
  addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel(); });
}

// ===================================================================
//  The mark buttons on a name tag (marks.js)
// ===================================================================
/**
 * @param {Pick<World, 'desks'>} world
 * @param {{ toggleMark: (d: import('../types.js').PublicDesk, mark: import('./marks.js').MarkKey) => void }} opts
 */
export function createTagMarks({ desks }, { toggleMark }) {
  /** @param {Element | null} el @returns {import('./marks.js').MarkKey | undefined} */
  const markAt = (el) => {
    const button = /** @type {HTMLElement | null | undefined} */ (el?.closest('.tag-mark'));
    return /** @type {import('./marks.js').MarkKey | undefined} */ (button?.dataset.mark); // written by markButtons()
  };
  for (const desk of desks) {
    const { tag } = desk;
    // The button you pressed, by name: the element may be drawn anew before
    // you let go. So this listens on the tag, and makes its own click.
    /** @type {{ id: string, mark: import('./marks.js').MarkKey } | null} */
    let pressed = null;
    tag.addEventListener('pointerdown', (e) => {
      pressed = null;
      if (!(e.target instanceof Element) || !e.target.closest('.tag-marks')) return;
      // Else the stage turns the camera, or opens the desk. Also next to a
      // button: a press that just missed it does nothing.
      e.stopPropagation();
      const mark = e.button === 0 && markAt(e.target);
      if (!mark || !desk.data) return;
      tag.setPointerCapture(e.pointerId);
      pressed = { id: desk.data.id, mark };
    });
    tag.addEventListener('pointerup', (e) => {
      const p = pressed;
      pressed = null;
      // Not after a shortcut opened a desk or switched the office meanwhile.
      if (!p || ui.currentSlot !== null || desk.data?.id !== p.id) return;
      const under = document.elementFromPoint(e.clientX, e.clientY); // the event's own target is the tag
      if (under && tag.contains(under) && markAt(under) === p.mark) toggleMark(desk.data, p.mark);
    });
    tag.addEventListener('pointercancel', () => { pressed = null; });
  }
}

// ===================================================================
//  Animation loop
// ===================================================================
// Registers the 250 ms status timer and the resize listener; boot starts the
// loop with animate().
/**
 * @param {World} world
 * @param {{ SOFT: boolean, renderTag: (desk: DeskView) => void, renderProfileSwitch: () => void }} opts
 */
export function createRenderLoop(world, { SOFT, renderTag, renderProfileSwitch }) {
  const { renderer, labels, scene, camera, desks, leaving, tickClock, drawScreen, stepTween, stepCamera, stepGlide } = world;
  const headWorld = new THREE.Vector3();

  // Drawing on demand: the office is only redrawn when something on screen changes
  // (camera move, hover, a working Claude, a newcomer…). Idle office = ~0% CPU.
  const FRAME_MS = SOFT ? 1000 / 24 : 0;   // cap while moving
  const AMBIENT_MS = SOFT ? 200 : 0;       // working / "done" animations
  let lastFrame = 0;
  let lastRender = 0;
  let lastMinute = -1;
  let lastStatuses = '';

  // Every 250 ms: name tags, "done" badges, and noticing status changes.
  setInterval(() => {
    const now = performance.now();
    for (const { id, running } of ui.profiles.flatMap((p) => p.desks)) { // both offices
      const a = ui.activity.get(id);
      if (!a) continue;
      const viewing = ui.currentSlot !== null && desks[ui.currentSlot].data?.id === id;
      if (finishedWork(a, running, viewing, now)) ui.attention.add(id);
    }
    renderProfileSwitch();
    const statuses = desks.map((d) => deskStatus(d.data) + (d.data && ui.attention.has(d.data.id) ? '!' : '')).join();
    if (statuses !== lastStatuses) { lastStatuses = statuses; markDirty(); }
    if (ui.currentSlot === null) desks.forEach(renderTag);
  }, 250);

  /** @param {DeskView} desk @param {number} dt */
  function animateEmployee(desk, dt) {
    const c = desk.char;
    // A desk has an employee only while it has data (app.js sets both).
    const d = /** @type {import('../types.js').PublicDesk} */ (desk.data);
    if (!c) { desk.chair.rotation.y = 0.35; return; }
    const status = deskStatus(d);
    c.appear = Math.min(1, c.appear + dt * 2.2);
    const k = c.appear;
    const pop = 1 + 2.7 * Math.pow(k - 1, 3) + 1.7 * Math.pow(k - 1, 2); // ease-out-back
    const hover = ui.hoverSlot === desk.slot ? 1.07 : 1;
    c.root.scale.setScalar(Math.max(0.001, pop * hover));

    c.phase += dt;
    const t = c.phase;
    const calm = SOFT ? 0 : 1; // no idle "breathing" without a GPU: keeps the office still
    if (status === 'working') {
      c.head.rotation.z += dt * 2.4;
      c.headYaw.position.y = 1.95 + Math.sin(t * 9) * 0.02;
      c.arms[0].rotation.x = Math.sin(t * 18) * 0.18;
      c.arms[1].rotation.x = Math.sin(t * 18 + 2) * 0.18;
      c.body.rotation.x = 0;
    } else if (status === 'sleeping') {
      c.head.rotation.z *= 0.95 * calm;
      c.headYaw.position.y = 1.9 + Math.sin(t * 1.2) * 0.015 * calm;
      c.arms[0].rotation.x = c.arms[1].rotation.x = 0.5;
      c.body.rotation.x = -0.08;
    } else {
      c.head.rotation.z += dt * 0.15 * calm;
      c.headYaw.position.y = 1.95 + Math.sin(t * 2) * 0.025 * calm;
      c.arms[0].rotation.x = c.arms[1].rotation.x = 0.15;
      c.body.rotation.x = 0;
    }
    if (ui.attention.has(d.id)) c.headYaw.position.y = 1.97 + Math.abs(Math.sin(t * 5)) * 0.22;

    // working ring and unread bubble grow in / shrink out
    /** @param {number} k @param {boolean} on */
    const ease = (k, on) => on ? Math.min(1, k + dt * 4) : Math.max(0, k - dt * 4);
    c.ringK = ease(c.ringK, status === 'working');
    c.unreadK = ease(c.unreadK, ui.attention.has(d.id));
    c.ring.visible = c.ringK > 0;
    c.ring.scale.setScalar(Math.max(0.001, c.ringK));
    if (c.ring.visible) c.arc.rotation.z -= dt * 4.5;
    c.unread.visible = c.unreadK > 0;
    c.unread.scale.setScalar(Math.max(0.001, 0.62 * c.unreadK * (1 + Math.sin(t * 4) * 0.05)));
    c.settling = (c.ringK > 0 && c.ringK < 1) || (c.unreadK > 0 && c.unreadK < 1);
    // heads face the camera so the spark always reads clearly
    c.headYaw.getWorldPosition(headWorld);
    c.headYaw.rotation.y = Math.atan2(camera.position.x - headWorld.x, camera.position.z - headWorld.z);
    desk.chair.rotation.y = Math.sin(t * 0.4) * (status === 'sleeping' ? 0.02 : 0.05) * calm;
  }

  function animate() {
    requestAnimationFrame(animate);
    const now = performance.now();
    if (now - lastFrame < FRAME_MS - 1) return;
    const frameDt = Math.min((now - lastFrame) / 1000, 0.1);
    lastFrame = now;
    stepTween(now);
    stepGlide(now); // before the early return, so a glide still ends behind a terminal
    // While a terminal is open the office is hidden: draw nothing at all.
    if (ui.currentSlot !== null && !world.tween) {
      document.body.classList.add('stage-off');
      return;
    }

    const cameraMoved = stepCamera(frameDt);
    const minute = new Date().getMinutes();
    const moving = ui.dirty || cameraMoved || world.tween || world.glide || leaving.length > 0 || minute !== lastMinute ||
      desks.some((d) => d.char && (d.char.appear < 1 || d.char.settling));
    const ambient = desks.some((d) => d.data && (deskStatus(d.data) === 'working' || ui.attention.has(d.data.id))) ||
      (!SOFT && desks.some((d) => d.char));
    if (!moving && !(ambient && now - lastRender >= AMBIENT_MS)) return;

    const dt = Math.min((now - (lastRender || now)) / 1000, 0.25);
    lastRender = now;
    ui.dirty = false;
    lastMinute = minute;
    tickClock();
    for (const desk of desks) { animateEmployee(desk, dt); drawScreen(desk, now); }

    for (let i = leaving.length - 1; i >= 0; i--) {
      const c = leaving[i];
      const sc = c.root.scale.x - dt * 3;
      c.root.position.y += dt * 1.5;
      if (sc <= 0.02) { c.root.removeFromParent(); leaving.splice(i, 1); } else c.root.scale.setScalar(sc);
    }

    renderer.render(scene, camera);
    labels.render(scene, camera);
  }

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    world.refitStart();
    renderer.setSize(innerWidth, innerHeight);
    labels.setSize(innerWidth, innerHeight);
    markDirty();
  });

  return { animate };
}
