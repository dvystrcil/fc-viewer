// One occt-import-js instance per worker, initialised once and reused
// (the stock O3DV worker re-initialises the wasm for every file).
importScripts('/vendor/occt/occt-import-js.js');
const ready = occtimportjs({ locateFile: (p) => '/vendor/occt/' + p });

function pack(result) {
  // plain arrays -> typed arrays, so they can be transferred instead of copied
  const transfer = [];
  for (const m of result.meshes || []) {
    const pos = new Float32Array(m.attributes.position.array);
    const nrm = m.attributes.normal ? new Float32Array(m.attributes.normal.array) : null;
    const idx = new Uint32Array(m.index.array);
    transfer.push(pos.buffer, idx.buffer);
    if (nrm) transfer.push(nrm.buffer);
    // B-rep faces as flat [first, last, ...] triangle ranges: measurement groups triangles by them
    const faces = new Int32Array((m.brep_faces || []).flatMap((f) => [f.first, f.last]));
    transfer.push(faces.buffer);
    m.positions = pos; m.normals = nrm; m.index = idx; m.faces = faces.length ? faces : null;
    delete m.attributes; delete m.brep_faces;
  }
  return transfer;
}

onmessage = async (ev) => {
  const { id, format, buffer, params } = ev.data;
  try {
    const occt = await ready;
    const result = occt.ReadFile(format, new Uint8Array(buffer), params || null);
    const transfer = pack(result);
    postMessage({ id, result }, transfer);
  } catch (e) {
    postMessage({ id, error: String(e && e.message || e) });
  }
};
