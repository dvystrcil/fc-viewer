import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml } from '../web/lib/xml.js';
import { buildFcstdTree, placementMatrix, parseBms, parseShapeAppearance } from '../web/lib/fcstd.js';

// A made-up, cut-down Document.xml: nested App::Parts
// with placements, a hidden group with a FeaturePython screw, a PartDesign Body whose
// features must not show up as parts, a Mesh::Feature and a STEP-escaped label.
const obj = (type, name) => `<Object type="${type}" name="${name}" id="1"/>`;
const pl = (x, y, z, q = [0, 0, 0, 1]) =>
  `<Property name="Placement" type="App::PropertyPlacement"><PropertyPlacement Px="${x}" Py="${y}" Pz="${z}" Q0="${q[0]}" Q1="${q[1]}" Q2="${q[2]}" Q3="${q[3]}" A="0" Ox="0" Oy="0" Oz="1"/></Property>`;
const label = (s) => `<Property name="Label" type="App::PropertyString"><String value="${s}"/></Property>`;
const vis = (b) => `<Property name="Visibility" type="App::PropertyBool" status="648"><Bool value="${b}"/></Property>`;
const group = (...names) => `<Property name="Group" type="App::PropertyLinkList"><LinkList count="${names.length}">${names.map((n) => `<Link value="${n}"/>`).join('')}</LinkList></Property>`;
const shape = (f) => `<Property name="Shape" type="Part::PropertyPartShape"><Part file="${f}"/></Property>`;
const data = (name, ...props) => `<Object name="${name}"><Properties Count="${props.length}">${props.join('')}</Properties></Object>`;

const DOC = `<?xml version='1.0' encoding='utf-8'?>
<!-- comment -->
<Document SchemaVersion="4">
<Objects Count="9">
${obj('App::Part', 'Asm')}${obj('App::Part', 'Sub')}${obj('Part::Feature', 'PF')}
${obj('PartDesign::Body', 'Body')}${obj('PartDesign::Pad', 'Pad')}${obj('Sketcher::SketchObject', 'Sketch')}
${obj('App::DocumentObjectGroup', 'Hw')}${obj('Part::FeaturePython', 'Screw')}${obj('Mesh::Feature', 'MeshPart')}
${obj('App::Origin', 'Origin')}
</Objects>
<ObjectData Count="9">
${data('Asm', label('Demo Assembly'), pl(10, 5, -16), vis('true'), group('Sub'))}
${data('Sub', label('Bracket &amp; co'), pl(40, 25, 36), vis('false'), group('PF'))}
${data('PF', label('\\X2\\041f04400438043c04350440\\X0\\ 01'), pl(1, 2, 3), vis('true'), shape('PF.Shape.brp'))}
${data('Body', label('Lid'), pl(0, 0, 23.5), vis('true'), group('Sketch', 'Pad'), shape('Body.Shape.brp'))}
${data('Pad', label('Pad'), pl(0, 0, 0), vis('true'), shape('Pad.Shape.brp'))}
${data('Sketch', label('Sketch'), pl(0, 0, 0))}
${data('Hw', label('Hardware'), vis('false'), group('Screw'))}
${data('Screw', label('Pin screw'), pl(20, 10, -2), vis('false'), shape('Screw.Shape.brp'))}
${data('MeshPart', label('Mesh part'), pl(-30, 0, -50, [0.5, 0.5, 0.5, 0.5]), vis('false'),
    '<Property name="Mesh" type="Mesh::PropertyMeshKernel"><Mesh file="MeshKernel.bms"/></Property>')}
${data('Origin', label('Origin'))}
</ObjectData>
</Document>`;

const GUI = `<?xml version='1.0' encoding='utf-8'?>
<Document SchemaVersion="1"><ViewProviderData Count="2">
<ViewProvider name="Screw"><Properties Count="1">
<Property name="ShapeAppearance" type="App::PropertyMaterialList"><MaterialList file="ShapeAppearance7" version="3"/></Property>
</Properties></ViewProvider>
<ViewProvider name="PF"><Properties Count="1">
<Property name="ShapeColor" type="App::PropertyColor"><PropertyColor value="4278190335"/></Property>
</Properties></ViewProvider>
</ViewProviderData></Document>`;

test('parseXml reads elements, attributes and entities', () => {
  const root = parseXml('<?xml version="1.0"?><!-- c --><a x="1 &amp; &lt;2&gt; &quot;q&quot; &#1082;"><b/><c y=\'z\'>t<![CDATA[<raw>]]></c></a>');
  assert.equal(root.tag, 'a');
  assert.equal(root.attrs.x, '1 & <2> "q" к');
  assert.deepEqual(root.children.map((c) => c.tag), ['b', 'c']);
  assert.equal(root.children[1].attrs.y, 'z');
});

