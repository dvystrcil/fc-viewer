// Read the assembly structure of an .FCStd (the zip's Document.xml and
// GuiDocument.xml) into a nested tree the viewer can render.
//
// What stock O3DV / Lens got wrong and this fixes:
//   - App::Part containers nest, and their Placement applies to everything inside
//     (a .brp shape file already carries the object's OWN placement, but not its
//     containers'). Lens and O3DV ignored the containers: parts stacked at the origin.
//   - Mesh::Feature objects (a .bms mesh kernel) are drawn, with their placement
//     (mesh points are stored unplaced).
//   - Part::FeaturePython objects (Fasteners screws) are ordinary shapes.
//   - Labels are STEP-unescaped ("\X2\041a...\X0\" -> "К...").
//   - Features inside a PartDesign Body, sketches, datums and objects consumed by
//     a boolean are not parts.
//   - An App::Link draws its target, also one in another file (a linked assembly), with the link's
//     placement, Link Transform, scale and elements.
import { parseXml, child, children, find, findAll } from './xml.js';
import { decodeStepName } from './names.js';
import { linkedPath } from './bundle.js';

// An Assembly::AssemblyLink holds links to the parts of the assembly it links, so it is a container too.
const CONTAINERS = new Set(['App::Part', 'App::DocumentObjectGroup', 'App::LinkGroup', 'Assembly::AssemblyObject', 'Assembly::AssemblyLink']);
const LINKS = new Set(['App::Link', 'App::LinkElement']);
const IDENTITY = placementMatrix({});
const NOT_PARTS = /^(App::(Origin|Line|Plane|Point|VarSet|TextDocument|FeatureTest)|Sketcher::|Spreadsheet::|TechDraw::|Measure::|Part::Part2D|PartDesign::(Plane|Line|Point|CoordinateSystem|ShapeBinder|SubShapeBinder)|Part::Datum)/;
// link properties through which a shape object consumes another (booleans, compounds, extrusions...)
const CONSUMES = new Set(['Base', 'Tool', 'Shapes', 'Links', 'Source', 'Objects', 'Sections', 'Spine', 'Profile']);

export function placementMatrix(p) {
  if (!p) return null;
  const x = +p.Q0 || 0, y = +p.Q1 || 0, z = +p.Q2 || 0, w = p.Q3 === undefined ? 1 : +p.Q3;
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  // column-major (three.js Matrix4.fromArray order)
  return [
    1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
    2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
    2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
    +p.Px || 0, +p.Py || 0, +p.Pz || 0, 1,
  ];
}

function multiply(a, b) { // column-major a*b
  const r = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + rr] * b[c * 4 + k];
    r[c * 4 + rr] = s;
  }
  return r;
}

function invertRigid(m) { // rotation + translation only
  const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
  const t = [m[12], m[13], m[14]];
  r[12] = -(r[0] * t[0] + r[4] * t[1] + r[8] * t[2]);
  r[13] = -(r[1] * t[0] + r[5] * t[1] + r[9] * t[2]);
  r[14] = -(r[2] * t[0] + r[6] * t[1] + r[10] * t[2]);
  return r;
}

// first material's diffuse colour of an App::PropertyMaterialList file (ShapeAppearanceN)
export function parseShapeAppearance(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) < 1) return null;
  return packedColor(dv.getUint32(8, true));
}

function packedColor(v) { // FreeCAD packs r<<24 | g<<16 | b<<8 | a
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff];
}

