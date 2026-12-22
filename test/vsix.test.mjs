import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRef, listThemes, loadTheme, preselect, importFromOpenVsx, MAX_MEMBER } from '../web/lib/vsix.js';
import { makeZip, pkg } from './zipfixture.mjs';

test('parseRef: every accepted form', () => {
  assert.deepEqual(parseRef('acme.ember-theme'), { pub: 'acme', ext: 'ember-theme', slug: null });
  assert.deepEqual(parseRef('https://open-vsx.org/extension/acme/ember-theme'), { pub: 'acme', ext: 'ember-theme', slug: null });
  assert.deepEqual(parseRef('https://vscodethemes.com/e/acme.ember-theme/ember-night'), { pub: 'acme', ext: 'ember-theme', slug: 'ember-night' });
  assert.deepEqual(parseRef('https://marketplace.visualstudio.com/items?itemName=acme.ember-theme'), { pub: 'acme', ext: 'ember-theme', slug: null });
});

test('parseRef: rejects http and other hosts', () => {
  assert.throws(() => parseRef('http://open-vsx.org/extension/acme/x'), /https/);
  assert.throws(() => parseRef('https://evil.example/extension/acme/x'), /not a/);
  assert.throws(() => parseRef(''), /https/);
});

const two = () => makeZip([
  ['extension/package.json', pkg([
    { label: 'Ember Night', uiTheme: 'vs-dark', path: './themes/night.json' },
    { label: 'Ember Day', uiTheme: 'vs', path: './themes/day.json' },
  ])],
  ['extension/themes/base.json', '{ "colors": { "editor.background": "#111111", "editor.foreground": "#eeeeee" } }', { store: true }],
  ['extension/themes/night.json', '// night\n{ "name": "Ember Night", "include": "./base.json", "colors": { "editor.background": "#222222", }, }'],
  ['extension/themes/day.json', '{ "name": "Ember Day", "colors": { "editor.background": "#fafafa" } }'],
]);

test('listThemes reads contributes.themes', async () => {
  const themes = await listThemes(two());
  assert.deepEqual(themes.map((t) => [t.index, t.label, t.uiTheme]), [[0, 'Ember Night', 'vs-dark'], [1, 'Ember Day', 'vs']]);
});

test('loadTheme merges the include chain; the including file wins; type from uiTheme', async () => {
  const t = await loadTheme(two(), 0);
  assert.equal(t.name, 'Ember Night');
  assert.equal(t.type, 'dark');
  assert.deepEqual(t.colors, { 'editor.background': '#222222', 'editor.foreground': '#eeeeee' });
  assert.equal((await loadTheme(two(), 1)).type, 'light');
});

test('loadTheme refuses a path outside extension/', async () => {
  const z = makeZip([['extension/package.json', pkg([{ label: 'x', path: '../../etc/passwd' }])]]);
  await assert.rejects(loadTheme(z, 0), /outside the extension/);
});

test('loadTheme refuses an include loop', async () => {
  const z = makeZip([
    ['extension/package.json', pkg([{ label: 'x', path: 'a.json' }])],
    ['extension/a.json', '{ "include": "b.json" }'],
    ['extension/b.json', '{ "include": "a.json" }'],
  ]);
  await assert.rejects(loadTheme(z, 0), /loops or is too long/);
});

test('a member that inflates past the cap is refused even when its header lies', async () => {
  const big = '{ "colors": { "x": "' + 'a'.repeat(MAX_MEMBER + 10) + '" } }';
  const z = makeZip([['extension/package.json', pkg([{ label: 'x', path: 'big.json' }])], ['extension/big.json', big, { lieSize: 100 }]]);
  await assert.rejects(loadTheme(z, 0), /too large/);
});

test('not a zip', async () => {
  await assert.rejects(listThemes(new Uint8Array([1, 2, 3])), /not a \.vsix/);
});

test('preselect: only theme, exact slug, unique prefix', () => {
  const themes = [{ index: 0, label: 'Ember Night' }, { index: 1, label: 'Ember Day' }];
  assert.equal(preselect([themes[0]], null), 0);
  assert.equal(preselect(themes, 'ember-day'), 1);
  assert.equal(preselect(themes, 'ember'), null);
  assert.equal(preselect(themes, null), null);
});

function fakeFetch(routes) {
  // The parts of a fetch Response that web/lib/vsix.js uses: ok, status, url (after redirects), body.
  return async (url) => {
    const r = routes[url];
    if (!r) throw new Error('unexpected fetch ' + url);
    const bytes = typeof r.body === 'string' ? new TextEncoder().encode(r.body) : r.body;
    const status = r.status ?? 200;
    return { ok: status < 400, status, url: r.finalUrl ?? url, body: new Response(bytes).body };
  };
}

test('importFromOpenVsx: API then download, returns themes and licence', async () => {
  const meta = 'https://open-vsx.org/api/acme/ember-theme/latest';
  const dl = 'https://open-vsx.org/api/acme/ember-theme/1.0.0/file/acme.ember-theme-1.0.0.vsix';
  const fetchFn = fakeFetch({
    [meta]: { body: JSON.stringify({ version: '1.0.0', license: 'MIT', files: { download: dl } }) },
    [dl]: { body: two(), finalUrl: 'https://openvsx.eclipsecontent.org/acme/ember-theme/1.0.0/x.vsix' },
  });
  const r = await importFromOpenVsx('acme', 'ember-theme', fetchFn);
  assert.equal(r.license, 'MIT');
  assert.equal(r.version, '1.0.0');
  assert.equal(r.themes.length, 2);
});

