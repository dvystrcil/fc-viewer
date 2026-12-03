// The Measure tool: point-to-point distance (snapped to B-rep vertices and circle centres),
// edge length, and the diameter/radius of a circular edge or a cylindrical face.
// Geometry is in web/lib/measure.js; this file does picking, drawing and bookkeeping.
// Everything is measured in the displayed (world) frame, in mm.
import * as THREE from 'three';
import { buildTopology, edgeInfo, faceInfo, distToSegment2D, nearestVertex, fmtMm } from './measure.js';

const EDGE_PX = 7, SNAP_PX = 10;
const COLOR = 0xe5531a, PENDING = 0x1e6bff;

export function topologyOf(src) {
  if (src.topo === undefined) src.topo = src.index ? buildTopology(src.positions, src.index, src.faces) : null;
  return src.topo;
}

export class MeasureTool {
  constructor(viewer, onChange) {
    this.viewer = viewer;
    this.onChange = onChange;
    this.mode = 'edge'; // 'edge' (edge / diameter) | 'distance'
    this.results = [];
    this.pending = null; // first point of a distance
    this.group = new THREE.Group();
    viewer.overlay.add(this.group);
  }

  dispose() { this.viewer.overlay.remove(this.group); this.clearGraphics(); }

  setMode(m) { this.mode = m; this.pending = null; this.redraw(); this.onChange?.(); }

  clear() { this.results = []; this.pending = null; this.redraw(); this.onChange?.(); }

