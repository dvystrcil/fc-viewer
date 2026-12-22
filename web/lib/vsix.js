// Import a VS Code colour theme from its extension (.vsix), in the browser, so the server needs
// no internet access. Ported from theme-guide's web/vsix.js (github.com/dvystrcil/theme-guide,
// MIT, same author). Open VSX answers with `access-control-allow-origin: *` for the API, its
// download redirect and the .vsix, so the page can fetch it directly:
//   - only https, only Open VSX hosts, checked before the request and again on the final URL;
//   - a time limit on every request, and a cap on every download, enforced while reading, and on
//     every member while inflating (the zip header's size is not trusted);
//   - the .vsix is read in memory: extension/package.json and the theme files it lists, plus
//     their "include" chain, nothing else; member paths must stay inside extension/;
//   - JSON(C) is parsed, nothing from the extension runs.
// Only Open VSX is used, not the VS Code Marketplace.
import { stripJsonc } from './theme.js';

export const ALLOWED_HOSTS = new Set(['open-vsx.org', 'openvsx.eclipsecontent.org']);
export const MAX_DOWNLOAD = 30 << 20;
export const MAX_API_JSON = 1 << 20;
export const MAX_MEMBER = 4 << 20;
export const MAX_INCLUDES = 8;
export const TIMEOUT = 60000;  // ms for one request, its body included
const MAX_ENTRIES = 10000;
const NAME = '[A-Za-z0-9][A-Za-z0-9_-]{0,99}';

export class ThemeImportError extends Error {
  constructor(msg) { super(msg); this.name = 'ThemeImportError'; }
}
const fail = (msg) => { throw new ThemeImportError(msg); };

// ---- what the user typed -------------------------------------------------------------
export function parseRef(s) {
  s = String(s || '').trim();
  let m = new RegExp(`^(${NAME})\\.(${NAME})$`).exec(s);
  if (m) return { pub: m[1], ext: m[2], slug: null };
  let u;
  try { u = new URL(s); } catch { u = null; }
  if (!u || u.protocol !== 'https:') fail('give an https:// URL or publisher.extension');
  const host = u.hostname.toLowerCase();
  if (host === 'vscodethemes.com' || host === 'www.vscodethemes.com') {
    m = new RegExp(`^/e/(${NAME})\\.(${NAME})(?:/([a-z0-9-]{1,200}))?/?$`).exec(u.pathname);
    if (m) return { pub: m[1], ext: m[2], slug: m[3] || null };
  } else if (host === 'marketplace.visualstudio.com' && u.pathname.replace(/\/+$/, '') === '/items') {
    m = new RegExp(`^(${NAME})\\.(${NAME})$`).exec(u.searchParams.get('itemName') || '');
    if (m) return { pub: m[1], ext: m[2], slug: null };
  } else if (host === 'open-vsx.org' || host === 'www.open-vsx.org') {
    m = new RegExp(`^/extension/(${NAME})/(${NAME})(?:/[A-Za-z0-9._-]*)?/?$`).exec(u.pathname);
    if (m) return { pub: m[1], ext: m[2], slug: null };
  }
  fail('not a vscodethemes.com, Marketplace or Open VSX extension URL');
}

export const slugify = (label) => String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// ---- fetching ------------------------------------------------------------------------
function checkHost(url) {
  let u;
  try { u = new URL(url); } catch { fail(`bad URL ${url}`); }
  if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname.toLowerCase())) fail(`host not allowed: ${u.hostname}`);
}

async function readCapped(stream, limit, what) {
  const reader = stream.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > limit) {
      await reader.cancel();
      fail(`${what} is too large`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// signal cancels (rejects with its AbortError); every other failure is a ThemeImportError
async function get(url, limit, fetchFn, { signal, timeout }) {
  checkHost(url);
  const { hostname } = new URL(url);
  const timer = AbortSignal.timeout(timeout);
  const explain = async (work) => {
    try { return await work(); } catch (err) {
      if (signal?.aborted || err instanceof ThemeImportError) throw err;
      if (timer.aborted) fail(`${hostname} did not answer within ${Math.ceil(timeout / 1000)} s`);
      fail(`could not reach ${hostname} (${err.message})`);
    }
  };
  const r = await explain(() => fetchFn(url, {
    signal: signal ? AbortSignal.any([signal, timer]) : timer, credentials: 'omit', referrerPolicy: 'no-referrer',
  }));
  checkHost(r.url || url);  // fetch follows redirects; the place it ended must be allowed too
  return { r, read: () => (r.body ? explain(() => readCapped(r.body, limit, url)) : fail(`${url}: empty response`)) };
}

export async function importFromOpenVsx(pub, ext, fetchFn = fetch, { signal = null, timeout = TIMEOUT } = {}) {
  const missing = `${pub}.${ext} is not on Open VSX. If you have the theme's .json file, use “Import VS Code theme file…”`;
  const api = `https://open-vsx.org/api/${encodeURIComponent(pub)}/${encodeURIComponent(ext)}/latest`;
  const { r, read } = await get(api, MAX_API_JSON, fetchFn, { signal, timeout });
  if (r.status === 404) fail(missing);
  if (!r.ok) fail(`Open VSX: HTTP ${r.status}`);
  let meta;
  try { meta = JSON.parse(new TextDecoder().decode(await read())); } catch { fail('Open VSX: not JSON'); }
  const dl = meta && meta.files && meta.files.download;
  if (typeof dl !== 'string') fail(missing);
  const pkg = await get(dl, MAX_DOWNLOAD, fetchFn, { signal, timeout });
  if (!pkg.r.ok) fail(`download: HTTP ${pkg.r.status}`);
  const vsix = await pkg.read();
  return {
    vsix,
    themes: await listThemes(vsix),
    version: typeof meta.version === 'string' ? meta.version.slice(0, 50) : '',
    license: typeof meta.license === 'string' ? meta.license.slice(0, 100) : '',
    page: `https://open-vsx.org/extension/${pub}/${ext}`,
  };
}

// ---- zip -----------------------------------------------------------------------------
function readZipIndex(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i -= 1) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail('not a .vsix (zip): no end of central directory');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (count > MAX_ENTRIES) fail('not a .vsix (zip): too many entries');
  const entries = new Map();
  const dec = new TextDecoder();
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) fail('not a .vsix (zip): bad central directory');
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOffset = dv.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { b, dv, entries };
}

