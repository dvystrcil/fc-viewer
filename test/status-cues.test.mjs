import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { diffParts, STATUS_ORDER, STATUS_MARKS, STATUS_COLORS, statusStyle } from '../web/lib/compare.js';
import { BUILTIN, contrast } from '../web/lib/theme.js';

// Colour is never the only signal (fc-viewer#74): added and removed are 6.6 apart for a deutan eye, and
// no theme can change them.
const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
const rule = (selector) => css.split('\n').find((l) => l.startsWith(selector + ' {')) ?? assert.fail(`no rule ${selector}`);

test('every status a comparison can give has its own mark', () => {
  const box = (x, size = 1) => ({ min: [x, 0, 0], max: [x + size, size, size], area: 6 * size ** 2, volume: size ** 3 });
  const found = new Set(diffParts(
    new Map([['same', box(0)], ['moved', box(0)], ['changed', box(0)], ['removed', box(0)]]),
    new Map([['same', box(0)], ['moved', box(5)], ['changed', box(0, 2)], ['added', box(0)]])).values());
  assert.deepEqual([...found].sort(), [...STATUS_ORDER].sort());
  const marks = STATUS_ORDER.map((s) => STATUS_MARKS[s]);
  assert.ok(marks.every(Boolean));
  assert.equal(new Set(marks).size, marks.length);
});

test('each mark is readable on its status colour, which is the colour of the parts in 3D', () => {
  for (const s of STATUS_ORDER) {
    const hex = '#' + STATUS_COLORS[s].toString(16).padStart(6, '0');
    assert.match(css, new RegExp(`--${s}: ${hex};`), `${s}: style.css and the 3D view use one colour`);
    const ink = /color: (#[0-9a-f]{6})/.exec(rule(`.st.${s}`))[1];
    assert.ok(contrast(ink, hex) >= 4.5, `${s}: ${contrast(ink, hex).toFixed(2)}`);
  }
});

test('the tree and the legend draw the mark, never a bare status dot', () => {
  assert.doesNotMatch(app, /class: 'dot'/);
  assert.equal(app.match(/\bstatusMark\(/g).length, 3, 'the tree, the removed list and the legend');
});

test('picking a status in the legend leaves only its parts solid, on both sides', () => {
  for (const focus of STATUS_ORDER) for (const s of STATUS_ORDER) for (const overlay of [false, true]) for (const older of [false, true]) {
    if ((older && s === 'added') || (!older && s === 'removed')) continue; // no such part
    const hiddenTwin = overlay && older && s !== 'removed'; // the overlay draws the newer one instead
    assert.equal(statusStyle(s, { overlay, older, focus }).ghost, s !== focus || hiddenTwin, JSON.stringify({ focus, s, overlay, older }));
  }
});

test('without a pick, only the overlay\'s older parts and "ghost unchanged" are faded', () => {
  assert.deepEqual(statusStyle('changed', {}), { color: STATUS_COLORS.changed, ghost: false });
  assert.equal(statusStyle('same', {}).ghost, false);
  assert.equal(statusStyle('same', { onlyChanges: true }).ghost, true);
  assert.equal(statusStyle('changed', { overlay: true, older: true }).ghost, true);
  assert.deepEqual(statusStyle('removed', { overlay: true, older: true }), { color: STATUS_COLORS.removed, ghost: false });
});

test('error text reaches 4.5:1 on the panels in both built-in themes', () => { // WCAG 2.2 SC 1.4.3
  for (const [type, vars] of Object.entries(BUILTIN)) for (const bg of ['--card', '--paper']) {
    // a rule that still uses --removed gets the 3D colour, which no theme changes
    for (const sel of ['.dlg .warn', '.dlg-status', '.missing', '.solid-ctl .pop .refused', '.err', '.tree .section-lbl']) {
      const name = /[ ;]color: var\((--[\w-]+)\)/.exec(rule(sel))[1];
      const color = vars[name] ?? new RegExp(`${name}: (#[0-9a-f]{6})`).exec(css)[1];
      assert.ok(contrast(color, vars[bg]) >= 4.5, `${type} ${sel} on ${bg}: ${contrast(color, vars[bg]).toFixed(2)}`);
    }
  }
});

test('a shared revision shows an icon, not only an underline', () => {
  assert.match(app, /x\.public \? h\('span', \{ class: 'globe'/);
});
