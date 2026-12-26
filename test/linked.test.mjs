// Linked assemblies: an App::Link to an object in another FreeCAD file. The files in fixtures/linked are FreeCAD's own
// (tools/make-linked-fixture.py), and truth.json is where FreeCAD puts each link: the tree has to draw it in the same place.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { unzipSync } from 'fflate';
import { buildFcstdTree } from '../web/lib/fcstd.js';
import { bundleAssembly, linkedPath, fcstdOpener } from '../web/lib/bundle.js';

const DIR = path.join(import.meta.dirname, 'fixtures', 'linked');
const truth = JSON.parse(fs.readFileSync(path.join(DIR, 'truth.json')));
const PARTS = ['parts/leg.FCStd', 'parts/bracket.FCStd', 'sub/pair.FCStd', 'sub/inner.FCStd', 'stand/stand.FCStd', 'stand/asm.FCStd'];
const bundle = (names = PARTS) => Object.fromEntries(names.map((n) => [n, new Uint8Array(fs.readFileSync(path.join(DIR, n)))]));
function tree(main, files = bundle()) {
  const open = fcstdOpener(files, unzipSync), d = open(main);
  return { ...buildFcstdTree(d.doc, d.gui, d.read, { path: main, open }), open };
}

let occt;
before(async () => { occt = await createRequire(import.meta.url)('occt-import-js')(); });

const mul = (a, b) => { const r = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) r[c * 4 + i] += a[k * 4 + i] * b[c * 4 + k]; return r; };
function measure(node, open, m) {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let volume = 0;
  const walk = (n, at) => {
    const w = n.matrix ? mul(at, n.matrix) : at;
    if (n.kind === 'shape') {
      for (const mesh of occt.ReadBrepFile(open(n.path).read(n.file), null).meshes) {
        const p = mesh.attributes.position.array, q = [];
        for (let i = 0; i < p.length; i += 3) {
          const v = [0, 1, 2].map((r) => w[r] * p[i] + w[4 + r] * p[i + 1] + w[8 + r] * p[i + 2] + w[12 + r]);
          q.push(v);
          for (let r = 0; r < 3; r++) { box[r] = Math.min(box[r], v[r]); box[3 + r] = Math.max(box[3 + r], v[r]); }
        }
        const t = mesh.index.array;
        for (let i = 0; i < t.length; i += 3) {
          const [a, b, c] = [q[t[i]], q[t[i + 1]], q[t[i + 2]]];
          volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
        }
      }
    }
    n.children.forEach((c) => walk(c, w));
  };
  walk(node, m);
  return { box, volume };
}

for (const [main, want] of Object.entries(truth)) {
  test(`${main}: every link is drawn where FreeCAD puts it`, () => {
    const t = tree(main);
    assert.equal(t.roots.length, 1);
    const top = t.roots[0];
    assert.deepEqual(top.children.map((n) => n.label), Object.keys(want));
    for (const n of top.children) {
      const got = measure(n, t.open, top.matrix);
      got.box.forEach((v, i) => assert.ok(Math.abs(v - want[n.label].box[i]) < 1e-3, `${n.label}: ${got.box} is not ${want[n.label].box}`));
      assert.ok(Math.abs(got.volume - want[n.label].volume) < 0.1, `${n.label}: volume ${got.volume}`);
    }
    assert.deepEqual(t.missing, []);
  });
}

test('a link whose file is not in the revision is named, and the rest is drawn', () => {
  const t = tree('stand/stand.FCStd', bundle(['stand/stand.FCStd', 'parts/bracket.FCStd']));
  assert.deepEqual(t.roots[0].children.map((n) => n.label), ['Own body', 'Bracket', 'Bracket, Link Transform']);
  assert.deepEqual([...new Set(t.missing.map((m) => m.file))].sort(), ['../parts/leg.FCStd', '../sub/pair.FCStd']);
  assert.ok(t.missing.some((m) => m.label === 'Leg'));
});

