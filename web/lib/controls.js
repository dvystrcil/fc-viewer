// CAD-style camera controls: orbit about a pivot that need not be on the view axis
// (so setting a pivot never moves the camera), pan, and zoom toward the cursor.
//   left drag            orbit (turntable about world Z, tilt about the screen's horizontal)
//   right / middle drag  pan            shift + left drag  pan too
//   wheel                zoom toward the point under the cursor
// OrbitControls could not do this: it always looks at its target, and its middle
// button dollies, which is why a middle-drag "pan" only zoomed.
import * as THREE from 'three';

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const Z = new THREE.Vector3(0, 0, 1);
const PITCH_LIMIT = Math.PI / 2 - 1e-3;

export function lookFrom(camera, pos, target, up = [0, 0, 1]) {
  camera.position.copy(pos);
  camera.up.set(up[0], up[1], up[2]);
  camera.lookAt(target);
  camera.up.set(0, 0, 1);
  camera.updateMatrixWorld();
}

export const forwardOf = (camera, out = new THREE.Vector3()) => out.set(0, 0, -1).applyQuaternion(camera.quaternion);

// rotate the camera rig about the pivot: yaw about world Z, then pitch about the screen's horizontal.
// dPitch > 0 tilts toward looking down; it stops just short of straight up/down.
export function orbitAbout(camera, pivot, dYaw, dPitch) {
  const fwd = forwardOf(camera);
  const elev = Math.asin(Math.max(-1, Math.min(1, fwd.z)));
  let next = elev - dPitch;
  if (Math.abs(next) > PITCH_LIMIT) next = Math.abs(elev) > PITCH_LIMIT ? (Math.abs(next) < Math.abs(elev) ? next : elev) : Math.sign(next) * PITCH_LIMIT;
  const pitch = next - elev; // positive: look further up
  const right = _v.set(1, 0, 0).applyQuaternion(camera.quaternion);
  right.z = 0;
  if (right.lengthSq() < 1e-12) right.set(1, 0, 0); else right.normalize();
  _q.setFromAxisAngle(right, pitch);
  _q2.setFromAxisAngle(Z, dYaw);
  _q2.multiply(_q); // pitch first, then yaw
  camera.position.sub(pivot).applyQuaternion(_q2).add(pivot);
  camera.quaternion.premultiply(_q2);
  camera.updateMatrixWorld();
}

