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

// App::Link copies (vt350: 981 in the printer, 4,154 in its filament unit). FreeCAD 1.x writes a link to an
// object in the same file as <XLink file="" name="..."/>; older files as <Link value="..."/>. A link to
// another file (file="other.FCStd") can't be drawn from this one, so it's left out.
test('App::Links draw their target where the link is, in every form FreeCAD writes', () => {
  const xlink = (n, file = '') => `<Property name="LinkedObject" type="App::PropertyXLink"><XLink file="${file}" stamp="" name="${n}"/></Property>`;
  const oldlink = (n) => `<Property name="LinkedObject" type="App::PropertyLink"><Link value="${n}"/></Property>`;
  const doc = `<?xml version='1.0' encoding='utf-8'?><Document SchemaVersion="4">
<Objects Count="6">${obj('App::Part', 'Stand')}${obj('Part::Feature', 'Foot1')}${obj('App::Link', 'Foot2')}
${obj('App::Link', 'Foot3')}${obj('App::Link', 'Elsewhere')}${obj('App::Link', 'Gone')}</Objects>
<ObjectData Count="6">
${data('Stand', label('Stand'), pl(0, 0, 0), vis('true'), group('Foot1', 'Foot2', 'Foot3', 'Elsewhere', 'Gone'))}
${data('Foot1', label('Foot 1'), pl(10, 0, 0), vis('true'), shape('Foot1.Shape.brp'))}
${data('Foot2', label('Foot 2'), pl(110, 0, 0), vis('true'), xlink('Foot1'))}
${data('Foot3', label('Foot 3'), pl(210, 0, 0), vis('true'), oldlink('Foot1'))}
${data('Elsewhere', label('From another file'), pl(0, 0, 0), vis('true'), xlink('Foot1', 'other.FCStd'))}
${data('Gone', label('Target missing'), pl(0, 0, 0), vis('true'), xlink('NoSuchObject'))}
</ObjectData></Document>`;
  const stand = buildFcstdTree(doc, null).roots[0];
  assert.deepEqual(stand.children.map((n) => n.label), ['Foot 1', 'Foot 2', 'Foot 3']);
  for (const [i, x] of [[1, 100], [2, 200]]) {
    const link = stand.children[i];
    assert.equal(link.children[0].kind, 'shape');
    assert.equal(link.children[0].file, 'Foot1.Shape.brp');   // the target's shape, drawn again
    assert.deepEqual(link.matrix.slice(12, 15), [x, 0, 0]);   // link placement after undoing the target's own
  }
});

// ExplodeDirection (App::PropertyVector) and BOM (App::PropertyString) as FreeCAD 26.3 writes them, and a Fasteners
// screw with no BOM: its parts-list entry comes from its own label (less FreeCAD's 001 suffix) and its Type enum.
test('a node carries its ExplodeDirection and its BOM entry; a Fasteners part gets one from its own properties', () => {
  const vec = (x, y, z) => `<Property name="ExplodeDirection" type="App::PropertyVector" group="Explode" status="2097153"><PropertyVector valueX="${x}" valueY="${y}" valueZ="${z}"/></Property>`;
  const bom = (s) => `<Property name="BOM" type="App::PropertyString" group="Parts list"><String value="${s}"/></Property>`;
  const fsType = `<Property name="Type" type="App::PropertyEnumeration"><Integer value="1" CustomEnum="true"/><CustomEnumList count="3"><Enum value="ISO4762"/><Enum value="ISO7380-1"/><Enum value="ISO4032"/></CustomEnumList></Property>`;
  const doc = `<?xml version='1.0' encoding='utf-8'?><Document SchemaVersion="4"><Objects Count="4">
${obj('App::DocumentObjectGroup', 'G')}${obj('Part::Feature', 'Leg')}${obj('Part::FeaturePython', 'Fastener')}${obj('Part::Feature', 'Desk')}
</Objects><ObjectData Count="4">
${data('G', label('Board fastening 1'), group('Fastener'), vec('0', '0', '-12.5'))}
${data('Leg', label('Leg (printed)'), pl(0, 0, 0), shape('Leg.brp'), bom('Leg, printed (kbmount-leg.stl) &amp; co'))}
${data('Fastener', label('M3x12-Screw007'), pl(0, 0, 0), shape('F.brp'), fsType)}
${data('Desk', label('Desk'), pl(0, 0, 0), shape('D.brp'))}
</ObjectData></Document>`;
  const { roots } = buildFcstdTree(doc, null);
  const by = Object.fromEntries(roots.map((r) => [r.label, r]));
  assert.deepEqual(by['Board fastening 1'].explode, [0, 0, -12.5]);
  assert.equal(by['Board fastening 1'].bom, null);
  assert.equal(by['Leg (printed)'].bom, 'Leg, printed (kbmount-leg.stl) & co');
  assert.equal(by['Leg (printed)'].explode, null);
  assert.equal(by['Board fastening 1'].children[0].bom, 'M3x12-Screw ISO7380-1');
  assert.equal(by['Desk'].bom, null);
});

