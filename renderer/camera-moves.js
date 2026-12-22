// How the office camera may move: the borders it stays in, moving with the
// keyboard, flights between two views, and the view to go back to when a
// terminal closes. Pure (no three.js, no DOM), so test/camera-moves.test.js
// runs it in Node. scene.js applies the results.

/** @typedef {{ x: number, y: number, z: number }} Point */
/** @typedef {{ pos: Point, target: Point }} View Where the camera is, and what it looks at. */
/** @typedef {{ minX: number, maxX: number, minZ: number, maxZ: number }} Bounds */

// How far the point the camera looks at must move to be inside the room again.
// The camera moves by the same amount, so at the border the view stops and
// does not turn.
/** @param {Point} target @param {Bounds} b @returns {{ x: number, z: number }} */
export function backInside(target, b) {
  return {
    x: Math.min(b.maxX, Math.max(b.minX, target.x)) - target.x,
    z: Math.min(b.maxZ, Math.max(b.minZ, target.z)) - target.z,
  };
}

// Physical keys (KeyboardEvent.code), so W A S D also work with an Arabic layout.
/** @type {Map<string, [number, number]>} right, forward */
const MOVE_KEYS = new Map([
  ['ArrowUp', [0, 1]], ['KeyW', [0, 1]],
  ['ArrowDown', [0, -1]], ['KeyS', [0, -1]],
  ['ArrowRight', [1, 0]], ['KeyD', [1, 0]],
  ['ArrowLeft', [-1, 0]], ['KeyA', [-1, 0]],
]);
/** @param {string} code */
export const isMoveKey = (code) => MOVE_KEYS.has(code);

const KEY_SPEED = 0.8; // per second, as a part of the distance: slower when close

/**
 * The step over the floor for the keys held down. "Forward" is away from you,
 * whatever side of the office you are on.
 * @param {Iterable<string>} held KeyboardEvent.code values
 * @param {View} view
 * @param {number} dt seconds
 * @returns {{ x: number, z: number }}
 */
export function keyStep(held, { pos, target }, dt) {
  let right = 0, forward = 0;
  for (const code of held) {
    const [r, f] = MOVE_KEYS.get(code) ?? [0, 0];
    right += r; forward += f;
  }
  right = Math.sign(right); forward = Math.sign(forward);
  if (!right && !forward) return { x: 0, z: 0 };
  const dx = pos.x - target.x, dy = pos.y - target.y, dz = pos.z - target.z;
  const angle = Math.atan2(dx, dz); // 0 = the camera stands on the +z side
  const len = (Math.hypot(dx, dy, dz) * KEY_SPEED * dt) / Math.hypot(right, forward);
  return {
    x: (right * Math.cos(angle) - forward * Math.sin(angle)) * len,
    z: (-right * Math.sin(angle) - forward * Math.cos(angle)) * len,
  };
}

/** @param {number} a @param {number} b @param {number} k */
const mix = (a, b, k) => a + (b - a) * k;

/**
 * The view a part `k` (0 … 1) of the way between two views. The camera goes
 * around what it looks at, the short way: a straight line from behind the
 * office to the front would pass over the desks and flip the picture.
 * @param {View} from @param {View} to @param {number} k
 * @returns {View}
 */
export function viewBetween(from, to, k) {
  if (k >= 1) return to;
  /** @param {View} v */
  const around = ({ pos, target }) => {
    const x = pos.x - target.x, y = pos.y - target.y, z = pos.z - target.z;
    const flat = Math.hypot(x, z);
    return { dist: Math.hypot(flat, y), angle: Math.atan2(x, z), height: Math.atan2(y, flat) };
  };
  const a = around(from), b = around(to);
  const turn = b.angle - a.angle;
  const short = Math.atan2(Math.sin(turn), Math.cos(turn)); // -π … π
  const dist = mix(a.dist, b.dist, k), angle = a.angle + short * k, height = mix(a.height, b.height, k);
  const target = { x: mix(from.target.x, to.target.x, k), y: mix(from.target.y, to.target.y, k), z: mix(from.target.z, to.target.z, k) };
  const flat = dist * Math.cos(height);
  return {
    pos: { x: target.x + flat * Math.sin(angle), y: target.y + dist * Math.sin(height), z: target.z + flat * Math.cos(angle) },
    target,
  };
}

// The start view for a window of this shape (width / height). In a narrower one
// the camera stands further back, else the desks at the sides are cut off.
/** @param {View} view as it is for a window of 16:10 or wider @param {number} aspect @returns {View} */
export function fitView({ pos, target }, aspect) {
  const k = Math.min(1.65, Math.max(1, 1.6 / aspect)); // at most 40 away, the zoom's limit
  return {
    pos: { x: target.x + (pos.x - target.x) * k, y: target.y + (pos.y - target.y) * k, z: target.z + (pos.z - target.z) * k },
    target,
  };
}

/**
 * The office view to go back to when a terminal closes.
 * `leave()` when the camera flies to a desk, `back()` when it flies back.
 * Going from desk to desk (Alt+number) calls back() and leave() in one go, so
 * the camera is still at the first desk then: the view kept is the one it was
 * flying back to, not that close-up.
 * @param {() => View} homeView the start view, for the window as it is now
 */
export function createViewMemory(homeView) {
  /** @type {View | null} */
  let kept = null;
  /** @type {View | null} */
  let returning = null;
  return {
    /** @param {View} current */
    leave(current) {
      if (!kept) kept = returning ?? current;
      returning = null;
    },
    /** @returns {View} */
    back() {
      returning = kept ?? returning ?? homeView();
      kept = null;
      return returning;
    },
    // Flying to the start view: that is now the view to go back to.
    goHome() { return (returning = homeView()); },
    // The flight back ended, or you took over the camera on the way.
    landed() { returning = null; },
  };
}