async function readMember(zip, name) {
  const e = zip.entries.get(name);
  if (!e) fail(`${name} is not in the .vsix`);
  const { b, dv } = zip;
  const lo = e.localOffset;
  if (lo + 30 > b.length || dv.getUint32(lo, true) !== 0x04034b50) fail(`${name}: bad local header`);
  const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
  const data = b.subarray(start, start + e.compSize);
  if (data.length !== e.compSize) fail(`${name}: truncated`);
  if (e.method === 0) {
    if (data.length > MAX_MEMBER) fail(`${name} is too large`);
    return data;
  }
  if (e.method !== 8) fail(`${name}: unsupported compression ${e.method}`);
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  try {
    return await readCapped(stream, MAX_MEMBER, name);
  } catch (err) {
    if (err instanceof ThemeImportError) throw err;
    fail(`${name}: ${err.message}`);
  }
}

async function readJson(zip, name) {
  const text = new TextDecoder('utf-8').decode(await readMember(zip, name));  // drops a BOM
  try { return JSON.parse(stripJsonc(text)); } catch (err) { fail(`${name}: not JSON (${err.message})`); }
}

function normPath(p) {
  const out = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..' && out.length && out[out.length - 1] !== '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

function memberPath(baseDir, rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.includes('\0') || rel.startsWith('/')) fail(`bad path ${JSON.stringify(rel)}`);
  const p = normPath(`${baseDir}/${rel}`);
  if (!p.startsWith('extension/')) fail(`path ${JSON.stringify(rel)} points outside the extension`);
  return p;
}

const dirname = (p) => p.slice(0, Math.max(0, p.lastIndexOf('/')));

// ---- themes --------------------------------------------------------------------------
export async function listThemes(vsix) {
  const zip = readZipIndex(vsix);
  const pkg = await readJson(zip, 'extension/package.json');
  const themes = pkg && typeof pkg === 'object' && pkg.contributes && pkg.contributes.themes;
  if (!Array.isArray(themes) || !themes.length) fail('this extension has no colour themes');
  return themes.map((t, i) => (t && typeof t === 'object' ? {
    index: i,
    label: String(t.label || t.id || `theme ${i + 1}`).slice(0, 200),
    uiTheme: String(t.uiTheme || ''),
    path: t.path,
  } : null)).filter(Boolean);
}

export async function loadTheme(vsix, index) {
  const themes = await listThemes(vsix);
  const t = themes.find((x) => x.index === index) || fail('no such theme in this extension');
  const zip = readZipIndex(vsix);
  let path = memberPath('extension', t.path);
  const chain = [];
  const seen = new Set();
  while (path) {
    if (seen.has(path) || chain.length >= MAX_INCLUDES) fail('theme include chain loops or is too long');
    seen.add(path);
    const doc = await readJson(zip, path);
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) fail(`${path}: not a theme object`);
    chain.push(doc);
    path = doc.include ? memberPath(dirname(path), doc.include) : null;
  }
  const colors = {};
  for (const doc of chain.slice().reverse()) {
    const c = doc.colors;
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      for (const [k, v] of Object.entries(c)) if (typeof v === 'string' && v.length <= 64) colors[k] = v;
    }
  }
  const top = chain[0];
  let ty = String(top.type || '').toLowerCase();
  if (!['light', 'dark', 'hc-light', 'hc-black'].includes(ty)) {
    ty = { vs: 'light', 'vs-dark': 'dark', 'hc-black': 'dark', 'hc-light': 'light' }[t.uiTheme] || '';
  }
  ty = ty === 'light' || ty === 'hc-light' ? 'light' : ty ? 'dark' : '';
  return { name: String(top.name || t.label).slice(0, 200), type: ty || 'dark', colors, label: t.label, uiTheme: t.uiTheme };
}

export function preselect(themes, slug) {
  if (themes.length === 1) return themes[0].index;
  if (!slug) return null;
  const exact = themes.find((t) => slugify(t.label) === slug);
  if (exact) return exact.index;
  const hits = themes.filter((t) => slugify(t.label).startsWith(`${slug}-`) || slugify(t.label).startsWith(slug));
  return hits.length === 1 ? hits[0].index : null;
}
