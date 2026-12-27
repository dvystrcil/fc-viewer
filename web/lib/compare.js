// Compare two revisions part by part.
// A part is matched by its label path in the tree; its geometry is reduced to a
// signature (world bounding box, surface area, volume) so that re-tessellation
// noise does not count as a change, but a moved or reshaped part does.

function transform(m, x, y, z) {
  if (!m) return [x, y, z];
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}

// meshes: [{ positions: Float32Array, index: Uint32Array }], matrix: column-major world matrix or null
export function signature(meshes, matrix = null) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let area = 0, volume = 0;
  for (const { positions: p, index } of meshes) {
    const n = p.length / 3;
    const w = new Float64Array(p.length);
    for (let i = 0; i < n; i++) {
      const v = transform(matrix, p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
      for (let k = 0; k < 3; k++) {
        w[i * 3 + k] = v[k];
        if (v[k] < min[k]) min[k] = v[k];
        if (v[k] > max[k]) max[k] = v[k];
      }
    }
    const idx = index ?? Uint32Array.from({ length: n }, (_, i) => i);
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const ux = w[b] - w[a], uy = w[b + 1] - w[a + 1], uz = w[b + 2] - w[a + 2];
      const vx = w[c] - w[a], vy = w[c + 1] - w[a + 1], vz = w[c + 2] - w[a + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      area += Math.hypot(cx, cy, cz) / 2;
      // signed volume of the tetrahedron (origin, a, b, c)
      volume += (w[a] * (w[b + 1] * w[c + 2] - w[b + 2] * w[c + 1])
        - w[a + 1] * (w[b] * w[c + 2] - w[b + 2] * w[c])
        + w[a + 2] * (w[b] * w[c + 1] - w[b + 1] * w[c])) / 6;
    }
  }
  return { min, max, area, volume: Math.abs(volume) };
}

// every part (leaf) of a tree as { key, node }: key = label path, '#n' for repeats
export function partKeys(roots) {
  const out = [];
  const walk = (nodes, prefix) => {
    const seen = new Map();
    for (const n of nodes) {
      const c = (seen.get(n.label) ?? 0) + 1;
      seen.set(n.label, c);
      const key = (prefix ? prefix + '/' : '') + n.label + (c > 1 ? '#' + c : '');
      if (n.children && n.children.length) walk(n.children, key);
      else out.push({ key, node: n });
    }
  };
  walk(roots, '');
  return out;
}

const close = (a, b, rel, abs) => Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)));

function sameShape(a, b) {
  const da = a.max.map((v, i) => v - a.min[i]), db = b.max.map((v, i) => v - b.min[i]);
  return close(a.area, b.area, 0.01, 1e-3) && close(a.volume, b.volume, 0.01, 1e-3) && da.every((v, i) => close(v, db[i], 0.002, 0.02));
}

function samePlace(a, b) {
  return a.min.every((v, i) => close(v, b.min[i], 0, 0.02)) && a.max.every((v, i) => close(v, b.max[i], 0, 0.02));
}

// a, b: Map key -> signature.  Returns Map key -> same|moved|changed|added|removed
export function diffParts(a, b) {
  const out = new Map();
  for (const [k, sa] of a) {
    const sb = b.get(k);
    if (!sb) out.set(k, 'removed');
    else if (!sameShape(sa, sb)) out.set(k, 'changed');
    else out.set(k, samePlace(sa, sb) ? 'same' : 'moved');
  }
  for (const k of b.keys()) if (!a.has(k)) out.set(k, 'added');
  return out;
}

// How a status looks. Its mark carries the meaning; the colours alone are too close for many
// colour-blind people, and they are fixed: no theme changes them. style.css has the same ones.
export const STATUS_ORDER = ['changed', 'moved', 'added', 'removed', 'same'];
export const STATUS_MARKS = { changed: '~', moved: '→', added: '+', removed: '−', same: '=' };
export const STATUS_COLORS = { same: 0xb9b4a8, moved: 0x8a5cd1, changed: 0xe5531a, added: 0x2e9e5b, removed: 0xc2304a };
const OLDER = 0x8f8a7d;

// { color, ghost } of a part in the 3D view. older: it is in revision A; focus: the status picked in the legend
export function statusStyle(status, { overlay = false, older = false, onlyChanges = false, focus = null } = {}) {
  const twin = overlay && older && status !== 'removed'; // the overlay draws the newer one solid
  return {
    color: twin ? OLDER : STATUS_COLORS[status],
    ghost: twin || (focus ? status !== focus : status === 'same' && onlyChanges),
  };
}
