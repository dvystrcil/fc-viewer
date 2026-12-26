// Bundles: one revision made of several model files in a .zip. Without a bundle.json, every
// model file in it, sorted by name, each drawn with its own top-level groups as they are (so a
// bundle's part paths are the same as its files' own, and a revision compares with the next
// part by part). A bundle.json {"files": [{"file", "label"?}]} sets the order, and a label
// wraps that file's tree in one group. The server checks the same rules (server.py check_bundle).
//
// A linked assembly is a bundle too: bundle.json {"assembly": "stand/stand.FCStd"} names the file to draw, and the others
// are the FreeCAD files it links to, in the folders they have to each other, so their links work here and in FreeCAD.
export const BUNDLE_MANIFEST = 'bundle.json';
const MODEL = new Set(['step', 'stp', 'fcstd', 'brep', 'brp', 'iges', 'igs', 'stl']);
const extOf = (n) => (n.includes('.') ? n.split('.').pop().toLowerCase() : '');

function manifest(files) {
  try { return JSON.parse(new TextDecoder().decode(files[BUNDLE_MANIFEST])); } catch { return null; }
}

// the path of a linked assembly's own file in the zip, or null for any other bundle
export function bundleAssembly(files) {
  const a = files[BUNDLE_MANIFEST] && manifest(files)?.assembly;
  if (a === undefined || a === null) return null;
  if (typeof a !== 'string' || !files[a] || extOf(a) !== 'fcstd') throw new Error(`bundle: bundle.json names the assembly ${JSON.stringify(a)}, not a FreeCAD file in the zip`);
  return a;
}

// where a link's file is in the zip: `file` is a path from the file that links it. null when that is outside the zip
export function linkedPath(from, file) {
  if (/^([A-Za-z]:|[\\/])/.test(file)) return null;
  const at = from.split('/').slice(0, -1);
  for (const s of file.split('/')) {
    if (s === '..') { if (!at.length) return null; at.pop(); } else if (s && s !== '.') at.push(s);
  }
  return at.join('/');
}

// opens the FreeCAD files of a linked assembly, each once: path -> { doc, gui, read } or null (fcstd.js buildFcstdTree)
export function fcstdOpener(files, unzip) {
  const opened = new Map();
  return (path) => {
    if (!opened.has(path)) {
      const inside = files[path] && extOf(path) === 'fcstd' ? unzip(files[path]) : null;
      const text = (n) => (inside[n] ? new TextDecoder().decode(inside[n]) : null);
      opened.set(path, inside?.['Document.xml'] ? { doc: text('Document.xml'), gui: text('GuiDocument.xml'), read: (n) => inside[n] || null } : null);
    }
    return opened.get(path);
  };
}

// files: { memberName: Uint8Array } (from fflate's unzipSync) -> [{ file, ext, label }]
export function bundleEntries(files) {
  const names = Object.keys(files).filter((n) => !n.endsWith('/'));
  if (names.some((n) => extOf(n) === 'zip')) throw new Error('bundle: no zip inside a bundle');
  const isModel = (n) => MODEL.has(extOf(n));
  if (names.includes(BUNDLE_MANIFEST)) {
    const man = manifest(files);
    if (!man || !Array.isArray(man.files) || !man.files.length) throw new Error('bundle: bundle.json must be {"files": [...]}');
    return man.files.map((e) => {
      if (!e || typeof e.file !== 'string' || !names.includes(e.file) || !isModel(e.file)) {
        throw new Error(`bundle: bundle.json names ${JSON.stringify(e?.file)}, not a model file in the zip`);
      }
      return { file: e.file, ext: extOf(e.file), label: typeof e.label === 'string' && e.label ? e.label : null };
    });
  }
  const models = names.filter(isModel).sort();
  if (!models.length) throw new Error('bundle: no model file in the zip');
  return models.map((file) => ({ file, ext: extOf(file), label: null }));
}
