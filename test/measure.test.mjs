import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitCircle3D, fitCylinder, polylineLength, buildTopology, edgeInfo, faceInfo, nearestVertex, distToSegment2D, fmtMm } from '../web/lib/measure.js';

const near = (a, b, eps) => Math.abs(a - b) <= eps;

// points on a circle of radius r around c in the plane spanned by unit u, v
function circle(c, u, v, r, n, from = 0, to = 2 * Math.PI, closed = true) {
  const pts = [];
  const count = closed ? n : n + 1;
  for (let i = 0; i < count; i++) {
    const t = from + ((to - from) * i) / n;
    pts.push([0, 1, 2].map((k) => c[k] + r * (Math.cos(t) * u[k] + Math.sin(t) * v[k])));
  }
  return pts;
}

test('fitCircle3D recovers centre, radius and normal of a sampled circle in a tilted plane', () => {
  const s = Math.SQRT1_2;
  const pts = circle([10, -4, 7], [s, s, 0], [-0.5, 0.5, s], 1.55, 48);
  const f = fitCircle3D(pts);
  assert.ok(f.circular);
  assert.ok(near(f.radius, 1.55, 1e-9), f.radius);
  assert.ok(near(f.center[0], 10, 1e-9) && near(f.center[1], -4, 1e-9) && near(f.center[2], 7, 1e-9));
  const n = f.normal, expect = [0.5, -0.5, s]; // u x v
  assert.ok(near(Math.abs(n[0] * expect[0] + n[1] * expect[1] + n[2] * expect[2]), 1, 1e-9));
});

test('fitCircle3D fits a quarter arc too', () => {
  const f = fitCircle3D(circle([0, 0, 0], [1, 0, 0], [0, 1, 0], 20, 8, 0, Math.PI / 2, false));
  assert.ok(f.circular);
  assert.ok(near(f.radius, 20, 1e-9));
});

test('fitCircle3D rejects a straight run and a rectangle outline', () => {
  assert.ok(!fitCircle3D([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0]]).circular);
  // (four corners of a square ARE concyclic; with the side midpoints they are not)
  assert.ok(!fitCircle3D([[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 1, 0], [1, 1, 0], [0, 1, 0]]).circular);
  // float32 noise on a big circle is still a circle
  const f = fitCircle3D(circle([300, 200, 100], [1, 0, 0], [0, 0, 1], 2.5, 24).map((p) => p.map((x) => Math.fround(x))));
  assert.ok(f.circular);
  assert.ok(near(f.radius, 2.5, 1e-4));
});

test('polylineLength, open and closed', () => {
  const sq = [[0, 0, 0], [3, 0, 0], [3, 4, 0], [0, 4, 0]];
  assert.equal(polylineLength(sq, false), 10);
  assert.equal(polylineLength(sq, true), 14);
});

// a tessellation the way occt-import-js returns it: every B-rep face has its own vertices
function meshOf(faces) {
  const positions = [], normals = [], index = [], ranges = [];
  for (const f of faces) {
    const base = positions.length / 3, first = index.length / 3;
    for (const p of f.pts) positions.push(...p);
    for (const n of f.nrm) normals.push(...n);
    for (const t of f.tris) index.push(t[0] + base, t[1] + base, t[2] + base);
    ranges.push(first, index.length / 3 - 1);
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), index: Uint32Array.from(index), faces: Int32Array.from(ranges) };
}

function box(sx, sy, sz) {
  const C = (x, y, z) => [x * sx, y * sy, z * sz];
  const quad = (a, b, c, d, n) => ({ pts: [a, b, c, d], nrm: [n, n, n, n], tris: [[0, 1, 2], [0, 2, 3]] });
  return meshOf([
    quad(C(0, 0, 0), C(0, 1, 0), C(1, 1, 0), C(1, 0, 0), [0, 0, -1]),
    quad(C(0, 0, 1), C(1, 0, 1), C(1, 1, 1), C(0, 1, 1), [0, 0, 1]),
    quad(C(0, 0, 0), C(1, 0, 0), C(1, 0, 1), C(0, 0, 1), [0, -1, 0]),
    quad(C(0, 1, 0), C(0, 1, 1), C(1, 1, 1), C(1, 1, 0), [0, 1, 0]),
    quad(C(0, 0, 0), C(0, 0, 1), C(0, 1, 1), C(0, 1, 0), [-1, 0, 0]),
    quad(C(1, 0, 0), C(1, 1, 0), C(1, 1, 1), C(1, 0, 1), [1, 0, 0]),
  ]);
}

