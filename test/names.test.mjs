import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeStepName } from '../web/lib/names.js';

test('decodes \\X2\\ UCS-2 runs (Cyrillic labels, as FreeCAD keeps them from a STEP import)', () => {
  assert.equal(decodeStepName('\\X2\\041f04400438043c04350440\\X0\\ 01'), 'Пример 01');
  assert.equal(decodeStepName('Box \\X2\\0422043504410442043e04320430044f\\X0\\ \\X2\\0434043504420430043b044c\\X0\\'), 'Box Тестовая деталь');
});

test('leaves plain names alone', () => {
  assert.equal(decodeStepName('Bracket slot 2 (L)'), 'Bracket slot 2 (L)');
  assert.equal(decodeStepName(''), '');
  assert.equal(decodeStepName(null), '');
});

test('decodes \\X4\\ UCS-4, \\X\\ latin-1 and \\S\\ shifted chars', () => {
  assert.equal(decodeStepName('a\\X4\\0001f600\\X0\\b'), 'a😀b');
  assert.equal(decodeStepName('caf\\X\\E9'), 'café');
  assert.equal(decodeStepName('\\S\\i'), 'é');
});

test('collapses the STEP doubled backslash', () => {
  assert.equal(decodeStepName('C:\\\\dir'), 'C:\\dir');
});
