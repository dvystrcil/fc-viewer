import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleEntries } from '../web/lib/bundle.js';

const te = (s) => new TextEncoder().encode(s);
const files = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? te(v) : v]));

test('without a manifest: every model file, sorted by name, no labels', () => {
  const e = bundleEntries(files({ 'b.step': 'y', 'a.FCStd': 'x', 'notes.txt': 'n' }));
  assert.deepEqual(e, [{ file: 'a.FCStd', ext: 'fcstd', label: null }, { file: 'b.step', ext: 'step', label: null }]);
});

test('a manifest sets the order and the labels', () => {
  const man = JSON.stringify({ files: [{ file: 'b.step', label: 'B' }, { file: 'a.FCStd' }] });
  const e = bundleEntries(files({ 'bundle.json': man, 'a.FCStd': 'x', 'b.step': 'y' }));
  assert.deepEqual(e, [{ file: 'b.step', ext: 'step', label: 'B' }, { file: 'a.FCStd', ext: 'fcstd', label: null }]);
});

test('bad bundles are refused', () => {
  for (const f of [{}, { 'readme.txt': 'x' }, { 'a.FCStd': 'x', 'in.zip': 'y' }, { 'bundle.json': '{', 'a.FCStd': 'x' },
    { 'bundle.json': JSON.stringify({ files: [{ file: 'z.step' }] }), 'a.FCStd': 'x' }]) {
    assert.throws(() => bundleEntries(files(f)), /bundle/, JSON.stringify(Object.keys(f)));
  }
});
