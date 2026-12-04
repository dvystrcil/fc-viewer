// Bundles: one revision made of several model files in a .zip. Without a bundle.json, every
// model file in it, sorted by name, each drawn with its own top-level groups as they are (so a
// bundle's part paths are the same as its files' own, and a revision compares with the next
// part by part). A bundle.json {"files": [{"file", "label"?}]} sets the order, and a label
// wraps that file's tree in one group. The server checks the same rules (server.py check_bundle).
export const BUNDLE_MANIFEST = 'bundle.json';
const MODEL = new Set(['step', 'stp', 'fcstd', 'brep', 'brp', 'iges', 'igs', 'stl']);
const extOf = (n) => (n.includes('.') ? n.split('.').pop().toLowerCase() : '');

// files: { memberName: Uint8Array } (from fflate's unzipSync) -> [{ file, ext, label }]
export function bundleEntries(files) {
  const names = Object.keys(files).filter((n) => !n.endsWith('/'));
  if (names.some((n) => extOf(n) === 'zip')) throw new Error('bundle: no zip inside a bundle');
  const isModel = (n) => MODEL.has(extOf(n));
  if (names.includes(BUNDLE_MANIFEST)) {
    let man;
    try { man = JSON.parse(new TextDecoder().decode(files[BUNDLE_MANIFEST])); } catch { man = null; }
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
