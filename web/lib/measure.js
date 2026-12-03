// Measurement geometry on occt-import-js tessellations. Pure functions, no three.js.
//
// occt-import-js gives no B-rep edges, only `brep_faces`: the triangle range of every
// B-rep face, with each face carrying its own copy of its vertices. So:
//   - vertices are welded by position;
//   - a triangle side whose two triangles belong to different B-rep faces (or that has
//     only one triangle) lies on a B-rep edge; sides are grouped by the pair of faces
//     they separate and chained into polylines = the B-rep edges;
//   - a B-rep vertex is where such a chain ends.
// The tessellation samples curves exactly (points lie on the true circle), so a
// circle fitted to an edge's points gives the true diameter, up to float32 rounding.

// ---- small linear algebra ----------------------------------------------------------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = norm(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// eigen-decomposition of a symmetric 3x3 (Jacobi); returns values ascending with their vectors
export function eigSym3(m) {
  const a = [[m[0][0], m[0][1], m[0][2]], [m[1][0], m[1][1], m[1][2]], [m[2][0], m[2][1], m[2][2]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-300) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { // rotate columns
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) { // rotate rows
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  return [0, 1, 2].map((i) => ({ value: a[i][i], vector: unit([v[0][i], v[1][i], v[2][i]]) }))
    .sort((x, y) => x.value - y.value);
}

function solve3(A, b) { // Cramer's rule
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(A);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-300) return null;
  return [0, 1, 2].map((i) => det(A.map((row, r) => row.map((x, c) => (c === i ? b[r] : x)))) / d);
}

// algebraic (Kåsa) circle fit in 2D; coordinates are centred first for conditioning
function fitCircle2D(xy) {
  const n = xy.length;
  let mx = 0, my = 0;
  for (const [x, y] of xy) { mx += x; my += y; }
  mx /= n; my /= n;
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sxz = 0, syz = 0, sz = 0;
  for (const [x0, y0] of xy) {
    const x = x0 - mx, y = y0 - my, z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sxz += x * z; syz += y * z; sz += z;
  }
  const s = solve3([[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], [-sxz, -syz, -sz]);
  if (!s) return null;
  const cx = -s[0] / 2, cy = -s[1] / 2, r2 = cx * cx + cy * cy - s[2];
  if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  let e = 0;
  for (const [x0, y0] of xy) { const d = Math.hypot(x0 - mx - cx, y0 - my - cy) - r; e += d * d; }
  return { cx: cx + mx, cy: cy + my, r, rms: Math.sqrt(e / n) };
}

function centroid(pts) {
  const c = [0, 0, 0];
  for (const p of pts) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  return c.map((x) => x / pts.length);
}

function scatter(vecs, about = [0, 0, 0]) {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of vecs) {
    const d = sub(p, about);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i][j] += d[i] * d[j];
  }
  return m;
}

// circle through 3D points: { circular, center, normal, radius, rms }
export function fitCircle3D(pts) {
  const bad = { circular: false };
  if (pts.length < 4) return bad;
  const c = centroid(pts);
  const [e0, e1, e2] = eigSym3(scatter(pts, c));
  const spread = e2.value / pts.length;
  if (!(spread > 0)) return bad;
  // straight: the points spread along one direction only
  if (e1.value / pts.length < spread * 1e-6) return bad;
  const n = e0.vector, u = e2.vector, v = cross(n, u);
  const planeRms = Math.sqrt(Math.max(e0.value, 0) / pts.length);
  const f = fitCircle2D(pts.map((p) => { const d = sub(p, c); return [dot(d, u), dot(d, v)]; }));
  if (!f) return bad;
  const center = [0, 1, 2].map((k) => c[k] + f.cx * u[k] + f.cy * v[k]);
  const tol = f.r * 2e-4 + 2e-5;
  // a circle much larger than the points' extent is a nearly straight run, not a circle we can trust
  const extent = Math.sqrt(spread) * 2;
  const circular = f.rms <= tol && planeRms <= tol && f.r < extent * 50;
  return { circular, center, normal: n, radius: f.r, rms: f.rms };
}