// Mesh::MeshKernel binary: magic, version, 256-byte info, nPoints, nFacets,
// points (3 x float32), facets (3 point + 3 neighbour uint32), bbox.
export function parseBms(buffer) {
  const dv = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer, buffer.byteOffset || 0, buffer.byteLength);
  if (dv.byteLength < 272 || dv.getUint32(0, true) !== 0xa0b0c0d0) throw new Error('not a mesh kernel (.bms)');
  const np = dv.getUint32(264, true), nf = dv.getUint32(268, true);
  if (272 + np * 12 + nf * 24 > dv.byteLength) throw new Error('truncated mesh kernel');
  const positions = new Float32Array(np * 3);
  let o = 272;
  for (let i = 0; i < np * 3; i++, o += 4) positions[i] = dv.getFloat32(o, true);
  const indices = new Uint32Array(nf * 3);
  for (let f = 0; f < nf; f++, o += 24) {
    indices[f * 3] = dv.getUint32(o, true);
    indices[f * 3 + 1] = dv.getUint32(o + 4, true);
    indices[f * 3 + 2] = dv.getUint32(o + 8, true);
  }
  return { positions, indices };
}

function props(objEl) {
  const out = {};
  for (const p of children(child(objEl, 'Properties'), 'Property')) out[p.attrs.name] = p;
  return out;
}

// An App::PropertyVector's value, or null.
function vector(prop) {
  const v = find(prop, 'PropertyVector');
  return v ? [+v.attrs.valueX || 0, +v.attrs.valueY || 0, +v.attrs.valueZ || 0] : null;
}

// An App::PropertyEnumeration's current value, when the list is saved with it (CustomEnumList), or null.
function enumValue(prop) {
  const i = find(prop, 'Integer')?.attrs.value;
  const list = find(prop, 'CustomEnumList');
  return list && i !== undefined ? children(list, 'Enum')[+i]?.attrs.value ?? null : null;
}

// A License / LicenseURL pair (the document's own, or an object's own strings), or null.
function licence(p) {
  const text = find(p.License, 'String')?.attrs.value;
  return text ? { text: decodeStepName(text), url: find(p.LicenseURL, 'String')?.attrs.value || '' } : null;
}

// The document's Comment, or null: a remix's credit to its parents (3d-models writes it), shown beside the licence.
function comment(p) {
  const text = find(p.Comment, 'String')?.attrs.value?.trim();
  return text ? decodeStepName(text) : null;
}

// The parts-list entry: the object's BOM string; for a Fasteners-workbench part without one, its own label (FreeCAD's
// "007" uniqueness suffix dropped) and its standard, e.g. "M3x12-Screw ISO7380-1".
function bomEntry(o) {
  const own = find(o.props.BOM, 'String')?.attrs.value;
  if (own) return decodeStepName(own);
  const std = o.type === 'Part::FeaturePython' ? enumValue(o.props.Type) : null;
  return std ? `${o.label.replace(/\d{3}$/, '')} ${std}` : null;
}

function links(prop) {
  return prop ? findAll(prop, 'Link').map((l) => l.attrs.value).filter(Boolean) : [];
}

// An App::Link's target, { file, name }: <Link value>/<LinkSub value> (older files), or <XLink file name>/<XLinkSub file name>
// (FreeCAD 1.x). file is null for an object in the same file, else the other file's path from this one.
function linkTarget(prop) {
  const l = find(prop, 'Link') || find(prop, 'LinkSub');
  if (l) return l.attrs.value ? { file: null, name: l.attrs.value } : null;
  const x = find(prop, 'XLink') || find(prop, 'XLinkSub');
  return x?.attrs.name ? { file: x.attrs.file || null, name: x.attrs.name } : null;
}

// A list FreeCAD keeps in a file of its own: a count, then `width` numbers for each entry (doubles, or floats when the
// document is saved in single precision).
function numberList(bytes, width) {
  if (!bytes || bytes.length < 4) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), n = dv.getUint32(0, true);
  const size = n ? (bytes.length - 4) / (n * width) : 0;
  if (size !== 8 && size !== 4) return [];
  const at = (i) => (size === 8 ? dv.getFloat64(4 + i * 8, true) : dv.getFloat32(4 + i * 4, true));
  return Array.from({ length: n }, (_, i) => Array.from({ length: width }, (_, k) => at(i * width + k)));
}

const scaled = (m, [x, y, z]) => (x === 1 && y === 1 && z === 1 ? m : multiply(m, [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]));

