import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signature, partKeys, diffParts } from '../web/lib/compare.js';

// unit cube as 12 triangles, outward facing
function cube(size = 1, [ox, oy, oz] = [0, 0, 0]) {
  const p = [];
  for (const [x, y, z] of [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]]) p.push(ox + x * size, oy + y * size, oz + z * size);
  const index = [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 1,2,6, 1,6,5, 2,3,7, 2,7,6, 3,0,4, 3,4,7];
  return { positions: new Float32Array(p), index: new Uint32Array(index) };
}

test('signature: world bbox, area and volume of a mesh', () => {
  const s = signature([cube(2)]);
  assert.deepEqual(s.min, [0, 0, 0]);
  assert.deepEqual(s.max, [2, 2, 2]);
  assert.ok(Math.abs(s.area - 24) < 1e-6);
  assert.ok(Math.abs(s.volume - 8) < 1e-6);
});

test('signature applies a column-major world matrix', () => {
  const m = [1,0,0,0, 0,1,0,0, 0,0,1,0, 10,0,0,1];
  const s = signature([cube(1)], m);
  assert.deepEqual(s.min, [10, 0, 0]);
});

test('partKeys: label paths, with duplicates numbered in order', () => {
  const tree = [{ label: 'Dock', children: [{ label: 'Magnet', children: [] }, { label: 'Magnet', children: [] }, { label: 'Plate', children: [] }] }];
  assert.deepEqual(partKeys(tree).map((k) => k.key), ['Dock/Magnet', 'Dock/Magnet#2', 'Dock/Plate']);
});

test('diffParts: same, moved, changed, added, removed', () => {
  const a = new Map([
    ['same', signature([cube(1)])],
    ['moved', signature([cube(1)])],
    ['changed', signature([cube(1)])],
    ['removed', signature([cube(1)])],
  ]);
  const b = new Map([
    ['same', signature([cube(1)])],
    ['moved', signature([cube(1, [5, 0, 0])])],
    ['changed', signature([cube(1.5)])],
    ['added', signature([cube(1)])],
  ]);
  const d = diffParts(a, b);
  assert.deepEqual(Object.fromEntries(d), { same: 'same', moved: 'moved', changed: 'changed', removed: 'removed', added: 'added' });
});

test('diffParts tolerates re-tessellation noise', () => {
  const s = signature([cube(10)]);
  const noisy = { min: s.min.map((v) => v + 0.004), max: s.max, area: s.area * 1.002, volume: s.volume * 0.998 };
  assert.equal(diffParts(new Map([['p', s]]), new Map([['p', noisy]])).get('p'), 'same');
});