export function polylineLength(pts, closed) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += norm(sub(pts[i], pts[i - 1]));
  if (closed && pts.length > 2) s += norm(sub(pts[0], pts[pts.length - 1]));
  return s;
}

// ---- topology from brep_faces --------------------------------------------------------
// faces: flat [first, last, first, last, ...] triangle ranges (inclusive), one pair per B-rep face
export function buildTopology(positions, index, faces) {
  const nv = positions.length / 3, nt = index.length / 3;
  // weld by position: occt-import-js duplicates the vertices along shared edges bit for bit,
  // the quantum only absorbs float noise
  let ext = 0;
  for (let i = 0; i < positions.length; i++) ext = Math.max(ext, Math.abs(positions[i]));
  const q = Math.max(ext, 1) * 1e-7;
  const key = new Map(), weld = new Int32Array(nv), pts = [];
  for (let i = 0; i < nv; i++) {
    const k = `${Math.round(positions[3 * i] / q)},${Math.round(positions[3 * i + 1] / q)},${Math.round(positions[3 * i + 2] / q)}`;
    let id = key.get(k);
    if (id === undefined) { id = pts.length; key.set(k, id); pts.push([positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]); }
    weld[i] = id;
  }
  const triFace = new Int32Array(nt).fill(0);
  const nFaces = faces ? faces.length / 2 : 1;
  if (faces) for (let f = 0; f < nFaces; f++) for (let t = faces[2 * f]; t <= faces[2 * f + 1] && t < nt; t++) triFace[t] = f;
  // triangle sides
  const W = pts.length;
  const sides = new Map();
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const a = weld[index[3 * t + k]], b = weld[index[3 * t + ((k + 1) % 3)]];
      if (a === b) continue;
      const lo = Math.min(a, b), hi = Math.max(a, b), sk = lo * W + hi;
      let s = sides.get(sk);
      if (!s) { s = { a: lo, b: hi, faces: [] }; sides.set(sk, s); }
      s.faces.push(triFace[t]);
    }
  }
  // feature sides grouped by the faces they separate
  const groups = new Map();
  for (const s of sides.values()) {
    const distinct = [...new Set(s.faces)].sort((x, y) => x - y);
    if (distinct.length === 1 && s.faces.length >= 2) continue; // inside one face (or its seam)
    const gk = distinct.length === 1 ? `${distinct[0]}|-1` : distinct.join('|');
    let g = groups.get(gk);
    if (!g) { g = { faces: distinct, segs: [] }; groups.set(gk, g); }
    g.segs.push([s.a, s.b]);
  }
  // chain each group into polylines
  const edges = [], endpoints = new Set();
  for (const g of groups.values()) {
    const adj = new Map();
    g.segs.forEach(([a, b], i) => {
      if (!adj.has(a)) adj.set(a, []); if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push(i); adj.get(b).push(i);
    });
    const used = new Uint8Array(g.segs.length);
    const walk = (start, closedHint) => {
      const verts = [start];
      let cur = start;
      for (;;) {
        const next = (adj.get(cur) || []).find((i) => !used[i]);
        if (next === undefined) break;
        used[next] = 1;
        const [a, b] = g.segs[next];
        cur = a === cur ? b : a;
        if (closedHint && cur === start) return { verts, closed: true };
        verts.push(cur);
        if (adj.get(cur).length !== 2) break; // a junction or an end: the B-rep edge stops here
      }
      return { verts, closed: false };
    };
    // open chains start at vertices whose degree is not 2
    for (const [v, list] of adj) {
      if (list.length === 2) continue;
      while (list.some((i) => !used[i])) {
        const e = walk(v, false);
        if (e.verts.length > 1) edges.push({ faces: g.faces, verts: e.verts, closed: false });
      }
    }
    // what is left are loops
    for (let i = 0; i < g.segs.length; i++) {
      if (used[i]) continue;
      const e = walk(g.segs[i][0], true);
      edges.push({ faces: g.faces, verts: e.verts, closed: e.closed });
    }
  }
  for (const e of edges) if (!e.closed) { endpoints.add(e.verts[0]); endpoints.add(e.verts[e.verts.length - 1]); }
  return { points: pts, weld, triFace, faceCount: nFaces, edges, vertices: [...endpoints] };
}

