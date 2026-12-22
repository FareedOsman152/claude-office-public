// renderer/camera-moves.js: the borders of the office camera, moving with the
// keyboard, flights between views, and the view to go back to.
const { test, describe: group } = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../renderer/camera-moves.js');
const view = (px, py, pz, tx, ty, tz) => ({ pos: { x: px, y: py, z: pz }, target: { x: tx, y: ty, z: tz } });
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} ≈ ${b}`);
const nearPoint = (a, b) => { for (const k of Object.keys(b)) near(a[k], b[k], k); };

group('backInside', () => {
  const room = { minX: -13, maxX: 13, minZ: -9.5, maxZ: 7.5 };
  test('no step while the target is in the room', async () => {
    const { backInside } = await load();
    nearPoint(backInside({ x: 12, y: 0, z: -9 }, room), { x: 0, z: 0 });
  });
  test('a target outside goes back to the nearest border, on every side', async () => {
    const { backInside } = await load();
    nearPoint(backInside({ x: 15, y: 0, z: 10 }, room), { x: -2, z: -2.5 });
    nearPoint(backInside({ x: -14, y: 0, z: -10 }, room), { x: 1, z: 0.5 });
  });
});

group('keyStep', () => {
  test('up goes away from you, right goes right, from the front', async () => {
    const { keyStep } = await load();
    const v = view(0, 0, 10, 0, 0, 0);
    const up = keyStep(['ArrowUp'], v, 0.1), right = keyStep(['KeyD'], v, 0.1);
    assert.ok(up.z < 0); near(up.x, 0);
    assert.ok(right.x > 0); near(right.z, 0);
  });
  test('from behind the office both are turned around', async () => {
    const { keyStep } = await load();
    const v = view(0, 0, -10, 0, 0, 0);
    assert.ok(keyStep(['KeyW'], v, 0.1).z > 0);
    assert.ok(keyStep(['ArrowRight'], v, 0.1).x < 0);
  });
  test('two keys are not faster than one, opposite keys and other keys do nothing', async () => {
    const { keyStep } = await load();
    const v = view(3, 5, 10, 1, 0, 2);
    const len = (s) => Math.hypot(s.x, s.z);
    near(len(keyStep(['KeyW', 'KeyD'], v, 0.1)), len(keyStep(['KeyW'], v, 0.1)));
    near(len(keyStep(['KeyW', 'ArrowUp'], v, 0.1)), len(keyStep(['KeyW'], v, 0.1)));
    near(len(keyStep(['KeyW', 'KeyS'], v, 0.1)), 0);
    near(len(keyStep(['KeyX', 'constructor'], v, 0.1)), 0);
  });
});

group('viewBetween', () => {
  test('starts and ends exactly on the two views', async () => {
    const { viewBetween } = await load();
    const a = view(8.5, 13, 16.5, 0, 0.6, -1.9), b = view(5.4, 3.6, 5.6, 4.2, 1.5, 1.4);
    const start = viewBetween(a, b, 0);
    nearPoint(start.pos, a.pos); nearPoint(start.target, a.target);
    assert.equal(viewBetween(a, b, 1), b);
  });
  test('from behind to the front it goes around, not over the target', async () => {
    const { viewBetween } = await load();
    const mid = viewBetween(view(1, 5, -10, 0, 0, 0), view(1, 5, 10, 0, 0, 0), 0.5);
    assert.ok(Math.hypot(mid.pos.x, mid.pos.z) > 9);
    assert.ok(mid.pos.x > 0, 'the short way, on the side it started');
  });
  test('across the back it takes the short way', async () => {
    const { viewBetween } = await load();
    const mid = viewBetween(view(-1, 5, -10, 0, 0, 0), view(1, 5, -10, 0, 0, 0), 0.5);
    assert.ok(mid.pos.z < -9);
  });
});

group('fitView', () => {
  const v = view(6, 14, 16, 0, 1, -4);
  test('16:10 and wider: the view stays as it is', async () => {
    const { fitView } = await load();
    nearPoint(fitView(v, 1.6).pos, v.pos);
    nearPoint(fitView(v, 2.4).pos, v.pos);
  });
  test('a narrower window: further back in the same direction, up to a limit', async () => {
    const { fitView } = await load();
    nearPoint(fitView(v, 1.28).pos, { x: 7.5, y: 17.25, z: 21 });
    assert.equal(fitView(v, 1.28).target, v.target);
    nearPoint(fitView(v, 0.4).pos, fitView(v, 0.5).pos);
  });
});

group('createViewMemory', () => {
  const home = view(0, 10, 10, 0, 0, 0), mine = view(5, 8, 3, 2, 0, 1), close = view(1, 3, 4, 0, 1, 0);
  test('goes back to the view you left', async () => {
    const m = (await load()).createViewMemory(() => home);
    m.leave(mine);
    assert.equal(m.back(), mine);
  });
  test('desk to desk: still your office view, not the close-up of the first desk', async () => {
    const m = (await load()).createViewMemory(() => home);
    m.leave(mine);
    m.back(); m.leave(close);
    m.back(); m.leave(close);
    assert.equal(m.back(), mine);
  });
  test('after the flight back ended, the view you have then is kept', async () => {
    const m = (await load()).createViewMemory(() => home);
    m.leave(mine); m.back(); m.landed();
    m.leave(close);
    assert.equal(m.back(), close);
  });
  test('a desk opened during a reset goes back to the start view', async () => {
    const m = (await load()).createViewMemory(() => home);
    m.leave(mine); m.back(); m.goHome();
    m.leave(close);
    assert.equal(m.back(), home);
  });
});
