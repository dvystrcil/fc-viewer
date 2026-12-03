import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDENTITY, qMul, qRotateVec, rotate90, layFaceDown, isIdentity, validOrientation, qToMatrix } from '../web/lib/orient.js';

const close = (a, b, eps = 1e-9) => a.every((x, i) => Math.abs(x - b[i]) < eps);
const sameRot = (a, b) => close(a, b) || close(a, b.map((x) => -x));

test('rotate90 turns the model about a world axis', () => {
  const q = rotate90(IDENTITY, 'x', 1);
  assert.ok(close(qRotateVec(q, [0, 1, 0]), [0, 0, 1]));
  assert.ok(close(qRotateVec(rotate90(IDENTITY, 'z', 1), [1, 0, 0]), [0, 1, 0]));
  assert.ok(close(qRotateVec(rotate90(IDENTITY, 'y', -1), [0, 0, 1]), [-1, 0, 0]));
});

test('rotate90 composes in world axes and four turns are the identity', () => {
  let q = IDENTITY;
  for (let i = 0; i < 4; i++) q = rotate90(q, 'y', 1);
  assert.ok(isIdentity(q));
  // X then Z: the second turn is about the WORLD z axis, applied after the first
  const q2 = rotate90(rotate90(IDENTITY, 'x', 1), 'z', 1);
  assert.ok(close(qRotateVec(q2, [0, 1, 0]), [0, 0, 1])); // y -> z (x turn), z stays under the z turn
  assert.ok(close(qRotateVec(q2, [0, 0, 1]), [1, 0, 0])); // z -> -y (x turn) -> x (z turn)
});

test('rotate90 snaps to exact values (no drift after many turns)', () => {
  let q = IDENTITY;
  for (let i = 0; i < 400; i++) q = rotate90(q, ['x', 'y', 'z'][i % 3], i % 2 ? 1 : -1);
  for (const c of q) assert.ok([0, 0.5, Math.SQRT1_2, 1].some((v) => Math.abs(Math.abs(c) - v) < 1e-12), String(c));
});

test('layFaceDown rotates the picked face normal to -Z', () => {
  for (const n of [[1, 0, 0], [0, 1, 0], [0, -1, 0], [0.6, 0, 0.8], [0, 0, 1], [0, 0, -1], [1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)]]) {
    const q = layFaceDown(IDENTITY, n);
    assert.ok(close(qRotateVec(q, n), [0, 0, -1], 1e-9), `n=${n}`);
  }
  // already down: nothing changes
  assert.ok(isIdentity(layFaceDown(IDENTITY, [0, 0, -1])));
});

test('layFaceDown composes with the current orientation (normal given in the displayed frame)', () => {
  const q0 = rotate90(IDENTITY, 'x', 1); // the model's +Y now points up (+Z)
  const shownNormal = qRotateVec(q0, [0, 1, 0]); // [0,0,1]
  const q = layFaceDown(q0, shownNormal);
  assert.ok(close(qRotateVec(q, [0, 1, 0]), [0, 0, -1]));
});

test('validOrientation accepts unit quaternions only', () => {
  assert.ok(validOrientation([0, 0, 0, 1]));
  assert.ok(validOrientation([Math.SQRT1_2, 0, 0, Math.SQRT1_2]));
  assert.ok(!validOrientation([0, 0, 0, 2]));
  assert.ok(!validOrientation([0, 0, 1]));
  assert.ok(!validOrientation(['a', 0, 0, 1]));
  assert.ok(!validOrientation(null));
});

test('qMul and qToMatrix agree with qRotateVec', () => {
  const a = rotate90(IDENTITY, 'x', 1), b = rotate90(IDENTITY, 'z', -1);
  const ab = qMul(a, b);
  const v = [0.3, -0.2, 0.9];
  assert.ok(close(qRotateVec(ab, v), qRotateVec(a, qRotateVec(b, v))));
  const m = qToMatrix(ab); // column-major 4x4
  const mv = [m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]];
  assert.ok(close(mv, qRotateVec(ab, v)));
  assert.ok(sameRot(qMul(a, IDENTITY), a));
});