test('importFromOpenVsx: refuses a download that ends on another host', async () => {
  const meta = 'https://open-vsx.org/api/acme/ember-theme/latest';
  const dl = 'https://open-vsx.org/api/acme/ember-theme/1.0.0/file/x.vsix';
  const fetchFn = fakeFetch({
    [meta]: { body: JSON.stringify({ files: { download: dl } }) },
    [dl]: { body: two(), finalUrl: 'https://evil.example/x.vsix' },
  });
  await assert.rejects(importFromOpenVsx('acme', 'ember-theme', fetchFn), /not allowed/);
});

test('importFromOpenVsx: a download URL on another host is refused before fetching', async () => {
  const meta = 'https://open-vsx.org/api/acme/ember-theme/latest';
  const fetchFn = fakeFetch({ [meta]: { body: JSON.stringify({ files: { download: 'https://evil.example/x.vsix' } }) } });
  await assert.rejects(importFromOpenVsx('acme', 'ember-theme', fetchFn), /not allowed/);
});

test('importFromOpenVsx: not on Open VSX', async () => {
  const meta = 'https://open-vsx.org/api/acme/ember-theme/latest';
  await assert.rejects(importFromOpenVsx('acme', 'ember-theme', fakeFetch({ [meta]: { body: '{}', status: 404 } })), /not on Open VSX/);
});

test('loadTheme refuses an include chain longer than MAX_INCLUDES, even without a loop', async () => {
  const files = Array.from({ length: 9 }, (_, i) => [`extension/t${i}.json`, i < 8 ? `{ "include": "t${i + 1}.json" }` : '{}']);
  const z = makeZip([['extension/package.json', pkg([{ label: 'x', path: 't0.json' }])], ...files]);
  await assert.rejects(loadTheme(z, 0), /loops or is too long/);
  const ok = makeZip([['extension/package.json', pkg([{ label: 'x', path: 't1.json' }])], ...files]);
  assert.equal((await loadTheme(ok, 0)).name, 'x');  // 8 files is allowed
});

// ---- a stalled, cancelled or blocked download must end with a message, not hang ----------
const API = 'https://open-vsx.org/api/acme/ember-theme/latest';
// never answers; rejects only when its signal aborts, as fetch does
const stalled = (url, { signal }) => new Promise((_, reject) => {
  const stop = () => reject(signal.reason);
  if (signal.aborted) stop(); else signal.addEventListener('abort', stop);
});
const alive = async (fn) => { const t = setInterval(() => {}, 1000); try { return await fn(); } finally { clearInterval(t); } };

test('importFromOpenVsx: a request that never answers times out', () => alive(() =>
  assert.rejects(importFromOpenVsx('acme', 'ember-theme', stalled, { timeout: 20 }), { name: 'ThemeImportError', message: /open-vsx\.org did not answer/ })));

test('importFromOpenVsx: a download whose body stalls times out', () => alive(async () => {
  const dl = 'https://open-vsx.org/x.vsix';
  const fetchFn = async (url, { signal }) => (url === API
    ? { ok: true, status: 200, url, body: new Response(JSON.stringify({ files: { download: dl } })).body }
    : { ok: true, status: 200, url, body: new ReadableStream({ start: (c) => signal.addEventListener('abort', () => c.error(signal.reason)) }) });
  await assert.rejects(importFromOpenVsx('acme', 'ember-theme', fetchFn, { timeout: 20 }), { name: 'ThemeImportError', message: /did not answer/ });
}));

test('importFromOpenVsx: cancelling stops the request', () => alive(async () => {
  const ctl = new AbortController();
  const p = importFromOpenVsx('acme', 'ember-theme', stalled, { signal: ctl.signal });
  ctl.abort();
  await assert.rejects(p, { name: 'AbortError' });
}));

test('importFromOpenVsx: a blocked or failed connection names the host', async () => {
  const fetchFn = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(importFromOpenVsx('acme', 'ember-theme', fetchFn), { name: 'ThemeImportError', message: /could not reach open-vsx\.org/ });
});

test('importFromOpenVsx: sends no credentials or referrer', async () => {
  const seen = [];
  const fetchFn = async (url, opts) => { seen.push(opts); return { ok: false, status: 404, url, body: null }; };
  await assert.rejects(importFromOpenVsx('acme', 'ember-theme', fetchFn), /not on Open VSX.*Import VS Code theme file/);
  assert.equal(seen[0].credentials, 'omit');
  assert.equal(seen[0].referrerPolicy, 'no-referrer');
});

test('the import dialog accepts publisher.extension: its field is not type=url, which the browser would refuse', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  const field = src.split('\n').filter((l) => l.includes("class: 'theme-url',"));
  assert.equal(field.length, 1);
  assert.doesNotMatch(field[0], /type: 'url'/);
});