// The licence: FreeCAD's own document properties License / LicenseURL (every file has them; "All rights reserved" is
// FreeCAD's default), and a License / LicenseURL string on an object whose licence differs (a vendor's model).
test('the document licence and a part licence come from FreeCAD\'s License / LicenseURL', () => {
  const str = (n, v) => `<Property name="${n}" type="App::PropertyString"><String value="${v}"/></Property>`;
  const doc = `<?xml version='1.0' encoding='utf-8'?><Document SchemaVersion="4">
<Properties Count="2">${str('License', 'CC-BY-NC-4.0')}${str('LicenseURL', 'https://creativecommons.org/licenses/by-nc/4.0/')}</Properties>
<Objects Count="2">${obj('Part::Feature', 'Leg')}${obj('Part::Feature', 'Board')}</Objects><ObjectData Count="2">
${data('Leg', label('Leg'), pl(0, 0, 0), shape('L.brp'))}
${data('Board', label('Board'), pl(0, 0, 0), shape('B.brp'), str('License', 'LCDwiki ES3C28P 3D model: terms not stated'), str('LicenseURL', 'https://www.lcdwiki.com/res/ES3C28P/ES3C28P_3D.zip'))}
</ObjectData></Document>`;
  const t = buildFcstdTree(doc, null);
  assert.deepEqual(t.license, { text: 'CC-BY-NC-4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/' });
  const by = Object.fromEntries(t.roots.map((r) => [r.label, r]));
  assert.equal(by.Leg.license, null);
  assert.deepEqual(by.Board.license, { text: 'LCDwiki ES3C28P 3D model: terms not stated', url: 'https://www.lcdwiki.com/res/ES3C28P/ES3C28P_3D.zip' });
});

test('a file with no document properties has no licence', () => {
  assert.equal(buildFcstdTree(DOC, null).license, null);
});

// A remix carries its credit in the document's Comment (3d-models tools/wrap_fcstd.py writes it), next to
// License; the wrapped file is ungrouped Mesh::Features, one per printed part (fc-viewer#31).
test('a remix\'s credit comes from the document Comment; ungrouped Mesh::Features are roots with their labels', () => {
  const str = (n, v) => `<Property name="${n}" type="App::PropertyString"><String value="${v}"/></Property>`;
  const mesh = (f) => `<Property name="Mesh" type="Mesh::PropertyMeshKernel"><Mesh file="${f}"/></Property>`;
  const credit = 'Printables: Magnetic Poster Hangers. Remix of: Jude Magnetic Poster Corner/Edge Holder/Hanger (BY-NC-SA).';
  const doc = `<?xml version='1.0' encoding='utf-8'?><Document SchemaVersion="4">
<Properties Count="4">${str('Comment', credit)}${str('Label', 'magnetic-poster-hangers-6x3')}${str('License', 'CC-BY-NC-SA-4.0')}${str('LicenseURL', '')}</Properties>
<Objects Count="2">${obj('Mesh::Feature', 'Mesh')}${obj('Mesh::Feature', 'Mesh001')}</Objects><ObjectData Count="2">
${data('Mesh', label('corner-base'), pl(0, 0, 0), vis('true'), mesh('MeshKernel.bms'))}
${data('Mesh001', label('corner-cap'), pl(0, 0, 0), vis('true'), mesh('MeshKernel1.bms'))}
</ObjectData></Document>`;
  const t = buildFcstdTree(doc, null);
  assert.equal(t.comment, credit);
  assert.deepEqual(t.roots.map((r) => [r.label, r.kind]), [['corner-base', 'mesh'], ['corner-cap', 'mesh']]);
  assert.ok(t.roots.every((r) => r.bom === null && r.license === null)); // no parts list, no part licences
});

test('an empty or missing Comment is no comment', () => {
  assert.equal(buildFcstdTree(DOC, null).comment, null);
  const doc = `<Document SchemaVersion="4"><Properties Count="1"><Property name="Comment" type="App::PropertyString"><String value="  "/></Property></Properties><Objects Count="0"></Objects><ObjectData Count="0"></ObjectData></Document>`;
  assert.equal(buildFcstdTree(doc, null).comment, null);
});
