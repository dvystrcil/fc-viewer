import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripJsonc, parseThemeText, parseColor, lightness, BUILTIN, vscodeToTheme, viewportFor, THEME_VARS } from '../web/lib/theme.js';

test('stripJsonc drops comments and trailing commas but not // inside strings', () => {
  const src = `{
    // a line comment
    "name": "My // theme", /* block
    comment */ "url": "http://example.com/*x*/",
    "colors": { "editor.background": "#1e1e1e", },
    "tokenColors": [1, 2, ],
  }`;
  const o = JSON.parse(stripJsonc(src));
  assert.equal(o.name, 'My // theme');
  assert.equal(o.url, 'http://example.com/*x*/');
  assert.equal(o.colors['editor.background'], '#1e1e1e');
  assert.deepEqual(o.tokenColors, [1, 2]);
});

test('stripJsonc keeps escaped quotes inside strings', () => {
  assert.deepEqual(JSON.parse(stripJsonc('{"a": "x\\"// y", }')), { a: 'x"// y' });
});

test('parseThemeText rejects a file without a colors map', () => {
  assert.throws(() => parseThemeText('{"name": "x"}'), /colors/);
  assert.throws(() => parseThemeText('not json'), /JSON/);
});

test('parseColor reads #rgb, #rgba, #rrggbb and #rrggbbaa', () => {
  assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor('#1e1e1e'), { r: 30, g: 30, b: 30, a: 1 });
  assert.deepEqual(parseColor('#ff000080'), { r: 255, g: 0, b: 0, a: 128 / 255 });
  assert.equal(parseColor('#f008').a, 0x88 / 255);
  assert.equal(parseColor('red'), null);
  assert.equal(parseColor(undefined), null);
});

test('built-in themes define every variable', () => {
  for (const t of ['light', 'dark']) for (const v of THEME_VARS) assert.ok(BUILTIN[t][v], `${t} ${v}`);
});

test('dark built-in: the 3D work area is lighter than the panels', () => {
  const d = BUILTIN.dark;
  const panel = lightness(d['--paper']);
  assert.ok(lightness(d['--viewport-top']) > panel + 0.2);
  assert.ok(lightness(d['--viewport-bottom']) > panel + 0.15);
});

const DARK_THEME = `{
  // Dark Modern, trimmed
  "name": "Test Dark",
  "type": "dark",
  "colors": {
    "editor.background": "#1f1f1f",
    "editor.foreground": "#cccccc",
    "sideBar.background": "#181818",
    "sideBarSectionHeader.background": "#202020",
    "list.activeSelectionBackground": "#04395e",
    "list.hoverBackground": "#ffffff10",
    "focusBorder": "#0078d4",
    "button.background": "#0078d4",
    "button.foreground": "#ffffff",
    "input.background": "#313131",
    "panel.border": "#2b2b2b",
  },
}`;

test('vscodeToTheme maps the VS Code keys onto the CSS variables', () => {
  const t = vscodeToTheme(parseThemeText(DARK_THEME));
  assert.equal(t.name, 'Test Dark');
  assert.equal(t.type, 'dark');
  const v = t.vars;
  assert.equal(v['--paper'], '#181818');
  assert.equal(v['--ink'], '#cccccc');
  assert.equal(v['--card'], '#1f1f1f');
  assert.equal(v['--paper-2'], '#202020');
  assert.equal(v['--select-bg'], '#04395e');
  assert.equal(v['--focus'], '#0078d4');
  assert.equal(v['--accent'], '#0078d4');
  assert.equal(v['--accent-ink'], '#ffffff');
  assert.equal(v['--input'], '#313131');
  assert.equal(v['--rule'], '#2b2b2b');
  // a translucent hover colour is flattened over the side bar
  assert.equal(v['--hover'], '#262626');
  for (const k of THEME_VARS) assert.ok(v[k], k);
});

test('vscodeToTheme: the viewport is a lighter shade of editor.background in dark themes', () => {
  const v = vscodeToTheme(parseThemeText(DARK_THEME)).vars;
  assert.ok(lightness(v['--viewport-top']) > lightness('#1f1f1f') + 0.25);
  assert.ok(lightness(v['--viewport-bottom']) > lightness('#1f1f1f') + 0.15);
  assert.ok(lightness(v['--viewport-top']) > lightness(v['--viewport-bottom']));
});

test('missing keys fall back to the built-in theme of the same type', () => {
  const light = vscodeToTheme({ name: 'Bare light', type: 'light', colors: { 'editor.background': '#fdf6e3' } });
  assert.equal(light.type, 'light');
  assert.equal(light.vars['--accent'], BUILTIN.light['--accent']);
  assert.equal(light.vars['--card'], '#fdf6e3');
  const dark = vscodeToTheme({ type: 'dark', colors: {} });
  assert.equal(dark.vars['--paper'], BUILTIN.dark['--paper']);
  assert.equal(dark.vars['--viewport-top'], BUILTIN.dark['--viewport-top']);
});

test('theme type: hc-black is dark, hc-light is light, missing type is guessed from editor.background', () => {
  assert.equal(vscodeToTheme({ type: 'hc-black', colors: {} }).type, 'dark');
  assert.equal(vscodeToTheme({ type: 'hc-light', colors: {} }).type, 'light');
  assert.equal(vscodeToTheme({ colors: { 'editor.background': '#002b36' } }).type, 'dark');
  assert.equal(vscodeToTheme({ colors: { 'editor.background': '#fdf6e3' } }).type, 'light');
});

test('viewportFor keeps a light theme light and lifts a dark one into a mid grey range', () => {
  const l = viewportFor('#ffffff', 'light');
  assert.ok(lightness(l.top) > 0.85 && lightness(l.bottom) > 0.75);
  const d = viewportFor('#000000', 'dark');
  assert.ok(lightness(d.top) >= 0.5 && lightness(d.top) <= 0.65, d.top);
  assert.ok(lightness(d.bottom) >= 0.35 && lightness(d.bottom) < lightness(d.top));
});

test('a JSONC theme file from disk maps end to end', async () => {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(new URL('./fixtures/harbour-night.color-theme.jsonc', import.meta.url), 'utf8');
  const t = vscodeToTheme(parseThemeText(text));
  assert.equal(t.name, 'Harbour Night');
  assert.equal(t.type, 'dark');
  assert.equal(t.vars['--accent'], '#e0a43a');
  assert.equal(t.vars['--accent-ink'], '#14202e');
  assert.equal(t.vars['--accent-hover'], '#f0b44a');
  assert.equal(t.vars['--select-fg'], '#ffffff');
  assert.equal(t.vars['--ink-2'], '#93a4b5');
  assert.ok(lightness(t.vars['--viewport-top']) > lightness(t.vars['--paper']) + 0.3);
});
