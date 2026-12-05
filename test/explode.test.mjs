import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explodeOffset, RADIAL } from '../web/lib/explode.js';
import { partsList } from '../web/lib/explode.js';

const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-9);

test('without a direction a node moves away from its parent centre, as before', () => {
  const o = explodeOffset({ center: [10, 0, 5], parentCenter: [0, 0, 5], dir: null, rootQ: [0, 0, 0, 1] }, 0.5);
  assert.ok(near(o, [10 * RADIAL * 0.5, 0, 0]));
  assert.equal(RADIAL, 1.6);
});

test('a node with an ExplodeDirection moves along it, the vector being the move in mm at the full slider', () => {
  const o = explodeOffset({ center: [10, 0, 5], parentCenter: [0, 0, 5], dir: [0, 0, -20], rootQ: [0, 0, 0, 1] }, 0.5);
  assert.ok(near(o, [0, 0, -10]));
});

test('the direction is in the document frame: the model orientation turns it', () => {
  const s = Math.SQRT1_2; // 90 deg about X: doc +Z -> world -Y
  const o = explodeOffset({ center: [0, 0, 0], parentCenter: [0, 0, 0], dir: [0, 0, 8], rootQ: [s, 0, 0, s] }, 1);
  assert.ok(near(o, [0, -8, 0]), JSON.stringify(o));
});

test('at slider 0 nothing moves, with or without a direction', () => {
  assert.ok(near(explodeOffset({ center: [3, 4, 5], parentCenter: [0, 0, 0], dir: [1, 2, 3], rootQ: [0, 0, 0, 1] }, 0), [0, 0, 0]));
  assert.ok(near(explodeOffset({ center: [3, 4, 5], parentCenter: [0, 0, 0], dir: null, rootQ: [0, 0, 0, 1] }, 0), [0, 0, 0]));
});

test('the parts list counts parts by their BOM entry, in name order, and leaves out parts with none', () => {
  const p = (bom, children = []) => ({ kind: children.length ? 'group' : 'part', bom, children });
  const roots = [p(null, [p('M3x12 BHCS'), p('M3 nut'), p(null, [p('M3x12 BHCS'), p('M3 nut'), p('Leg, printed')])]),
    p(null, [p(null) /* a stand-in */])];
  assert.deepEqual(partsList(roots), [{ name: 'Leg, printed', count: 1 }, { name: 'M3 nut', count: 2 }, { name: 'M3x12 BHCS', count: 2 }]);
});

test('a group with a BOM entry counts once, as a bought assembly, and its insides are not listed', () => {
  const roots = [{ kind: 'group', bom: 'CYD board', children: [{ kind: 'part', bom: 'chip', children: [] }] }];
  assert.deepEqual(partsList(roots), [{ name: 'CYD board', count: 1 }]);
});
