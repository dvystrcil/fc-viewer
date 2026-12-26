// Turn a revision file (.FCStd / .step / .iges / .brep / .stl) into one uniform model:
//   { roots: [Node], parts: [Node] }
//   Node = { id, label, kind: 'group'|'part', matrix (column-major or null), color,
//            ownVisible, savedVisible, children, explode ([x,y,z] or null), bom (parts-list entry or null),
//            license ({text, url} or null; the model's own is { roots, parts, license, comment, missing }), meshes: [{positions, normals, index, faces, color}],
//            (faces: occt's brep_faces as flat [first, last, ...] triangle ranges, or null for meshes)
//            source: how to re-tessellate this part finer for export }
import { unzipSync } from '/vendor/fflate/browser.js';
import { buildFcstdTree, parseBms, placementMatrix } from './fcstd.js';
import { bundleAssembly, bundleEntries, fcstdOpener } from './bundle.js';
import { decodeStepName } from './names.js';

// --- occt worker pool ---------------------------------------------------------
const POOL_SIZE = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));
let pool = null, nextId = 1;
const pending = new Map();

function workers() {
  if (!pool) {
    pool = Array.from({ length: POOL_SIZE }, () => {
      const w = new Worker('/occt-worker.js');
      w.busy = 0;
      w.onmessage = (ev) => {
        const p = pending.get(ev.data.id);
        pending.delete(ev.data.id);
        w.busy--;
        if (ev.data.error) p.reject(new Error(ev.data.error)); else p.resolve(ev.data.result);
      };
      return w;
    });
  }
  return pool;
}

export function occtRead(format, bytes, params = null) {
  const w = workers().reduce((a, b) => (b.busy < a.busy ? b : a));
  const id = nextId++;
  w.busy++;
  // copy: the same zip entry may be tessellated again later for export
  const buffer = bytes.slice().buffer;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, format, buffer, params }, [buffer]);
  });
}

const DISPLAY = { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 };

let uid = 1;
function node(label, extra = {}) {
  return { id: uid++, label, kind: 'group', matrix: null, color: null, ownVisible: true, savedVisible: true,
    children: [], meshes: [], source: null, ...extra };
}

function occtMeshes(result, defaultColor = null) {
  return (result.meshes || []).map((m) => ({
    name: decodeStepName(m.name || ''), positions: m.positions, normals: m.normals, index: m.index, faces: m.faces || null,
    color: m.color ? m.color.map((c) => Math.round(c * 255)) : defaultColor,
  }));
}

// --- FCStd ---------------------------------------------------------------------
// files: the FreeCAD files of the revision by path (one, or a linked assembly's); path: the one to draw
async function loadFcstd(files, path, onProgress) {
  const open = fcstdOpener(files, unzipSync);
  const main = open(path);
  if (!main) throw new Error('no Document.xml in this .FCStd');
  const tree = buildFcstdTree(main.doc, main.gui, main.read, { path, open });
  const parts = [];
  const jobs = [];
  // App::Link copies point at the same .brp: tessellate each file once and share the result (the meshes' arrays
  // are only read; each copy gets its own mesh objects and colour). The printer has ~1,000 such copies.
  const tess = new Map();
  let done = 0, total = 0;
  const convert = (n) => {
    const out = node(n.label, { matrix: n.matrix, color: n.color, ownVisible: n.ownVisible, savedVisible: n.savedVisible, type: n.type,
      explode: n.explode ?? null, bom: n.bom ?? null, license: n.license ?? null });
    if (n.kind === 'group') {
      out.children = n.children.map(convert);
      return out;
    }
    out.kind = 'part';
    parts.push(out);
    const data = open(n.path).read(n.file), key = `${n.path}\n${n.file}`;
    if (!data) { out.missing = true; return out; }
    total++;
    if (n.kind === 'mesh') {
      const { positions, indices } = parseBms(data);
      out.meshes = [{ positions, normals: null, index: indices, color: n.color, flat: true }];
      out.partFrame = null; // mesh points are already in the part's own frame
      out.source = { kind: 'mesh' };
      done++;
    } else {
      out.source = { kind: 'brep', bytes: data };
      // a .brp carries the object's own placement: undo it to export in the part's frame
      out.partFrame = n.ownPlacement ?? null;
      if (!tess.has(key)) tess.set(key, occtRead('brep', data, DISPLAY));
      jobs.push(tess.get(key).then((r) => {
        out.meshes = occtMeshes(r, n.color);
        onProgress?.(++done, total);
      }).catch((e) => { out.error = String(e); onProgress?.(++done, total); }));
    }
    return out;
  };
  const roots = tree.roots.map(convert);
  onProgress?.(done, total);
  await Promise.all(jobs);
  return { roots, parts, license: tree.license ?? null, comment: tree.comment ?? null, missing: tree.missing };
}