// length, and a circle when the edge is one: { length, closed, circle?: {center, normal, radius} }
export function edgeInfo(topo, edge) {
  const pts = edge.verts.map((i) => topo.points[i]);
  const length = polylineLength(pts, edge.closed);
  const out = { length, closed: edge.closed, points: pts };
  if (pts.length >= (edge.closed ? 4 : 5)) {
    const f = fitCircle3D(pts);
    if (f.circular) out.circle = { center: f.center, normal: f.normal, radius: f.radius, rms: f.rms };
  }
  return out;
}

// a cylinder from points with normals: the axis is the direction every normal is perpendicular to
export function fitCylinder(pts, nrm) {
  if (pts.length < 4) return { kind: 'other' };
  const ns = nrm.map(unit);
  const [e0, e1, e2] = eigSym3(scatter(ns));
  const N = ns.length;
  if (e1.value / N < 1e-5 && e0.value / N < 1e-5) return { kind: 'plane', normal: unit(centroid(ns)) };
  if (!(e0.value / N < 1e-4 && e1.value / N > 1e-3)) return { kind: 'other', spread: [e0.value / N, e1.value / N, e2.value / N] };
  const axis = e0.vector, u = unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), v = cross(axis, u);
  const f = fitCircle2D(pts.map((p) => [dot(p, u), dot(p, v)]));
  if (!f || f.rms > f.r * 2e-3 + 1e-4) return { kind: 'other' };
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { const t = dot(p, axis); if (t < lo) lo = t; if (t > hi) hi = t; }
  const mid = (lo + hi) / 2;
  const center = [0, 1, 2].map((k) => f.cx * u[k] + f.cy * v[k] + mid * axis[k]);
  return { kind: 'cylinder', axis, center, radius: f.r, length: hi - lo, rms: f.rms };
}

// one B-rep face: { kind: 'cylinder', radius, axis, center, length } | { kind: 'plane', normal, area } | { kind: 'other', area }
export function faceInfo(positions, normals, index, topo, face) {
  const verts = new Set();
  let area = 0;
  const P = (i) => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
  for (let t = 0; t < topo.triFace.length; t++) {
    if (topo.triFace[t] !== face) continue;
    const a = index[3 * t], b = index[3 * t + 1], c = index[3 * t + 2];
    verts.add(a); verts.add(b); verts.add(c);
    area += norm(cross(sub(P(b), P(a)), sub(P(c), P(a)))) / 2;
  }
  const ids = [...verts];
  const pts = ids.map(P);
  let res;
  if (normals) res = fitCylinder(pts, ids.map((i) => [normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]]));
  else res = { kind: 'other' };
  if (res.kind === 'plane' || res.kind === 'other') {
    if (res.kind === 'other' && !normals) {
      const [e0] = eigSym3(scatter(pts, centroid(pts)));
      if (e0.value / pts.length < 1e-10) res = { kind: 'plane', normal: e0.vector };
    }
  }
  return { ...res, area };
}

// ---- picking helpers -----------------------------------------------------------------
export function distToSegment2D(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return { d: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t };
}

// index of the screen point nearest the cursor within tol pixels, or -1
export function nearestVertex(screenPts, cursor, tol) {
  let best = -1, bd = tol;
  screenPts.forEach((p, i) => {
    if (!p) return;
    const d = Math.hypot(p[0] - cursor[0], p[1] - cursor[1]);
    if (d <= bd) { bd = d; best = i; }
  });
  return best;
}

export const fmtMm = (v) => `${v.toFixed(2)} mm`;
