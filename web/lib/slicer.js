// "Send to slicer": build the export file name, the binary STL, and the
// orcaslicer:// link. OrcaSlicer (upstream v2.5.3, src/slic3r/GUI/Downloader.cpp)
// accepts ^(orcaslicer|prusaslicer|bambustudio|cura)://open/?\?file=<url-encoded URL>,
// downloads that URL and loads it; the file name comes from the URL path.

export const EXPORT_TESSELLATION = { linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.1 };

export function slicerUrl(downloadUrl, scheme = 'orcaslicer') {
  return `${scheme}://open?file=${encodeURIComponent(downloadUrl)}`;
}

// same rule as server.safe_filename: ASCII letters, digits and ._- only
function slug(s, fallback) {
  const r = String(s ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '');
  return r || fallback;
}

export function exportFilename(model, rev, part, ext = 'stl') {
  return `${slug(model, 'model')}-r${rev}-${slug(part, 'part').slice(0, 60)}.${ext}`;
}

// meshes: [{ positions, index }], matrix: column-major 4x4 applied to every vertex (or null)
export function toBinaryStl(meshes, matrix = null) {
  let tris = 0;
  for (const m of meshes) tris += (m.index ? m.index.length : m.positions.length / 3) / 3;
  const buf = new ArrayBuffer(84 + tris * 50);
  const dv = new DataView(buf);
  const header = 'binary STL from fc-viewer';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, tris, true);
  const m = matrix;
  const tx = (p, i) => {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    return m ? [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]] : [x, y, z];
  };
  let o = 84;
  for (const { positions: p, index } of meshes) {
    const count = index ? index.length : p.length / 3;
    for (let t = 0; t < count; t += 3) {
      const a = tx(p, (index ? index[t] : t) * 3), b = tx(p, (index ? index[t + 1] : t + 1) * 3), c = tx(p, (index ? index[t + 2] : t + 2) * 3);
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      for (const v of [nx, ny, nz, ...a, ...b, ...c]) { dv.setFloat32(o, v, true); o += 4; }
      dv.setUint16(o, 0, true); o += 2;
    }
  }
  return buf;
}
