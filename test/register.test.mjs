import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filterModels, paginate, homeHash, keptFor, parseHome, revisionUrl } from '../web/lib/register.js';

const M = (name, message = '', filename = 'x.step') => ({ name, latest: { message, filename } });
const names = (l) => l.map((m) => m.name);

test('filterModels: every word must match the name, message or file name, in any order and case', () => {
  const all = [M('loop-arm-r7', 'thicker legs'), M('cyd-stand', 'new foot', 'Stand.FCStd'), M('loop-chain')];
  assert.deepEqual(names(filterModels(all, '')), names(all));
  assert.deepEqual(names(filterModels(all, '  ')), names(all));
  assert.deepEqual(names(filterModels(all, 'LOOP')), ['loop-arm-r7', 'loop-chain']);
  assert.deepEqual(names(filterModels(all, 'legs loop')), ['loop-arm-r7']);
  assert.deepEqual(names(filterModels(all, 'fcstd')), ['cyd-stand']);
  assert.deepEqual(filterModels(all, 'nothing'), []);
  assert.deepEqual(names(filterModels(all, '.*')), []);  // text, not a pattern
});

test('paginate: slices, and a page out of range becomes the nearest real one', () => {
  const l = Array.from({ length: 65 }, (_, i) => i);
  assert.deepEqual(paginate(l, 1, 15), { items: l.slice(0, 15), page: 1, pages: 5, from: 1, to: 15, total: 65 });
  assert.deepEqual(paginate(l, 5, 15), { items: l.slice(60), page: 5, pages: 5, from: 61, to: 65, total: 65 });
  assert.equal(paginate(l, 9, 15).page, 5);
  for (const bad of [0, -3, NaN, undefined]) assert.equal(paginate(l, bad, 15).page, 1);
  assert.deepEqual(paginate([], 1, 15), { items: [], page: 1, pages: 1, from: 0, to: 0, total: 0 });
});

test('the search and page live in the address, so Back from a model returns to them', () => {
  assert.equal(homeHash({ q: '', n: 1 }), '#/');
  assert.equal(homeHash({ q: ' ', n: 1 }), '#/');
  for (const s of [{ q: 'a&b=c #?', n: 3 }, { q: '', n: 2 }, { q: 'loop arm', n: 1 }]) {
    assert.deepEqual(parseHome(homeHash(s).replace(/^#\/\??/, '')), s);
  }
  assert.deepEqual(parseHome(undefined), { q: '', n: 1 });
  assert.deepEqual(parseHome('p=x'), { q: '', n: 1 });
});

test('a revision is fetched by its content too: a deleted name pushed again must not show the cached old file', () => {
  const a = revisionUrl('my part', { rev: 1, sha256: 'a'.repeat(64) }), b = revisionUrl('my part', { rev: 1, sha256: 'b'.repeat(64) });
  assert.match(a, /^\/api\/models\/my%20part\/1\?v=a+$/);
  assert.notEqual(a, b);
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(app, /fetch\(revisionUrl\(name, rec\)\)/);
});

test('keptFor: the days a deleted model has left, never "0 days" and nothing when the trash is kept', () => {
  const day = 86400, now = 1e9;
  assert.equal(keptFor(now, 90, now), 'removed in 90 days');
  assert.equal(keptFor(now - 88.5 * day, 90, now), 'removed in 2 days');
  assert.equal(keptFor(now - 89.5 * day, 90, now), 'removed within a day');
  assert.equal(keptFor(now - 95 * day, 90, now), 'removed within a day');
  assert.equal(keptFor(now, 0, now), '');
});