test('buildTopology on a box: 12 B-rep edges of the right lengths, 8 vertices, no diagonals', () => {
  const m = box(10, 20, 30);
  const topo = buildTopology(m.positions, m.index, m.faces);
  assert.equal(topo.edges.length, 12);
  assert.equal(topo.vertices.length, 8);
  const lengths = topo.edges.map((e) => edgeInfo(topo, e).length).sort((a, b) => a - b);
  assert.deepEqual(lengths.map((l) => Math.round(l * 1e6) / 1e6), [10, 10, 10, 10, 20, 20, 20, 20, 30, 30, 30, 30]);
  for (const e of topo.edges) assert.ok(!e.closed && e.faces.length === 2);
  assert.equal(topo.triFace[0], 0);
  assert.equal(topo.triFace[11], 5);
});

// a cylinder of radius r and height h along Z: side face (with a seam: duplicated first column), two caps
function cylinder(r, h, n) {
  const side = { pts: [], nrm: [], tris: [] };
  for (let i = 0; i <= n; i++) { // i = n duplicates i = 0: the seam
    const t = (2 * Math.PI * (i % n)) / n, c = Math.cos(t), s = Math.sin(t);
    side.pts.push([r * c, r * s, 0], [r * c, r * s, h]);
    side.nrm.push([c, s, 0], [c, s, 0]);
  }
  for (let i = 0; i < n; i++) { const a = 2 * i; side.tris.push([a, a + 2, a + 3], [a, a + 3, a + 1]); }
  const cap = (z, nz) => {
    const f = { pts: [[0, 0, z]], nrm: [[0, 0, nz]], tris: [] };
    for (let i = 0; i < n; i++) { const t = (2 * Math.PI * i) / n; f.pts.push([r * Math.cos(t), r * Math.sin(t), z]); f.nrm.push([0, 0, nz]); }
    for (let i = 0; i < n; i++) f.tris.push(nz > 0 ? [0, 1 + i, 1 + ((i + 1) % n)] : [0, 1 + ((i + 1) % n), 1 + i]);
    return f;
  };
  return meshOf([side, cap(0, -1), cap(h, 1)]);
}

test('buildTopology on a cylinder: two closed circular edges, the seam is not an edge', () => {
  const m = cylinder(1.5, 10, 32);
  const topo = buildTopology(m.positions, m.index, m.faces);
  assert.equal(topo.edges.length, 2);
  for (const e of topo.edges) {
    assert.ok(e.closed);
    const info = edgeInfo(topo, e);
    assert.ok(info.circle, 'circular');
    assert.ok(near(info.circle.radius, 1.5, 1e-6), info.circle.radius);
    assert.ok(near(info.length, 2 * 32 * 1.5 * Math.sin(Math.PI / 32), 1e-5)); // the polygon's perimeter
  }
});

test('faceInfo: a cylinder wall reports its diameter and axis, a cap is planar', () => {
  const m = cylinder(1.55, 10, 40);
  const topo = buildTopology(m.positions, m.index, m.faces);
  const wall = faceInfo(m.positions, m.normals, m.index, topo, 0);
  assert.equal(wall.kind, 'cylinder');
  assert.ok(near(wall.radius, 1.55, 1e-6), wall.radius);
  assert.ok(near(Math.abs(wall.axis[2]), 1, 1e-9));
  assert.ok(near(wall.length, 10, 1e-6));
  const cap = faceInfo(m.positions, m.normals, m.index, topo, 2);
  assert.equal(cap.kind, 'plane');
  assert.ok(near(cap.normal[2], 1, 1e-9));
  assert.ok(near(cap.area, 0.5 * 40 * 1.55 * 1.55 * Math.sin((2 * Math.PI) / 40), 1e-5));
});

test('fitCylinder needs normals perpendicular to one axis', () => {
  const pts = [], nrm = [];
  for (let i = 0; i < 20; i++) { // a sphere patch is not a cylinder
    const t = i * 0.3, p = i * 0.15;
    const n = [Math.cos(t) * Math.cos(p), Math.sin(t) * Math.cos(p), Math.sin(p)];
    nrm.push(n); pts.push(n.map((x) => 5 * x));
  }
  assert.equal(fitCylinder(pts, nrm).kind, 'other');
});

test('nearestVertex snaps within a pixel tolerance only', () => {
  const screen = [[100, 100], [140, 100], [100, 150]];
  assert.equal(nearestVertex(screen, [104, 103], 8), 0);
  assert.equal(nearestVertex(screen, [120, 120], 8), -1);
  assert.equal(nearestVertex(screen, [137, 101], 8), 1);
});

test('distToSegment2D', () => {
  assert.deepEqual(distToSegment2D([5, 3], [0, 0], [10, 0]), { d: 3, t: 0.5 });
  assert.equal(distToSegment2D([-4, 3], [0, 0], [10, 0]).d, 5);
  assert.equal(distToSegment2D([1, 1], [0, 0], [0, 0]).d, Math.SQRT2);
});

test('fmtMm: millimetres with 2 decimals', () => {
  assert.equal(fmtMm(3.1), '3.10 mm');
  assert.equal(fmtMm(1234.5678), '1234.57 mm');
});