// One document's objects, by name, and which of them are parts.
function readDocument(docXml, guiXml, readFile, path) {
  const doc = parseXml(docXml);
  const types = new Map();
  for (const o of children(child(doc, 'Objects'), 'Object')) types.set(o.attrs.name, o.attrs.type);
  const order = [...types.keys()];

  const info = new Map();
  for (const o of children(child(doc, 'ObjectData'), 'Object')) {
    const name = o.attrs.name, type = types.get(name) || '', p = props(o);
    const vis = find(p.Visibility, 'Bool');
    info.set(name, {
      name, type,
      label: decodeStepName(find(p.Label, 'String')?.attrs.value ?? name),
      placement: find(p.Placement, 'PropertyPlacement')?.attrs ?? null,
      group: links(type === 'App::LinkGroup' && !p.Group ? p.ElementList : p.Group),
      shapeFile: find(p.Shape, 'Part')?.attrs.file || null,
      meshFile: find(p.Mesh, 'Mesh')?.attrs.file || null,
      linked: linkTarget(p.LinkedObject),
      visible: vis ? vis.attrs.value === 'true' : null,
      props: p,
    });
  }

  if (guiXml) {
    const gui = parseXml(guiXml);
    for (const vp of findAll(gui, 'ViewProvider')) {
      const o = info.get(vp.attrs.name);
      if (!o) continue;
      const p = props(vp);
      if (o.visible === null && p.Visibility) o.visible = find(p.Visibility, 'Bool')?.attrs.value === 'true';
      const ml = find(p.ShapeAppearance, 'MaterialList')?.attrs.file;
      const sc = find(p.ShapeColor, 'PropertyColor')?.attrs.value;
      o.color = (ml && parseShapeAppearance(readFile(ml))) || (sc ? packedColor(Number(sc)) : null);
    }
  }

  // objects that are not parts of their own
  const consumed = new Set();
  for (const o of info.values()) {
    if (o.type === 'PartDesign::Body') {
      o.group.forEach((n) => consumed.add(n));
      links(o.props.BaseFeature).forEach((n) => consumed.add(n));
    } else if (o.shapeFile && !CONTAINERS.has(o.type)) {
      for (const [k, p] of Object.entries(o.props)) if (CONSUMES.has(k)) links(p).forEach((n) => consumed.add(n));
    }
  }

  const parentOf = new Map();
  for (const o of info.values()) {
    if (CONTAINERS.has(o.type)) for (const c of o.group) if (!parentOf.has(c)) parentOf.set(c, o.name);
  }

  const dp = props(doc);
  return { path, info, order, consumed, parentOf, readFile, license: licence(dp), comment: comment(dp) };
}