  // a click in the viewport while measuring
  click(e, best) {
    if (!best) { this.onChange?.('nothing under the cursor'); return; }
    const { hit, slotIndex, node } = best;
    const mesh = hit.object, src = mesh.userData.src;
    const cursor = this.cursorPx(e);
    if (this.mode === 'distance') {
      const p = this.snapPoint(mesh, src, hit, cursor, slotIndex);
      if (!this.pending) { this.pending = { ...p, slotIndex }; this.redraw(); this.onChange?.(); return; }
      const a = this.pending.point, b = p.point;
      const d = a.distanceTo(b);
      this.results.push({ kind: 'distance', a, b, value: d, delta: b.clone().sub(a).toArray(), anchor: a.clone().lerp(b, 0.5), slotIndex,
        title: `${this.pending.label} → ${p.label}`, exploded: this.viewer.explode > 0 });
      this.pending = null;
      this.redraw(); this.onChange?.();
      return;
    }
    const topo = topologyOf(src);
    if (!topo || !src.faces) {
      this.onChange?.(`${node.label} is a mesh without B-rep faces: only point-to-point distance works on it`);
      return;
    }
    const face = topo.triFace[hit.faceIndex];
    const toWorld = (p) => new THREE.Vector3(...p).applyMatrix4(mesh.matrixWorld);
    // an edge of the clicked face near the cursor?
    let bestEdge = null;
    for (const edge of topo.edges) {
      if (!edge.faces.includes(face)) continue;
      const scr = edge.verts.map((i) => this.viewer.project(toWorld(topo.points[i]), slotIndex));
      const n = scr.length;
      for (let i = 0; i < n - (edge.closed ? 0 : 1); i++) {
        const a = scr[i], b = scr[(i + 1) % n];
        if (!a || !b) continue;
        const { d } = distToSegment2D(cursor, a, b);
        if (d <= EDGE_PX && (!bestEdge || d < bestEdge.d)) bestEdge = { d, edge };
      }
    }
    const scale = new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld).x; // 1 for rigid placements
    if (bestEdge) {
      const info = edgeInfo(topo, bestEdge.edge);
      const pts = info.points.map(toWorld);
      if (info.circle) {
        const r = info.circle.radius * scale;
        this.results.push({ kind: 'circle', radius: r, value: 2 * r, length: info.length * scale, pts, closed: info.closed,
          center: toWorld(info.circle.center), anchor: pts[0], slotIndex, title: `${node.label}: circular edge` });
      } else {
        this.results.push({ kind: 'edge', value: info.length * scale, pts, closed: info.closed, anchor: pts[Math.floor(pts.length / 2)], slotIndex,
          title: `${node.label}: edge` });
      }
      this.redraw(); this.onChange?.();
      return;
    }
    const f = faceInfo(src.positions, src.normals, src.index, topo, face);
    const tris = [];
    for (let t = 0; t < topo.triFace.length; t++) if (topo.triFace[t] === face) tris.push(t);
    if (f.kind === 'cylinder') {
      const r = f.radius * scale;
      this.results.push({ kind: 'cylinder', radius: r, value: 2 * r, length: f.length * scale, tris, mesh, src,
        center: toWorld(f.center), anchor: hit.point.clone(), slotIndex, title: `${node.label}: cylindrical face` });
    } else if (f.kind === 'plane') {
      this.results.push({ kind: 'plane', area: f.area * scale * scale, tris, mesh, src, anchor: hit.point.clone(), slotIndex,
        title: `${node.label}: flat face` });
    } else {
      this.results.push({ kind: 'face', area: f.area * scale * scale, tris, mesh, src, anchor: hit.point.clone(), slotIndex,
        title: `${node.label}: curved face (not a cylinder)` });
    }
    this.redraw(); this.onChange?.();
  }

  cursorPx(e) {
    const r = this.viewer.renderer.domElement.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  // the hit point, or a B-rep vertex / circle centre near the cursor
  snapPoint(mesh, src, hit, cursor, slotIndex) {
    const toWorld = (p) => new THREE.Vector3(...p).applyMatrix4(mesh.matrixWorld);
    const cands = [];
    const topo = topologyOf(src);
    if (topo && src.faces) {
      for (const i of topo.vertices) cands.push({ point: toWorld(topo.points[i]), label: 'vertex' });
      const face = topo.triFace[hit.faceIndex];
      for (const edge of topo.edges) {
        if (!edge.faces.includes(face)) continue;
        const info = edgeInfo(topo, edge);
        if (info.circle) cands.push({ point: toWorld(info.circle.center), label: `centre of Ø ${(2 * info.circle.radius).toFixed(2)}` });
      }
    } else if (src.index || src.positions) {
      // a plain mesh: the corners of the triangle under the cursor
      const f = hit.face;
      for (const k of [f.a, f.b, f.c]) cands.push({ point: toWorld([src.positions[3 * k], src.positions[3 * k + 1], src.positions[3 * k + 2]]), label: 'mesh vertex' });
    }
    const scr = cands.map((c) => this.viewer.project(c.point, slotIndex));
    const i = nearestVertex(scr, cursor, SNAP_PX);
    return i >= 0 ? cands[i] : { point: hit.point.clone(), label: 'point' };
  }

  // ---- drawing --------------------------------------------------------------------------
  clearGraphics() {
    for (const o of [...this.group.children]) { o.geometry?.dispose(); o.material?.dispose(); this.group.remove(o); }
  }

  line(pts, closed, color = COLOR) {
    const g = new THREE.BufferGeometry().setFromPoints(closed ? [...pts, pts[0]] : pts);
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
    l.renderOrder = 10;
    this.group.add(l);
  }

  faceHighlight(r) {
    const { src, mesh, tris } = r;
    const pos = new Float32Array(tris.length * 9);
    const v = new THREE.Vector3();
    tris.forEach((t, j) => {
      for (let k = 0; k < 3; k++) {
        const i = src.index[3 * t + k];
        v.set(src.positions[3 * i], src.positions[3 * i + 1], src.positions[3 * i + 2]).applyMatrix4(mesh.matrixWorld);
        pos.set([v.x, v.y, v.z], j * 9 + k * 3);
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: COLOR, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthTest: false }));
    m.renderOrder = 9;
    this.group.add(m);
  }

  redraw() {
    this.clearGraphics();
    for (const r of this.results) {
      if (r.kind === 'distance') this.line([r.a, r.b], false);
      else if (r.kind === 'circle' || r.kind === 'edge') this.line(r.pts, r.closed);
      else this.faceHighlight(r);
    }
    this.viewer.render();
  }

  // ---- text ---------------------------------------------------------------------------------
  static text(r) {
    if (r.kind === 'distance') {
      const [dx, dy, dz] = r.delta.map((x) => Math.abs(x).toFixed(2));
      return { main: fmtMm(r.value), sub: `ΔX ${dx} · ΔY ${dy} · ΔZ ${dz}${r.exploded ? ' · as exploded' : ''}` };
    }
    if (r.kind === 'circle') return { main: `Ø ${fmtMm(r.value)}`, sub: `R ${fmtMm(r.radius)} · ${r.closed ? 'circumference' : 'arc'} ${fmtMm(r.length)}` };
    if (r.kind === 'cylinder') return { main: `Ø ${fmtMm(r.value)}`, sub: `R ${fmtMm(r.radius)} · length ${fmtMm(r.length)}` };
    if (r.kind === 'edge') return { main: `L ${fmtMm(r.value)}`, sub: 'edge length' };
    if (r.kind === 'plane') return { main: `${r.area.toFixed(2)} mm²`, sub: 'flat face area' };
    return { main: `${r.area.toFixed(2)} mm²`, sub: 'face area' };
  }
}
