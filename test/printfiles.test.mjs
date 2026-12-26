import test from 'node:test';
import assert from 'node:assert/strict';
import { pickPrintFiles, printSummary } from '../web/lib/printfiles.js';

test('the whole print folder can be chosen', () => {
  assert.deepEqual(pickPrintFiles(['a.stl', 'a.3mf', 'a.step', 'a.receipt.json', 'partchain.log']), { tmf: 'a.3mf', receipts: ['a.receipt.json'] });
  assert.deepEqual(pickPrintFiles(['a.3mf', 'a-X.receipt.json', 'a-Y.receipt.json']).receipts.length, 2);
});

test('a plate goes with the list of what is on it', () => {
  assert.deepEqual(pickPrintFiles(['s.3mf', 'leg.receipt.json', 'arm.receipt.json', 's.plate.json', 'x.txt']),
    { tmf: 's.3mf', receipts: ['leg.receipt.json', 'arm.receipt.json', 's.plate.json'] });
});

test('what is missing is said', () => {
  assert.match(pickPrintFiles(['a.receipt.json']).error, /3MF too/);
  assert.match(pickPrintFiles(['a.3mf']).error, /receipt too/);
  assert.match(pickPrintFiles(['a.3mf', 'b.3mf', 'a.receipt.json']).error, /one 3MF/);
});

test('the summary names only what the file sets', () => {
  assert.equal(printSummary({ parts: ['A'], layer_height: 0.2, supports: false }), '1 part · 0.2 mm layers');
  assert.equal(printSummary({ parts: ['A'], layer_height: 0.2, supports: false, made_from: ['a.FCStd', 'b.FCStd'] }), '1 part · 0.2 mm layers · from a.FCStd, b.FCStd');
  assert.equal(printSummary({ parts: ['A', 'B'], layer_height: null, supports: true }), '2 parts · supports on');
});
