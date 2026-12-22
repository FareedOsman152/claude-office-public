// When the graphics process crashes, every 3D canvas loses its WebGL context.
// Chromium paints a lost canvas as a white box with a sad face, and gives the
// context back a moment later; three.js then uploads everything again by itself.
// Hide the canvas in between, and have it drawn again once it is back.
const GIVE_UP_MS = 15000;

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ onRestored?: () => void, onGiveUp?: () => void }} [on]
 */
export function recoverContext(canvas, { onRestored, onGiveUp } = {}) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault(); // without this the browser never restores it
    canvas.style.visibility = 'hidden';
    clearTimeout(timer);
    timer = setTimeout(() => onGiveUp?.(), GIVE_UP_MS);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    clearTimeout(timer);
    canvas.style.visibility = '';
    onRestored?.();
  });
}
