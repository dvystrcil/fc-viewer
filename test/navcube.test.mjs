import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VIEWS, viewUp, basisFor, cubeFaces, pickCube, KEYS } from '../web/lib/navcube.js';

const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const close = (a, b, eps = 1e-9) => a.every((x, i) => Math.abs(x - b[i]) < eps);

test('six standard views plus iso; directions point from the model to the camera', () => {
  assert.deepEqual(Object.keys(VIEWS).sort(), ['back', 'bottom', 'front', 'iso', 'left', 'right', 'top']);
  assert.deepEqual(VIEWS.front, [0, -1, 0]);
  assert.deepEqual(VIEWS.back, [0, 1, 0]);
  assert.deepEqual(VIEWS.left, [-1, 0, 0]);
  assert.deepEqual(VIEWS.right, [1, 0, 0]);
  assert.deepEqual(VIEWS.top, [0, 0, 1]);
  assert.deepEqual(VIEWS.bottom, [0, 0, -1]);
});

test('viewUp is +Z except when looking straight along Z', () => {
  assert.deepEqual(viewUp(VIEWS.front), [0, 0, 1]);
  assert.deepEqual(viewUp(VIEWS.top), [0, 1, 0]);
  assert.deepEqual(viewUp(VIEWS.bottom), [0, -1, 0]);
});

test('keyboard shortcuts follow FreeCAD: 0 iso, 1 front, 2 top, 3 right, 4 back, 5 bottom, 6 left', () => {
  assert.deepEqual(KEYS, { 0: 'iso', 1: 'front', 2: 'top', 3: 'right', 4: 'back', 5: 'bottom', 6: 'left' });
});

test('basisFor gives a right-handed screen basis (right, up, toward the viewer)', () => {
  const b = basisFor(VIEWS.front, viewUp(VIEWS.front));
  assert.ok(close(b.right, [1, 0, 0]) && close(b.up, [0, 0, 1]) && close(b.back, [0, -1, 0]));
});

test('from the front only the front face is visible, labelled Front', () => {
  const faces = cubeFaces(basisFor(VIEWS.front, viewUp(VIEWS.front)));
  assert.deepEqual(faces.filter((f) => f.visible).map((f) => f.label), ['Front']);
});

test('from iso three faces are visible: Front, Right, Top', () => {
  const faces = cubeFaces(basisFor(unit(VIEWS.iso), viewUp(VIEWS.iso)));
  assert.deepEqual(faces.filter((f) => f.visible).map((f) => f.label).sort(), ['Front', 'Right', 'Top']);
});

test('pickCube: the centre panel of a face gives that view, edge and corner panels give diagonals', () => {
  const b = basisFor(VIEWS.front, viewUp(VIEWS.front));
  // screen coordinates in cube units: x right, y up; the cube spans -0.5..0.5
  assert.deepEqual(pickCube(b, [0, 0]), [0, -1, 0]);
  assert.deepEqual(pickCube(b, [0, 0.45]), [0, -1, 1]); // top edge band
  assert.deepEqual(pickCube(b, [-0.45, 0.45]), [-1, -1, 1]); // top-left corner
  assert.deepEqual(pickCube(b, [0.45, 0]), [1, -1, 0]); // right edge band
  assert.equal(pickCube(b, [0.8, 0]), null); // outside the cube
});

test('pickCube from iso hits the face nearest the viewer', () => {
  const b = basisFor(unit(VIEWS.iso), viewUp(VIEWS.iso));
  // the screen-space centre is the iso corner itself
  assert.deepEqual(pickCube(b, [0, 0]), [1, -1, 1]);
  // well up the screen is the top face
  assert.deepEqual(pickCube(b, [0, 0.55]), [0, 0, 1]);
});
