// The Claude spark: a slightly irregular starburst with tapered, rounded rays.
// Shared by the 3D heads, the top-bar logo and tools/make-icon.mjs.
import * as THREE from 'three';

/** @typedef {ReturnType<typeof sparkSpec>} SparkSpec */

export function sparkSpec(rays = 12, seed = 11) {
  let s = seed;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const lens = Array.from({ length: rays }, () => 0.74 + rnd() * 0.26);
  const jitter = Array.from({ length: rays }, () => (rnd() - 0.5) * 0.12);
  return { rays, lens, jitter, inner: 0.3, tipHalf: 0.07 };
}

/** @param {SparkSpec} spec */
export function sparkShape(spec, scale = 1) {
  const { rays, lens, jitter, inner, tipHalf } = spec;
  const shape = new THREE.Shape();
  /** @param {number} r @param {number} a @returns {[number, number]} */
  const P = (r, a) => [Math.cos(a) * r * scale, Math.sin(a) * r * scale];
  const step = (Math.PI * 2) / rays;
  for (let i = 0; i < rays; i++) {
    const a = i * step + Math.PI / 2 + jitter[i];
    const L = lens[i];
    const valley = P(inner, i * step + Math.PI / 2 - step / 2);
    if (i === 0) shape.moveTo(...valley); else shape.lineTo(...valley);
    shape.lineTo(...P(L - tipHalf, a - tipHalf / L));
    shape.quadraticCurveTo(...P(L + tipHalf * 1.1, a), ...P(L - tipHalf, a + tipHalf / L));
  }
  shape.closePath();
  return shape;
}

// SVG path centred on (cx, cy), y pointing down.
/** @param {SparkSpec} spec */
export function sparkSvgPath(spec, scale = 48, cx = 0, cy = 0) {
  const pts = sparkShape(spec, scale).getPoints(8);
  return 'M' + pts.map((p) => `${(cx + p.x).toFixed(2)} ${(cy - p.y).toFixed(2)}`).join(' L') + ' Z';
}

export const SPARK = sparkSpec();
