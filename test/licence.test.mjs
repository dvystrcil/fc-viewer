import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeLicence, partLicences } from '../web/lib/licence.js';

test('a known SPDX id gets its name and, when the file gives no URL, its deed', () => {
  assert.deepEqual(describeLicence({ text: 'CC-BY-NC-4.0', url: '' }),
    { name: 'CC BY-NC 4.0 (Attribution-NonCommercial)', url: 'https://creativecommons.org/licenses/by-nc/4.0/', open: false });
  assert.deepEqual(describeLicence({ text: 'GPL-3.0-or-later', url: '' }),
    { name: 'GPL-3.0-or-later', url: 'https://www.gnu.org/licenses/gpl-3.0.html', open: true });
});

test('the file\'s own URL wins, and other text is shown as it is', () => {
  assert.deepEqual(describeLicence({ text: 'My terms', url: 'https://x.example/t' }), { name: 'My terms', url: 'https://x.example/t', open: null });
});

test('FreeCAD\'s default "All rights reserved", and no licence, are said plainly', () => {
  assert.deepEqual(describeLicence({ text: 'All rights reserved', url: '' }), { name: 'All rights reserved', url: null, open: false });
  assert.equal(describeLicence(null), null);
});

test('parts whose licence differs from the model\'s are listed once each, with their labels', () => {
  const n = (label, license, children = []) => ({ label, license, children });
  const roots = [n('Mount', null, [n('Leg', null), n('Board', { text: 'LCDwiki: terms not stated', url: 'u' }),
    n('Same', { text: 'CC-BY-NC-4.0', url: '' })])];
  assert.deepEqual(partLicences(roots, { text: 'CC-BY-NC-4.0', url: '' }),
    [{ labels: ['Board'], licence: { text: 'LCDwiki: terms not stated', url: 'u' } }]);
});
