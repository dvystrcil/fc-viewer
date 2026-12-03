// The view navigator in the corner, after OrcaSlicer 2.5.3's "3D Navigator"
// (ImGuizmo::ViewManipulate, deps_src/imguizmo/ImGuizmo.cpp, called from
// GLCanvas3D::_render_3d_navigator): a plain grey cube labelled Front/Back/Left/Right/Top/Bottom,
// three axis lines (X red, Y green, Z blue) along the edges from one corner, no arrows.
// Each face is cut 3x3 (corner bands a quarter wide, as in ImGuizmo's panelPosition/panelSize),
// so a click picks one of 26 directions: a face, an edge or a corner view.
//
// Coordinates: world Z up, front = looking along +Y (camera on -Y), right = camera on +X.

export const VIEWS = {
  front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1],
  iso: [1, -1, 1],
};

// FreeCAD's number keys
export const KEYS = { 0: 'iso', 1: 'front', 2: 'top', 3: 'right', 4: 'back', 5: 'bottom', 6: 'left' };

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };

// camera up for a view direction (model -> camera): world Z, or Y when looking along Z
export function viewUp(dir) {
  const d = unit(dir);
  if (Math.abs(d[2]) > 0.999) return [0, d[2] > 0 ? 1 : -1, 0];
  return [0, 0, 1];
}

// screen basis: right, up, and back (from the model toward the viewer)
export function basisFor(dir, up) {
  const back = unit(dir);
  const right = unit(cross(up, back));
  return { right, up: cross(back, right), back };
}

// n: outward normal; u, v: the face's in-plane axes; tr, tu: the label's right and up as seen from outside
export const FACES = [
  { label: 'Right', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], tr: [0, 1, 0], tu: [0, 0, 1] },
  { label: 'Left', n: [-1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], tr: [0, -1, 0], tu: [0, 0, 1] },
  { label: 'Back', n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1], tr: [-1, 0, 0], tu: [0, 0, 1] },
  { label: 'Front', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], tr: [1, 0, 0], tu: [0, 0, 1] },
  { label: 'Top', n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], tr: [1, 0, 0], tu: [0, 1, 0] },
  { label: 'Bottom', n: [0, 0, -1], u: [1, 0, 0], v: [0, 1, 0], tr: [1, 0, 0], tu: [0, -1, 0] },
];

const proj = (b, p) => [dot(p, b.right), dot(p, b.up)];

// the faces with their screen polygons (cube spans -0.5..0.5), back faces flagged invisible
export function cubeFaces(b) {
  return FACES.map((f) => {
    const corner = (s, t) => f.n.map((x, k) => 0.5 * x + 0.5 * s * f.u[k] + 0.5 * t * f.v[k]);
    const poly = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => proj(b, corner(s, t)));
    const facing = dot(f.n, b.back);
    return { ...f, poly, facing, visible: facing > 1e-6 };
  });
}

// the 3x3 panels of one face, as screen polygons, each with the view direction it stands for
export function facePanels(b, f) {
  const cuts = [-0.5, -0.25, 0.25, 0.5];
  const out = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const pt = (s, t) => proj(b, f.n.map((x, k) => 0.5 * x + s * f.u[k] + t * f.v[k]));
    out.push({
      dir: f.n.map((x, k) => x + (i - 1) * f.u[k] + (j - 1) * f.v[k]),
      poly: [pt(cuts[i], cuts[j]), pt(cuts[i + 1], cuts[j]), pt(cuts[i + 1], cuts[j + 1]), pt(cuts[i], cuts[j + 1])],
    });
  }
  return out;
}

// screen point (cube units, x right, y up) -> the view direction under it, or null
export function pickCube(b, [x, y]) {
  let best = null;
  for (const f of FACES) {
    const nb = dot(f.n, b.back);
    if (nb <= 1e-6) continue;
    // p = x right + y up + t back on the plane n.p = 0.5
    const t = (0.5 - x * dot(f.n, b.right) - y * dot(f.n, b.up)) / nb;
    const p = [0, 1, 2].map((k) => x * b.right[k] + y * b.up[k] + t * b.back[k]);
    const a = dot(p, f.u), c = dot(p, f.v);
    if (Math.abs(a) > 0.5 + 1e-9 || Math.abs(c) > 0.5 + 1e-9) continue;
    if (best && t <= best.t) continue;
    const band = (s) => (s < -0.25 ? -1 : s > 0.25 ? 1 : 0);
    const dir = f.n.map((n, k) => n + band(a) * f.u[k] + band(c) * f.v[k]);
    best = { t, dir: dir.map((d) => d + 0) };
  }
  return best ? best.dir : null;
}

// ---- drawing (canvas 2D) ------------------------------------------------------------
// cube units -> pixels, as a fraction of the canvas size (shared by drawing and hit testing)
export const NAV_SCALE = 0.42;

// colours: { face, faceEdge, text, hover, x, y, z }
export function drawNavCube(ctx, b, size, colors, hoverDir = null) {
  const s = size * NAV_SCALE; // leaves room for the axis labels
  const cx = size / 2, cy = size / 2;
  const P = ([x, y]) => [cx + x * s, cy - y * s];
  ctx.clearRect(0, 0, size, size);
  ctx.lineJoin = 'round';
  const faces = cubeFaces(b).filter((f) => f.visible).sort((p, q) => p.facing - q.facing);
  for (const f of faces) {
    ctx.beginPath();
    f.poly.map(P).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = colors.face;
    ctx.fill();
    ctx.strokeStyle = colors.faceEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
    if (hoverDir) for (const pn of facePanels(b, f)) {
      if (pn.dir.some((d, k) => d !== hoverDir[k])) continue;
      ctx.beginPath();
      pn.poly.map(P).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = colors.hover;
      ctx.fill();
    }
    // the label, mapped onto the face (an affine map is exact for an orthographic cube)
    const o = P(proj(b, f.n.map((x) => 0.5 * x)));
    const r = proj(b, f.tr), u = proj(b, f.tu);
    const k = s / 84; // 'Bottom' takes about three quarters of a face
    ctx.save();
    ctx.setTransform(r[0] * k, -r[1] * k, -u[0] * k, u[1] * k, o[0], o[1]);
    ctx.fillStyle = colors.text;
    ctx.font = '600 19px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = Math.min(1, f.facing * 2.2);
    ctx.fillText(f.label, 0, 0);
    ctx.restore();
  }
  // axes from the (-,-,-) corner along the cube edges, as in Orca (no arrow heads)
  const origin = [-0.5, -0.5, -0.5];
  const axes = [[[1, 0, 0], colors.x, 'X'], [[0, 1, 0], colors.y, 'Y'], [[0, 0, 1], colors.z, 'Z']];
  for (const [d, col, label] of axes) {
    const a = P(proj(b, origin)), e = P(proj(b, origin.map((x, k) => x + d[k] * 1.08)));
    const l = P(proj(b, origin.map((x, k) => x + d[k] * 1.2)));
    ctx.strokeStyle = col; ctx.lineWidth = 2.5;
    ctx.globalAlpha = dot(d, b.back) < -0.35 ? 0.4 : 1;
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...e); ctx.stroke();
    ctx.fillStyle = col; ctx.font = `600 ${Math.round((size / 128) * 12)}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, l[0], l[1]);
    ctx.globalAlpha = 1;
  }
}