test('the tree nests App::Parts and groups, with decoded labels', () => {
  const t = buildFcstdTree(DOC, GUI);
  const names = t.roots.map((n) => n.label);
  assert.deepEqual(names.sort(), ['Demo Assembly', 'Lid', 'Hardware', 'Mesh part'].sort());
  const asm = t.roots.find((n) => n.label === 'Demo Assembly');
  assert.equal(asm.children[0].label, 'Bracket & co');
  assert.equal(asm.children[0].children[0].label, 'Пример 01');
  assert.equal(asm.children[0].children[0].kind, 'shape');
  assert.equal(asm.children[0].children[0].file, 'PF.Shape.brp');
});

test('features inside a PartDesign Body and helper objects are not parts', () => {
  const t = buildFcstdTree(DOC, GUI);
  const all = [];
  const walk = (n) => { all.push(n.name); n.children.forEach(walk); };
  t.roots.forEach(walk);
  for (const hidden of ['Pad', 'Sketch', 'Origin']) assert.ok(!all.includes(hidden), hidden);
  const body = t.roots.find((n) => n.name === 'Body');
  assert.equal(body.kind, 'shape');
  assert.equal(body.children.length, 0);
});

test('container placements become node matrices; shape leaves keep identity (the .brp has its own)', () => {
  const t = buildFcstdTree(DOC, GUI);
  const asm = t.roots.find((n) => n.name === 'Asm');
  assert.deepEqual(asm.matrix.slice(12, 15), [10, 5, -16]);
  const inner = asm.children[0];
  assert.deepEqual(inner.matrix.slice(12, 15), [40, 25, 36]);
  assert.equal(inner.children[0].matrix, null);
  // ...but its own placement is kept, to export the part in its own frame
  assert.deepEqual(inner.children[0].ownPlacement.slice(12, 15), [1, 2, 3]);
});

test('mesh features carry their placement (mesh points are stored unplaced)', () => {
  const t = buildFcstdTree(DOC, GUI);
  const mp = t.roots.find((n) => n.name === 'MeshPart');
  assert.equal(mp.kind, 'mesh');
  assert.equal(mp.file, 'MeshKernel.bms');
  assert.deepEqual(mp.matrix.slice(12, 15), [-30, 0, -50]);
});

test('saved visibility is kept, and a hidden container hides its children', () => {
  const t = buildFcstdTree(DOC, GUI);
  const asm = t.roots.find((n) => n.name === 'Asm');
  assert.equal(asm.savedVisible, true);
  assert.equal(asm.children[0].savedVisible, false);
  assert.equal(asm.children[0].children[0].savedVisible, false); // its own flag is true
  assert.equal(t.roots.find((n) => n.name === 'Hw').children[0].savedVisible, false);
});

test('colours come from ShapeAppearance files or the older ShapeColor', () => {
  const sa = new Uint8Array([1, 0, 0, 0, 0xff, 0x31, 0x1f, 0x24, 0xff, 0x46, 0x38, 0x3d]);
  const t = buildFcstdTree(DOC, GUI, (f) => (f === 'ShapeAppearance7' ? sa : null));
  const screw = t.roots.find((n) => n.name === 'Hw').children[0];
  assert.deepEqual(screw.color, [0x3d, 0x38, 0x46]);
  const pf = t.roots[0].children?.[0]?.children?.[0] ?? t.roots.find((n) => n.name === 'Asm').children[0].children[0];
  assert.deepEqual(pf.color, [0xff, 0x00, 0x00]); // 0xFF0000FF = red
  assert.deepEqual(parseShapeAppearance(sa), [0x3d, 0x38, 0x46]);
});

test('placementMatrix is column-major and applies the quaternion (x,y,z,w)', () => {
  // 90 degrees about Z: x axis -> y axis
  const m = placementMatrix({ Px: '1', Py: '2', Pz: '3', Q0: '0', Q1: '0', Q2: String(Math.SQRT1_2), Q3: String(Math.SQRT1_2) });
  const r = m.map((v) => Math.round(v * 1e6) / 1e6 + 0);
  assert.deepEqual(r, [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]);
});

test('parseBms reads a mesh kernel: points and triangles', () => {
  const pts = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
  const buf = new ArrayBuffer(8 + 256 + 8 + pts.length * 12 + 24 + 24);
  const dv = new DataView(buf);
  dv.setUint32(0, 0xa0b0c0d0, true); dv.setUint32(4, 0x010000, true);
  dv.setUint32(264, 3, true); dv.setUint32(268, 1, true);
  let o = 272;
  for (const p of pts) for (const c of p) { dv.setFloat32(o, c, true); o += 4; }
  for (const i of [0, 1, 2, 0xffffffff, 0xffffffff, 0xffffffff]) { dv.setUint32(o, i, true); o += 4; }
  const m = parseBms(buf);
  assert.deepEqual(Array.from(m.positions), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(Array.from(m.indices), [0, 1, 2]);
  assert.throws(() => parseBms(new ArrayBuffer(16)));
});