// { roots, license, comment, missing }. For links into other files, `open(path)` gives another file of the revision as
// { doc, gui, read } (its Document.xml, its GuiDocument.xml or null, and a reader of its members), or null; `path` is this
// file's own path among them. A drawn node's `path` says which file its shape is in. missing: [{ label, file }], the links
// that aren't drawn because their target isn't in the revision.
export function buildFcstdTree(docXml, guiXml, readFile = () => null, { path = '', open = () => null } = {}) {
  const main = readDocument(docXml, guiXml, readFile, path);
  const documents = new Map([[path, main]]);
  const missing = [];

  function documentAt(p) {
    if (!documents.has(p)) {
      const f = open(p);
      documents.set(p, f ? readDocument(f.doc, f.gui, f.read, p) : null);
    }
    return documents.get(p);
  }

  // the document and the object a link points at, or null
  function follow(d, o) {
    if (!o.linked) return null;
    const { file, name } = o.linked;
    const p = file ? linkedPath(d.path, file) : d.path;
    const td = p === null ? null : documentAt(p), t = td?.info.get(name);
    if (!t && file) missing.push({ label: o.label, file });
    return t ? { d: td, o: t } : null;
  }

  // linked: this object is drawn because a link points at it. Then its own visibility doesn't count (the link's does), and
  // a feature inside a body is drawn too.
  function build(d, name, parentVisible, seen, linked = false) {
    const o = d.info.get(name), key = `${d.path}\n${name}`;
    if (!o || NOT_PARTS.test(o.type) || (d.consumed.has(name) && !linked) || seen.has(key)) return null;
    const own = linked || o.visible !== false;
    const node = { name, label: o.label, type: o.type, kind: 'group', file: null, path: d.path, matrix: null,
      ownVisible: own, savedVisible: own && parentVisible, color: o.color ?? null, children: [],
      explode: vector(o.props.ExplodeDirection), bom: bomEntry(o), license: licence(o.props) };
    const next = new Set(seen).add(key);
    if (CONTAINERS.has(o.type)) {
      if (o.type !== 'App::DocumentObjectGroup') node.matrix = placementMatrix(o.placement);
      for (const c of o.group) {
        const n = build(d, c, node.savedVisible, next);
        if (n) node.children.push(n);
      }
      return node.children.length ? node : null;
    }
    if (LINKS.has(o.type)) {
      const t = follow(d, o);
      // built once for each copy: every node has its own place in the tree
      const target = () => {
        const n = t && build(t.d, t.o.name, node.savedVisible, next, true);
        if (n && !n.license && t.d !== d && t.d.license && t.d.license.text !== d.license?.text) n.license = t.d.license;
        return n;
      };
      // without Link Transform the link's placement takes the place of the target's own
      const undo = t && find(o.props.LinkTransform, 'Bool')?.attrs.value !== 'true' && t.o.placement ? invertRigid(placementMatrix(t.o.placement)) : IDENTITY;
      const size = (ob) => { const v = find(ob.props.ScaleVector, 'PropertyVector')?.attrs; return v ? [+v.valueX, +v.valueY, +v.valueZ] : [1, 1, 1]; };
      const place = scaled(placementMatrix(o.placement) ?? IDENTITY, size(o));
      const count = +(find(o.props.ElementCount, 'Integer')?.attrs.value ?? 0);
      if (!count) {
        const n = target();
        if (!n) return null;
        node.matrix = multiply(place, undo);
        node.children.push(n);
        return node;
      }
      // a link array: its elements are objects of their own, or (Show Element off) two lists
      const elements = links(o.props.ElementList).map((n) => d.info.get(n)).filter(Boolean);
      const at = numberList(d.readFile(find(o.props.PlacementList, 'PlacementList')?.attrs.file), 7);
      const sizes = numberList(d.readFile(find(o.props.ScaleList, 'VectorList')?.attrs.file), 3);
      node.matrix = place;
      for (let i = 0; i < count; i++) {
        const e = elements[i], n = target();
        if (!n) return null;
        const [Px, Py, Pz, Q0, Q1, Q2, Q3] = at[i] ?? [];
        const m = e ? scaled(placementMatrix(e.placement) ?? IDENTITY, size(e)) : scaled(placementMatrix({ Px, Py, Pz, Q0, Q1, Q2, Q3 }), sizes[i] ?? [1, 1, 1]);
        const shown = !e || e.visible !== false;
        node.children.push({ ...node, name: e?.name ?? `${name}_i${i}`, label: e?.label ?? `${o.label} ${i + 1}`, matrix: multiply(m, undo),
          ownVisible: shown, savedVisible: shown && node.savedVisible, children: [n], explode: null, bom: null, license: null });
      }
      return node;
    }
    if (o.meshFile) {
      return Object.assign(node, { kind: 'mesh', file: o.meshFile, matrix: placementMatrix(o.placement) });
    }
    if (o.shapeFile && /\.(brp|brep)$/i.test(o.shapeFile)) return Object.assign(node, { kind: 'shape', file: o.shapeFile, ownPlacement: placementMatrix(o.placement) });
    return null;
  }

  const roots = [];
  for (const name of main.order) {
    if (main.parentOf.has(name) || main.info.get(name)?.type === 'App::LinkElement') continue;
    const n = build(main, name, true, new Set());
    if (n) roots.push(n);
  }
  return { roots, license: main.license, comment: main.comment, missing };
}