// drag by (dx, dy) pixels: the plane at `depth` in front of the camera follows the mouse
export function panBy(camera, depth, dx, dy, heightPx) {
  const perPx = (2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / heightPx;
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  const move = right.multiplyScalar(-dx * perPx).addScaledVector(up, dy * perPx);
  camera.position.add(move);
  camera.updateMatrixWorld();
  return move;
}

export function dollyToward(camera, dir, dist) {
  camera.position.addScaledVector(dir, dist);
  camera.updateMatrixWorld();
}

export class CadControls extends THREE.EventDispatcher {
  constructor(camera, dom) {
    super();
    this.camera = camera;
    this.dom = dom;
    this.target = new THREE.Vector3(); // the pivot
    this.pivotLocked = false; // a picked pivot stays put on the model; the default one rides with pans
    this.enabled = true;
    this.rotateSpeed = 1;
    this.zoomSpeed = 1;
    this.pointers = new Map();
    this.drag = null;
    this.surfaceAt = null; // (clientX, clientY) -> distance along the cursor ray to the model, or null
    dom.style.touchAction = 'none';
    this._down = (e) => this.onDown(e);
    this._move = (e) => this.onMove(e);
    this._up = (e) => this.onUp(e);
    this._wheel = (e) => this.onWheel(e);
    this._menu = (e) => e.preventDefault();
    this._mdown = (e) => { if (e.button === 1) e.preventDefault(); }; // no autoscroll on middle press
    dom.addEventListener('pointerdown', this._down);
    dom.addEventListener('pointermove', this._move);
    dom.addEventListener('pointerup', this._up);
    dom.addEventListener('pointercancel', this._up);
    dom.addEventListener('wheel', this._wheel, { passive: false });
    dom.addEventListener('contextmenu', this._menu);
    dom.addEventListener('mousedown', this._mdown);
  }

  dispose() {
    const d = this.dom;
    d.removeEventListener('pointerdown', this._down); d.removeEventListener('pointermove', this._move);
    d.removeEventListener('pointerup', this._up); d.removeEventListener('pointercancel', this._up);
    d.removeEventListener('wheel', this._wheel); d.removeEventListener('contextmenu', this._menu);
    d.removeEventListener('mousedown', this._mdown);
  }

  update() { return false; }
  changed() { this.dispatchEvent({ type: 'change' }); }

  // distance from the camera to the pivot's plane, along the view direction
  depth() {
    const d = _v.copy(this.target).sub(this.camera.position).dot(forwardOf(this.camera));
    return Math.max(d, this.camera.near * 4, 1e-6);
  }

  onDown(e) {
    if (!this.enabled) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { this.dom.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    if (this.pointers.size === 2) { this.drag = { kind: 'touch2' }; return; }
    const pan = e.button === 1 || e.button === 2 || (e.button === 0 && (e.shiftKey || e.ctrlKey || e.metaKey));
    this.drag = { kind: pan ? 'pan' : e.button === 0 ? 'orbit' : null, x: e.clientX, y: e.clientY };
  }

  onMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (!this.enabled || !p || !this.drag) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!dx && !dy) return;
    const h = this.dom.clientHeight || 1;
    if (this.drag.kind === 'touch2') {
      const before = [...this.pointers.values()].map((q) => ({ ...q }));
      p.x = e.clientX; p.y = e.clientY;
      const after = [...this.pointers.values()];
      const span = (ps) => Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) || 1;
      this.pan(dx / 2, dy / 2, h);
      this.zoomAt(e.clientX, e.clientY, span(after) / span(before));
      return;
    }
    p.x = e.clientX; p.y = e.clientY;
    if (this.drag.kind === 'orbit') {
      orbitAbout(this.camera, this.target, (-2 * Math.PI * dx * this.rotateSpeed) / h, (2 * Math.PI * dy * this.rotateSpeed) / h);
      this.changed();
    } else if (this.drag.kind === 'pan') this.pan(dx, dy, h);
  }

  onUp(e) {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) this.drag = null;
    else if (this.pointers.size === 1) {
      const [q] = this.pointers.values();
      this.drag = { kind: 'orbit', x: q.x, y: q.y };
    }
  }

  pan(dx, dy, h) {
    const move = panBy(this.camera, this.depth(), dx, dy, h);
    if (!this.pivotLocked) this.target.add(move);
    this.changed();
  }

  onWheel(e) {
    if (!this.enabled) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    this.zoomAt(e.clientX, e.clientY, Math.exp(-dy * 0.0015 * this.zoomSpeed));
  }

  // scale > 1 zooms in, toward the point under (clientX, clientY)
  zoomAt(clientX, clientY, scale) {
    if (!(scale > 0) || scale === 1) return;
    const rect = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    if (this.viewportOf) { const vp = this.viewportOf(ndc); if (vp) ndc.copy(vp); }
    const dir = new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(this.camera).sub(this.camera.position).normalize();
    const fwd = forwardOf(this.camera, new THREE.Vector3());
    const depth = this.depth();
    // the ray length to what is under the cursor (so zooming in can never pass through it),
    // else to the pivot's plane
    const hit = this.surfaceAt?.(clientX, clientY);
    const along = hit > 0 ? hit : depth / Math.max(dir.dot(fwd), 0.05);
    const dist = along * (1 - 1 / scale);
    dollyToward(this.camera, dir, dist);
    if (!this.pivotLocked) this.target.copy(this.camera.position).addScaledVector(fwd, depth / scale);
    this.changed();
  }
}
