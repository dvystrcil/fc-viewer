import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { orbitAbout, panBy, dollyToward, lookFrom, CadControls } from '../web/lib/controls.js';

function camera() {
  const c = new THREE.PerspectiveCamera(35, 1.5, 0.1, 1e5);
  c.up.set(0, 0, 1);
  lookFrom(c, new THREE.Vector3(100, -120, 90), new THREE.Vector3(0, 0, 0), [0, 0, 1]);
  c.updateMatrixWorld();
  return c;
}
const inCam = (c, p) => { c.updateMatrixWorld(); return p.clone().applyMatrix4(c.matrixWorldInverse); };
const closeV = (a, b, eps = 1e-6) => a.distanceTo(b) < eps;

test('orbitAbout an off-axis pivot keeps that pivot where it is on screen (no jump)', () => {
  const c = camera();
  const pivot = new THREE.Vector3(20, 5, -7); // not on the view axis
  const before = inCam(c, pivot);
  orbitAbout(c, pivot, 0.4, -0.25);
  const after = inCam(c, pivot);
  assert.ok(closeV(before, after), `${before.toArray()} vs ${after.toArray()}`);
  // and the camera really moved
  assert.ok(c.position.distanceTo(new THREE.Vector3(100, -120, 90)) > 1);
});

test('orbitAbout keeps the camera upright (world Z) and its distance to the pivot', () => {
  const c = camera();
  const pivot = new THREE.Vector3(3, 4, 5);
  const d0 = c.position.distanceTo(pivot);
  orbitAbout(c, pivot, 1.1, 0.3);
  assert.ok(Math.abs(c.position.distanceTo(pivot) - d0) < 1e-6);
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion);
  const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(c.quaternion);
  assert.ok(Math.abs(camRight.z) < 1e-9, 'no roll');
  assert.ok(camUp.z > 0);
});

test('orbitAbout will not tip the camera over the pole', () => {
  const c = camera();
  const pivot = new THREE.Vector3();
  for (let i = 0; i < 50; i++) orbitAbout(c, pivot, 0, 0.2);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(c.quaternion);
  assert.ok(fwd.z > -1 && fwd.z < -0.99, String(fwd.z)); // looking almost straight down, not past it
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion);
  assert.ok(camUp.z >= 0);
});

test('panBy moves the camera in the screen plane; a pixel drag moves the pivot depth plane by one pixel', () => {
  const c = camera();
  const pivot = new THREE.Vector3(0, 0, 0);
  const depth = -inCam(c, pivot).z;
  const before = inCam(c, pivot);
  const h = 800;
  panBy(c, depth, 100, 0, h); // drag 100 px to the right: the scene follows the mouse
  const after = inCam(c, pivot);
  const worldPerPx = (2 * depth * Math.tan(THREE.MathUtils.degToRad(c.fov / 2))) / h;
  assert.ok(Math.abs(after.x - before.x - 100 * worldPerPx) < 1e-6);
  assert.ok(Math.abs(after.y - before.y) < 1e-9 && Math.abs(after.z - before.z) < 1e-9);
});

test('dollyToward moves the camera along the ray through the cursor', () => {
  const c = camera();
  const p0 = c.position.clone();
  const dir = new THREE.Vector3(0.1, 0.05, -1).normalize().applyQuaternion(c.quaternion);
  dollyToward(c, dir, 50);
  assert.ok(closeV(c.position, p0.clone().addScaledVector(dir, 50)));
});

test('zooming in toward a surface nearer than the pivot never passes through it', () => {
  const c = camera();
  const dom = { style: {}, clientHeight: 800, addEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }) };
  const ctl = new CadControls(c, dom);
  ctl.target.set(0, 0, 0); // pivot ~170 away
  const surface = 20; // a face 20 mm in front of the camera, under the cursor
  const p0 = c.position.clone();
  ctl.surfaceAt = () => surface - c.position.distanceTo(p0); // what a raycast would report as the camera closes in
  for (let i = 0; i < 30; i++) ctl.zoomAt(600, 400, 1.5);
  const travelled = c.position.distanceTo(p0);
  assert.ok(travelled < surface, `travelled ${travelled}`);
});
