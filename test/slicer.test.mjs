import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slicerUrl, exportFilename, toBinaryStl } from '../web/lib/slicer.js';

test('slicerUrl wraps the download URL the way OrcaSlicer expects', () => {
  const u = 'http://fc.lan:8642/export/abc123/demo-assembly-r2-Pin.stl';
  const s = slicerUrl(u);
  assert.equal(s, 'orcaslicer://open?file=' + encodeURIComponent(u));
  // OrcaSlicer's Downloader matches ^(orcaslicer|prusaslicer|bambustudio|cura)://open/?\?file=
  assert.match(s, /^(orcaslicer|prusaslicer|bambustudio|cura):\/\/open\/?\?file=/);
  assert.equal(decodeURIComponent(s.split('file=')[1]), u);
});

test('exportFilename is meaningful and URL-safe (Orca names the download from it)', () => {
  assert.equal(exportFilename('demo-assembly', 2, 'Pin'), 'demo-assembly-r2-Pin.stl');
  assert.equal(exportFilename('demo-assembly', 1, 'Arm bracket slot 1 (L) (plate to bar)'), 'demo-assembly-r1-Arm_bracket_slot_1_L_plate_to_bar.stl');
  assert.equal(exportFilename('x', 3, 'Пример PTC'), 'x-r3-PTC.stl'); // ASCII only, like the server
  assert.equal(exportFilename('x', 3, '***'), 'x-r3-part.stl');
});

test('toBinaryStl writes header, count, normals and vertices (transformed)', () => {
  const mesh = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), index: new Uint32Array([0, 1, 2]) };
  const shift = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,5,1];
  const buf = toBinaryStl([mesh], shift);
  const dv = new DataView(buf);
  assert.equal(buf.byteLength, 84 + 50);
  assert.equal(dv.getUint32(80, true), 1);
  assert.deepEqual([dv.getFloat32(84, true), dv.getFloat32(88, true), dv.getFloat32(92, true)], [0, 0, 1]);
  assert.deepEqual([dv.getFloat32(96 + 12, true), dv.getFloat32(100 + 12, true), dv.getFloat32(104 + 12, true)], [1, 0, 5]);
});
