// Per-document orientation: one rotation (a unit quaternion [x, y, z, w]) applied to
// the whole model before anything else (section, explode, measure, fit, export).
// Turns are about the WORLD axes and are applied after the current orientation.

export const IDENTITY = [0, 0, 0, 1];
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

export function qMul(a, b) { // a * b: apply b first, then a
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function qNormalize(q) {
  const l = Math.hypot(...q) || 1;
  return q.map((x) => x / l);
}

export function qFromAxisAngle(axis, rad) {
  const l = Math.hypot(...axis) || 1, s = Math.sin(rad / 2);
  return [(axis[0] / l) * s, (axis[1] / l) * s, (axis[2] / l) * s, Math.cos(rad / 2)];
}

export function qRotateVec(q, v) {
  const [x, y, z, w] = q;
  // t = 2 * cross(q.xyz, v); v' = v + w t + cross(q.xyz, t)
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

// column-major 4x4 (three.js Matrix4.fromArray order)
export function qToMatrix(q) {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
    0, 0, 0, 1,
  ];
}

// right-angle turns produce components in {0, ±1/2, ±1/√2, ±1}: snap to them so turns never drift,
// and keep w >= 0 so equal rotations compare equal
const CLEAN = [0, 0.5, Math.SQRT1_2, 1];
export function snapQuat(q) {
  let r = q.map((c) => {
    for (const v of CLEAN) if (Math.abs(Math.abs(c) - v) < 1e-9) return Math.sign(c) * v;
    return c;
  });
  r = qNormalize(r);
  if (r[3] < 0 || (r[3] === 0 && (r[0] < 0 || (r[0] === 0 && (r[1] < 0 || (r[1] === 0 && r[2] < 0)))))) r = r.map((c) => -c || 0);
  return r.map((c) => c || 0);
}

export function rotate90(q, axis, sign = 1) {
  return snapQuat(qMul(qFromAxisAngle(AXES[axis], (sign * Math.PI) / 2), q));
}

// rotate so that `normal` (a unit vector in the DISPLAYED frame) points down (-Z)
export function layFaceDown(q, normal) {
  const l = Math.hypot(...normal) || 1;
  const n = normal.map((x) => x / l), down = [0, 0, -1];
  const dot = -n[2];
  let r;
  if (dot > 1 - 1e-12) return snapQuat(q);
  if (dot < -1 + 1e-12) r = qFromAxisAngle([1, 0, 0], Math.PI); // facing straight up: flip over X
  else {
    const axis = [n[1] * down[2] - n[2] * down[1], n[2] * down[0] - n[0] * down[2], n[0] * down[1] - n[1] * down[0]];
    r = qFromAxisAngle(axis, Math.acos(Math.max(-1, Math.min(1, dot))));
  }
  return snapQuat(qMul(r, q));
}

export function isIdentity(q) {
  return Math.abs(Math.abs(q[3]) - 1) < 1e-9;
}

export function validOrientation(q) {
  return Array.isArray(q) && q.length === 4 && q.every((c) => typeof c === 'number' && Number.isFinite(c))
    && Math.abs(Math.hypot(...q) - 1) < 1e-6;
}