test('a file on its own names its missing links too', () => {
  const f = unzipSync(bundle()['stand/asm.FCStd']), text = (n) => (f[n] ? new TextDecoder().decode(f[n]) : null);
  const t = buildFcstdTree(text('Document.xml'), text('GuiDocument.xml'), (n) => f[n] || null);
  assert.deepEqual(t.roots, []);
  assert.deepEqual([...new Set(t.missing.map((m) => m.file))], ['../parts/leg.FCStd', '../sub/inner.FCStd']);
});

test('files that link each other in a circle end', () => {
  const obj = (file, label) => `<?xml version='1.0'?><Document><Objects Count="1"><Object type="App::Link" name="L"/></Objects><ObjectData Count="1"><Object name="L"><Properties Count="2">
<Property name="Label"><String value="${label}"/></Property><Property name="LinkedObject"><XLink file="${file}" name="L"/></Property></Properties></Object></ObjectData></Document>`;
  const docs = { 'a.FCStd': obj('b.FCStd', 'A'), 'b.FCStd': obj('a.FCStd', 'B') };
  const open = (p) => (docs[p] ? { doc: docs[p], gui: null, read: () => null } : null);
  assert.deepEqual(buildFcstdTree(docs['a.FCStd'], null, () => null, { path: 'a.FCStd', open }).roots, []);
});

test("a linked file's licence goes on its parts, unless it is the assembly's own", () => {
  const doc = (licence, objs) => `<?xml version='1.0'?><Document><Properties Count="1"><Property name="License"><String value="${licence}"/></Property></Properties>${objs}</Document>`;
  const link = (file) => `<Objects Count="1"><Object type="App::Link" name="L"/></Objects><ObjectData Count="1"><Object name="L"><Properties Count="1"><Property name="LinkedObject"><XLink file="${file}" name="P"/></Property></Properties></Object></ObjectData>`;
  const part = '<Objects Count="1"><Object type="Part::Feature" name="P"/></Objects><ObjectData Count="1"><Object name="P"><Properties Count="1"><Property name="Shape"><Part file="P.brp"/></Property></Properties></Object></ObjectData>';
  const docs = { 'a.FCStd': doc('MIT', link('b.FCStd')), 'same.FCStd': doc('GPL-3.0-or-later', link('b.FCStd')), 'b.FCStd': doc('GPL-3.0-or-later', part) };
  const open = (p) => (docs[p] ? { doc: docs[p], gui: null, read: () => null } : null);
  const got = (p) => buildFcstdTree(docs[p], null, () => null, { path: p, open }).roots[0].children[0].license;
  assert.equal(got('a.FCStd').text, 'GPL-3.0-or-later');
  assert.equal(got('same.FCStd'), null);
});

test('the path of a linked file, from the file that links it', () => {
  assert.equal(linkedPath('stand/stand.FCStd', '../parts/leg.FCStd'), 'parts/leg.FCStd');
  assert.equal(linkedPath('stand.FCStd', 'leg.FCStd'), 'leg.FCStd');
  assert.equal(linkedPath('a/b.FCStd', './c/../leg.FCStd'), 'a/leg.FCStd');
  for (const bad of ['../../leg.FCStd', '/home/me/leg.FCStd', 'C:/leg.FCStd']) assert.equal(linkedPath('stand/stand.FCStd', bad), null, bad);
});

test('bundle.json names the assembly', () => {
  const man = (o) => ({ 'bundle.json': new TextEncoder().encode(JSON.stringify(o)), 'stand/stand.FCStd': new Uint8Array(1) });
  assert.equal(bundleAssembly(man({ assembly: 'stand/stand.FCStd' })), 'stand/stand.FCStd');
  assert.equal(bundleAssembly(man({ files: [{ file: 'stand/stand.FCStd' }] })), null);
  assert.equal(bundleAssembly({ 'a.FCStd': new Uint8Array(1) }), null);
  assert.throws(() => bundleAssembly(man({ assembly: 'other.FCStd' })), /bundle/);
});
