// three.js scene for one model, or two models side by side / overlaid.
import * as THREE from 'three';
import { CadControls, lookFrom, forwardOf } from './controls.js';
import { VIEWS, viewUp } from './navcube.js';
import { explodeOffset } from './explode.js';

const DEFAULT_COLOR = [150, 158, 168];
export const STATUS_COLORS = { same: 0xb9b4a8, moved: 0x8a5cd1, changed: 0xe5531a, added: 0x2e9e5b, removed: 0xc2304a };
const SELECT = new THREE.Color(0x1e6bff);
const CAP = new THREE.Color(0xe8b500);

function sRGB(rgb) {
  return new THREE.Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, THREE.SRGBColorSpace);
}

export class Viewer3D {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(0x000000, 0);
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
    this.camera.up.set(0, 0, 1);
    this.controls = new CadControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.render());
    // side by side: the cursor's NDC within its own half
    this.controls.viewportOf = (ndc) => (this.isSide() ? new THREE.Vector2(ndc.x < 0 ? ndc.x * 2 + 1 : ndc.x * 2 - 1, ndc.y) : null);
    this.controls.surfaceAt = (x, y) => this.raycast(x, y)?.hit.distance ?? null;
    this.orientation = [0, 0, 0, 1];
    this.overlay = new THREE.Scene(); // measurement graphics, in world coordinates
    this.onFrame = null; // called after every frame (HTML overlays: pivot marker, labels, navigator)
    this.onClick = null; // a tool that takes clicks before picking: (event, hit) => true when consumed
    this.slots = [];
    this.mode = 'single';
    this.clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
    this.sectionOn = { value: false };
    this.capColor = { value: CAP.clone() };
    this.section = null;
    this.explode = 0;
    this.edges = true;
    this.selected = new Set();
    this.onPick = null;
    this.planeHelper = null;
    new ResizeObserver(() => this.resize()).observe(container);
    this.bindPicking();
    this.resize();
  }

  // ---- models -------------------------------------------------------------
  setModels(models, mode = 'single') {
    for (const s of this.slots) this.disposeSlot(s);
    this.mode = mode;
    this.slots = models.map((m) => this.buildSlot(m));
    for (const s of this.slots) this.restGeometry(s);
    this.updateSectionHelper();
    this.applyExplode();
    this.render();
    if (this.edges) this.scheduleEdges();
  }

  buildSlot(model) {
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8170, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    scene.add(key);
    scene.add(key.target);
    const root = new THREE.Group();
    scene.add(root);
    const slot = { scene, root, model, key, meshes: [] };
    const build = (n, parentObj) => {
      const outer = new THREE.Group();
      const inner = new THREE.Group();
      if (n.matrix) { inner.matrix.fromArray(n.matrix); inner.matrixAutoUpdate = false; }
      outer.add(inner);
      parentObj.add(outer);
      n.outer = outer; n.inner = inner;
      outer.userData.node = n;
      if (n.kind === 'part') {
        n.mats = [];
        for (const m of n.meshes) this.addMesh(slot, n, m, inner);
      }
      for (const c of n.children) build(c, inner);
    };
    for (const r of model.roots) build(r, root);
    this.applyVisibility(slot);
    return slot;
  }

  // the slot at rest (no explode) under the current orientation: each node's world centre
  // (for the exploded view) and the whole box (for sections and fitting)
  restGeometry(slot) {
    const zero = (n) => { n.outer.position.set(0, 0, 0); n.children.forEach(zero); };
    slot.model.roots.forEach(zero);
    slot.root.quaternion.fromArray(this.orientation);
    slot.root.updateMatrixWorld(true);
    const centre = (n) => {
      const box = new THREE.Box3().setFromObject(n.outer);
      n.center0 = box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
      n.children.forEach(centre);
    };
    slot.model.roots.forEach(centre);
    const all = new THREE.Box3().setFromObject(slot.root);
    slot.box = all;
    slot.center0 = all.isEmpty() ? new THREE.Vector3() : all.getCenter(new THREE.Vector3());
  }

  // rotate every model (both sides of a compare) as a whole; q = [x, y, z, w]
  setOrientation(q) {
    this.orientation = q.slice();
    for (const s of this.slots) this.restGeometry(s);
    this.applyExplode();
    this.updateSectionHelper();
    this.render();
  }

  isSide() { return this.mode === 'side' && this.slots.length === 2; }

  addMesh(slot, n, m, parent) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    if (m.index) g.setIndex(new THREE.BufferAttribute(m.index, 1));
    if (m.normals && !m.flat) g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    else g.computeVertexNormals();
    const color = sRGB(m.color || n.color || DEFAULT_COLOR);
    const mat = new THREE.MeshStandardMaterial({
      color, roughness: 0.62, metalness: 0.08, side: THREE.DoubleSide, flatShading: !!m.flat,
      clippingPlanes: [this.clipPlane], clipShadows: true,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    mat.userData.base = color.clone();
    // inside of a cut: paint back faces in the cap colour while a section is on
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.sectionOn = this.sectionOn;
      shader.uniforms.capColor = this.capColor;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform bool sectionOn;\nuniform vec3 capColor;')
        .replace('#include <color_fragment>', '#include <color_fragment>\nif (sectionOn && !gl_FrontFacing) { diffuseColor.rgb = capColor; }');
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.userData.node = n;
    mesh.userData.src = m; // positions/normals/index/faces, for measuring
    parent.add(mesh);
    n.mats.push(mat);
    slot.meshes.push(mesh);
  }

  // feature edges are costly on big assemblies: build them after the first frame, in slices
  scheduleEdges() {
    const queue = this.slots.flatMap((s) => s.meshes);
    const gen = (this.edgeGen = (this.edgeGen || 0) + 1);
    const step = () => {
      if (gen !== this.edgeGen || !this.edges) return;
      const t0 = performance.now();
      while (queue.length && performance.now() - t0 < 30) this.addEdges(queue.shift());
      this.paint();
      if (queue.length) setTimeout(step, 0);
    };
    setTimeout(step, 50);
  }

  addEdges(mesh) {
    if (mesh.userData.edges || mesh.geometry.index?.count > 1_500_000) return;
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 28),
      new THREE.LineBasicMaterial({ color: 0x23211d, transparent: true, opacity: 0.38, clippingPlanes: [this.clipPlane] }));
    e.raycast = () => {};
    mesh.add(e);
    mesh.userData.edges = e;
  }

  setEdges(on) {
    this.edges = on;
    for (const s of this.slots) for (const m of s.meshes) if (m.userData.edges) m.userData.edges.visible = on;
    if (on) this.scheduleEdges();
    this.render();
  }

  disposeSlot(s) {
    s.scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); });
  }

  // ---- visibility / selection / colouring ------------------------------------
  applyVisibility(slot) {
    const walk = (n) => { n.outer.visible = !n.hidden; n.children.forEach(walk); };
    slot.model.roots.forEach(walk);
  }

  refresh() {
    for (const s of this.slots) this.applyVisibility(s);
    this.paint();
  }

  // style: per part { color?: hex, ghost?: bool }
  paint() {
    for (const s of this.slots) {
      for (const p of s.model.parts) {
        const st = s.style?.get(p) || {};
        for (const mat of p.mats || []) {
          const sel = this.selected.has(p);
          mat.color.copy(sel ? SELECT : st.color !== undefined ? new THREE.Color(st.color) : mat.userData.base);
          const ghost = !!st.ghost;
          mat.transparent = ghost; mat.opacity = ghost ? 0.13 : 1; mat.depthWrite = !ghost;
          mat.userData.ghost = ghost;
          mat.emissive.copy(sel ? SELECT : new THREE.Color(0));
          mat.emissiveIntensity = sel ? 0.25 : 0;
          mat.needsUpdate = true;
        }
        for (const o of p.inner?.children || []) if (o.userData.edges) o.userData.edges.visible = this.edges && !st.ghost;
      }
    }
    this.render();
  }

  setStyle(slotIndex, style) {
    if (this.slots[slotIndex]) this.slots[slotIndex].style = style;
  }

  select(parts) {
    this.selected = new Set(parts);
    this.paint();
  }

  // ---- explode -------------------------------------------------------------------
  setExplode(f) { this.explode = f; this.applyExplode(); this.render(); }

  applyExplode() {
    const f = this.explode;
    const v = new THREE.Vector3(), q = new THREE.Quaternion();
    for (const s of this.slots) {
      s.root.updateMatrixWorld(true);
      const walk = (n, parentCenter, parentInner) => {
        n.outer.position.set(0, 0, 0);
        if (f > 0 && n.center0 && parentCenter) {
          // radial from the parent's centre, or along the part's own ExplodeDirection (explode.js)
          v.fromArray(explodeOffset({ center: n.center0.toArray(), parentCenter: parentCenter.toArray(), dir: n.explode,
            rootQ: this.orientation }, f));
          // world offset -> the parent's local frame
          parentInner.updateMatrixWorld(true);
          parentInner.matrixWorld.decompose(new THREE.Vector3(), q, new THREE.Vector3());
          v.applyQuaternion(q.invert());
          n.outer.position.copy(v);
        }
        n.outer.updateMatrixWorld(true);
        for (const c of n.children) walk(c, n.center0, n.inner);
      };
      for (const r of s.model.roots) walk(r, s.center0, s.root);
    }
  }

  // ---- section -----------------------------------------------------------------
  unionBox() {
    const b = new THREE.Box3();
    for (const s of this.slots) b.union(s.box);
    return b;
  }

  setSection(sec) { // { axis: 'x'|'y'|'z', t: 0..1, flip } or null
    this.section = sec;
    this.sectionOn.value = !!sec;
    this.updateSectionHelper();
    this.render();
  }

  updateSectionHelper() {
    for (const s of this.slots) if (s.planeHelper) { s.scene.remove(s.planeHelper); s.planeHelper = null; }
    const sec = this.section;
    const box = this.unionBox();
    if (!sec || box.isEmpty()) {
      this.clipPlane.set(new THREE.Vector3(-1, 0, 0), 1e9);
      return;
    }
    const i = { x: 0, y: 1, z: 2 }[sec.axis];
    const lo = box.min.getComponent(i), hi = box.max.getComponent(i);
    const d = lo + (hi - lo) * sec.t;
    const n = new THREE.Vector3(); n.setComponent(i, sec.flip ? 1 : -1);
    this.clipPlane.set(n, sec.flip ? -d : d);
    // outline of the cut, inflated a little
    const pad = box.getSize(new THREE.Vector3()).length() * 0.04;
    const a = (i + 1) % 3, b = (i + 2) % 3;
    const pts = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]].map(([u, w]) => {
      const p = new THREE.Vector3();
      p.setComponent(i, d);
      p.setComponent(a, u ? box.max.getComponent(a) + pad : box.min.getComponent(a) - pad);
      p.setComponent(b, w ? box.max.getComponent(b) + pad : box.min.getComponent(b) - pad);
      return p;
    });
    for (const s of this.slots) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineDashedMaterial({ color: 0xe5531a, dashSize: pad * 0.5, gapSize: pad * 0.3 }));
      line.computeLineDistances();
      s.planeHelper = line;
      s.scene.add(line);
    }
  }

  // ---- camera ----------------------------------------------------------------
  fit(dir = null, parts = null) {
    const box = new THREE.Box3();
    if (parts && parts.length) for (const p of parts) box.expandByObject(p.outer);
    else for (const s of this.slots) {
      s.root.traverseVisible((o) => { if (o.isMesh) box.expandByObject(o); });
    }
    if (box.isEmpty()) box.copy(this.unionBox());
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = box.getSize(new THREE.Vector3()).length() / 2 || 1;
    const d = dir ? new THREE.Vector3(...dir) : forwardOf(this.camera).negate();
    d.normalize();
    // fit the bounding sphere in the narrower of the two view angles (half width when side by side)
    const el = this.renderer.domElement;
    const aspect = (el.clientWidth / (this.mode === 'side' && this.slots.length === 2 ? 2 : 1)) / (el.clientHeight || 1);
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
    const dist = r / Math.sin(Math.min(vfov, hfov) / 2) * 1.05;
    const pos = c.clone().addScaledVector(d, dist);
    if (dir) lookFrom(this.camera, pos, c, viewUp(dir));
    else { this.camera.position.copy(pos); this.camera.updateMatrixWorld(); }
    this.camera.near = dist / 1000; this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.setPivot(null);
    this.controls.target.copy(c);
    this.render();
  }

  // a standard view (front/back/left/right/top/bottom/iso) or any direction [x, y, z] from the model
  // to the camera. With a picked pivot the camera turns about it; otherwise the view is refitted.
  view(nameOrDir) {
    const dir = Array.isArray(nameOrDir) ? nameOrDir : VIEWS[nameOrDir];
    if (!dir) return;
    if (!this.controls.pivotLocked) return this.fit(dir);
    const t = this.controls.target;
    const dist = this.camera.position.distanceTo(t);
    lookFrom(this.camera, t.clone().addScaledVector(new THREE.Vector3(...dir).normalize(), dist), t, viewUp(dir));
    this.render();
  }

  // orbit pivot: a world point (the camera does not move), or null for the centre of the view's box
  setPivot(point) {
    const c = this.controls;
    if (point) { c.target.copy(point); c.pivotLocked = true; }
    else if (c.pivotLocked) {
      c.pivotLocked = false;
      // back to the default: the visible models' box centre, at its depth on the view axis
      const box = this.visibleBox();
      const centre = box.isEmpty() ? c.target.clone() : box.getCenter(new THREE.Vector3());
      c.target.copy(centre);
    }
    this.render();
  }

  visibleBox() {
    const box = new THREE.Box3();
    for (const s of this.slots) s.root.traverseVisible((o) => { if (o.isMesh) box.expandByObject(o); });
    return box;
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.render();
  }

  // ---- render ----------------------------------------------------------------
  render() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = null; this.draw(); });
  }

  draw() {
    const r = this.renderer;
    const w = r.domElement.clientWidth, h = r.domElement.clientHeight;
    const lightDir = forwardOf(this.camera).negate().add(new THREE.Vector3(0.3, 0.2, 0.6)).normalize();
    for (const s of this.slots) {
      s.key.position.copy(this.controls.target).addScaledVector(lightDir, 1000);
      s.key.target.position.copy(this.controls.target);
      s.key.target.updateMatrixWorld();
    }
    r.setScissorTest(false);
    r.clear();
    if (this.mode === 'side' && this.slots.length === 2) {
      this.camera.aspect = (w / 2) / h;
      this.camera.updateProjectionMatrix();
      r.setScissorTest(true);
      this.slots.forEach((s, i) => {
        r.setViewport(i * w / 2, 0, w / 2, h);
        r.setScissor(i * w / 2, 0, w / 2, h);
        r.render(s.scene, this.camera);
        r.autoClear = false;
        r.render(this.overlay, this.camera);
        r.autoClear = true;
      });
      r.setScissorTest(false);
    } else {
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      r.setViewport(0, 0, w, h);
      r.autoClear = false;
      // overlay: the newer revision first, the ghosted older one on top
      for (const s of [...this.slots].reverse()) r.render(s.scene, this.camera);
      r.render(this.overlay, this.camera);
      r.autoClear = true;
    }
    this.onFrame?.();
  }

  // world point -> CSS pixels in the canvas (in slot i's half when side by side), or null when behind
  project(p, slotIndex = 0) {
    const el = this.renderer.domElement;
    const side = this.isSide();
    const w = el.clientWidth / (side ? 2 : 1), h = el.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const v = p.clone().project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    return [(v.x + 1) / 2 * w + (side ? slotIndex * w : 0), (1 - v.y) / 2 * h];
  }

  // what is under a client point: { hit, slotIndex, node } or null
  raycast(clientX, clientY) {
    const el = this.renderer.domElement;
    const rect = el.getBoundingClientRect();
    let x = (clientX - rect.left) / rect.width, slotIndex = null;
    if (this.isSide()) { slotIndex = x < 0.5 ? 0 : 1; x = (x % 0.5) * 2; }
    const ndc = new THREE.Vector2(x * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    this.camera.aspect = this.isSide() ? (rect.width / 2) / rect.height : rect.width / rect.height;
    this.camera.updateProjectionMatrix();
    ray.setFromCamera(ndc, this.camera);
    const slots = slotIndex === null ? this.slots.map((s, i) => [s, i]) : [[this.slots[slotIndex], slotIndex]];
    let best = null;
    for (const [s, i] of slots) {
      for (const hit of ray.intersectObjects(s.meshes.filter((m) => isShown(m) && !m.material.transparent), false)) {
        if (this.section && this.clipPlane.distanceToPoint(hit.point) < 0) continue;
        if (!best || hit.distance < best.hit.distance) best = { hit, slotIndex: i, node: hit.object.userData.node };
        break;
      }
    }
    return best;
  }

  // ---- picking -----------------------------------------------------------------
  bindPicking() {
    const el = this.renderer.domElement;
    let down = null;
    el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    el.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      down = null;
      if (e.button !== 0) return;
      const best = this.raycast(e.clientX, e.clientY);
      if (this.onClick?.(e, best)) return;
      this.onPick?.(best ? best.node : null, best ? best.slotIndex : null, e, best);
    });
  }

  screenshot() { this.draw(); return this.renderer.domElement.toDataURL('image/png'); }

  // a fixed iso view of the newest model on a light background, whatever the theme:
  // a PNG Blob of size x size, rendered 2x in a throwaway renderer and scaled down
  async thumbnail(size = 256) {
    const s = this.slots[this.slots.length - 1];
    if (!s) return null;
    const W = size * 2;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = W;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    try {
      r.setPixelRatio(1);
      r.setSize(W, W, false);
      r.setClearColor(0xf2f0ea, 1);
      const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 1e6);
      const box = new THREE.Box3();
      s.root.traverseVisible((o) => { if (o.isMesh) box.expandByObject(o); });
      if (box.isEmpty()) box.copy(s.box);
      const c = box.getCenter(new THREE.Vector3());
      const rad = box.getSize(new THREE.Vector3()).length() / 2 || 1;
      const dist = (rad / Math.sin(THREE.MathUtils.degToRad(cam.fov) / 2)) * 1.0;
      const d = new THREE.Vector3(...VIEWS.iso).normalize();
      lookFrom(cam, c.clone().addScaledVector(d, dist), c, [0, 0, 1]);
      cam.near = dist / 1000; cam.far = dist * 10; cam.updateProjectionMatrix();
      s.key.position.copy(c).addScaledVector(d.clone().add(new THREE.Vector3(0.3, 0.2, 0.6)).normalize(), 1000);
      s.key.target.position.copy(c); s.key.target.updateMatrixWorld();
      // no section in a thumbnail
      const sec = this.sectionOn.value, plane = this.clipPlane.clone(), helper = s.planeHelper;
      this.sectionOn.value = false; this.clipPlane.set(new THREE.Vector3(-1, 0, 0), 1e9);
      if (helper) helper.visible = false;
      r.render(s.scene, cam);
      this.sectionOn.value = sec; this.clipPlane.copy(plane);
      if (helper) helper.visible = true;
      const out = document.createElement('canvas');
      out.width = out.height = size;
      const ctx = out.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas, 0, 0, size, size);
      return await new Promise((res) => out.toBlob(res, 'image/png'));
    } finally {
      r.dispose();
      r.forceContextLoss();
      this.render();
    }
  }
}

function isShown(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}