// --- STEP / IGES / BREP --------------------------------------------------------
async function loadOcct(format, bytes, onProgress) {
  onProgress?.(0, 1);
  const r = await occtRead(format, bytes, DISPLAY);
  if (!r.success) throw new Error(`could not read this ${format.toUpperCase()} file`);
  const meshes = occtMeshes(r);
  const parts = [];
  const source = { kind: 'occt', format, bytes };
  const convert = (on, isRoot) => {
    const n = node(decodeStepName(on.name) || (isRoot ? '' : 'unnamed'));
    for (const c of on.children || []) n.children.push(convert(c, false));
    // occt-import-js puts the leaf solids of an assembly node in its meshes list
    const own = (on.meshes || []).map((i) => ({ i, m: meshes[i] }));
    if (own.length === 1 && n.children.length === 0) {
      Object.assign(n, { kind: 'part', meshes: [own[0].m], meshIndices: [own[0].i], source, color: own[0].m.color });
      if (!n.label) n.label = own[0].m.name || 'part';
      parts.push(n);
    } else {
      for (const { i, m } of own) {
        const p = node(m.name || 'solid', { kind: 'part', meshes: [m], meshIndices: [i], source, color: m.color });
        n.children.push(p);
        parts.push(p);
      }
    }
    return n;
  };
  let root = convert(r.root, true);
  // drop an unnamed single root wrapper
  let roots = root.label ? [root] : root.children;
  onProgress?.(1, 1);
  return { roots, parts };
}

async function loadStl(bytes) {
  const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
  const g = new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const p = node('mesh', { kind: 'part', source: { kind: 'mesh' } });
  p.meshes = [{ positions: g.attributes.position.array, normals: g.attributes.normal?.array ?? null, index: null, flat: true }];
  return { roots: [p], parts: [p] };
}

// --- bundle (.zip of model files, web/lib/bundle.js) -------------------------------
// The files load one after another (a whole printer is several big files), and their trees
// go into one: a file with a label in bundle.json is wrapped in a group of that name.
async function loadBundle(bytes, onProgress) {
  const files = unzipSync(bytes);
  const assembly = bundleAssembly(files);
  if (assembly) return { ...await loadFcstd(files, assembly, onProgress), assembly };
  const entries = bundleEntries(files);
  const roots = [], parts = [], missing = [];
  let before = 0;
  for (const e of entries) {
    let last = [0, 0];
    const m = await loadModel(files[e.file], e.ext, (d, t) => { last = [d, t]; onProgress?.(before + d, before + t); });
    before += last[1];
    delete files[e.file];   // let the zip member go once it's read
    // a bundle has no licence of its own: each file's goes on its top nodes (shown as those parts' licence)
    const own = m.license ?? null;
    if (e.label) {
      const g = node(e.label, { license: own });
      g.children = m.roots;
      roots.push(g);
    } else {
      for (const r of m.roots) if (!r.license) r.license = own;
      roots.push(...m.roots);
    }
    parts.push(...m.parts);
    missing.push(...(m.missing || []));
  }
  return { roots, parts, license: null, missing };
}

export async function loadModel(bytes, ext, onProgress) {
  ext = ext.toLowerCase();
  if (ext === 'zip') return loadBundle(bytes, onProgress);
  if (ext === 'fcstd') return loadFcstd({ 'model.FCStd': bytes }, 'model.FCStd', onProgress);
  if (ext === 'step' || ext === 'stp') return loadOcct('step', bytes, onProgress);
  if (ext === 'iges' || ext === 'igs') return loadOcct('iges', bytes, onProgress);
  if (ext === 'brep' || ext === 'brp') return loadOcct('brep', bytes, onProgress);
  if (ext === 'stl') return loadStl(bytes);
  throw new Error(`unsupported file type .${ext}`);
}

// Finer tessellation of one part for printing. Returns meshes in the part's frame
// where that is known (FCStd shapes and meshes), else as displayed.
const stepCache = new WeakMap();
export async function exportMeshes(part, params) {
  const s = part.source;
  if (!s || s.kind === 'mesh') return part.meshes;
  if (s.kind === 'brep') {
    const r = await occtRead('brep', s.bytes, params);
    return occtMeshes(r);
  }
  // STEP/IGES: re-read the whole file once at export quality; mesh order is stable
  let p = stepCache.get(s);
  if (!p) { p = occtRead(s.format, s.bytes, params).then(occtMeshes); stepCache.set(s, p); }
  const fine = await p;
  return part.meshIndices.map((i) => fine[i]).filter(Boolean);
}

export { placementMatrix };
