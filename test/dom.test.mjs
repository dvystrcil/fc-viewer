import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The DOM's own replaceChildren() / append() write a null child as the text "null": a file with no parts list
// showed "null" above the parts tree, and a compare page or a file with no License showed it in the bar
// (fc-viewer#31). app.js puts optional children through fill(), which drops null / undefined / false, as h() does.
const src = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');

test('app.js calls replaceChildren() only inside fill()', () => {
  const calls = src.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /\.replaceChildren\(/.test(l));
  assert.deepEqual(calls.map(([, l]) => l.trim()).filter((l) => !l.startsWith('const fill =')), [],
    'use fill(el, ...kids) so a null child is dropped, not written as "null"');
  assert.equal(calls.length, 1, 'fill() is defined once');
});
