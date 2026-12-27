// fc-viewer front end: model register -> viewer (tree, section, explode, compare, send to slicer,
// reorient, measure, pivot, navigator, themes, thumbnails).
import * as THREE from 'three';
import { Viewer3D } from './lib/viewer3d.js';
import { loadModel, exportMeshes } from './lib/loader.js';
import { partKeys, signature, diffParts, statusStyle, STATUS_MARKS, STATUS_ORDER } from './lib/compare.js';
import { slicerUrl, exportFilename, toBinaryStl, EXPORT_TESSELLATION } from './lib/slicer.js';
import { BUILTIN, THEME_VARS, parseThemeText, vscodeToTheme } from './lib/theme.js';
import { filterModels, homeHash, keptFor, paginate, parseHome, revisionUrl } from './lib/register.js';
import { importFromOpenVsx, loadTheme, parseRef, preselect } from './lib/vsix.js';
import { IDENTITY, rotate90, layFaceDown, isIdentity, validOrientation } from './lib/orient.js';
import { KEYS, VIEWS, NAV_SCALE, pickCube, drawNavCube } from './lib/navcube.js';
import { orbitAbout } from './lib/controls.js';
import { MeasureTool, topologyOf } from './lib/measuretool.js';
import { faceInfo } from './lib/measure.js';
import { partsList } from './lib/explode.js';
import { describeLicence, partLicences } from './lib/licence.js';
import { pickPrintFiles, printSummary } from './lib/printfiles.js';
import { zipSync } from '/vendor/fflate/browser.js';

const $ = (sel, el = document) => el.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
};
// The DOM's own replaceChildren() writes a null child as the text "null": put optional children through this
// instead, which drops null / undefined / false as h() does (fc-viewer#31; test/dom.test.mjs keeps it so).
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((c) => c !== null && c !== undefined && c !== false));
const ICON = {
  globe: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="6.3"/><ellipse cx="8" cy="8" rx="2.8" ry="6.3"/><path d="M1.7 8h12.6"/></svg>',
  trash: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.6 9h6.8l.6-9M6.7 7v4M9.3 7v4"/></svg>',
  eye: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z"/><circle cx="8" cy="8" r="2"/></svg>',
  eyeOff: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z" opacity=".45"/><path d="M2 14L14 2"/></svg>',
  iso: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/></svg>',
};

// a compare status as its mark on its colour; attrs say it in words where no word stands beside it
const statusMark = (st, attrs) => h('span', { class: `st ${st}`, ...attrs }, STATUS_MARKS[st]);
const named = (st) => ({ role: 'img', 'aria-label': st, title: st });

function ago(t) {
  const s = Date.now() / 1000 - t;
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)} days ago`;
  return new Date(t * 1000).toLocaleDateString();
}
const fmtDate = (t) => new Date(t * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function toast(msg, ms = 4500) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: 'toast', html: msg });
  document.body.append(t);
  if (ms) setTimeout(() => t.remove(), ms);
  return t;
}

// the server's mode: "public" (server.py --public) serves chosen revisions read-only, so the UI
// leaves out everything that writes: pushing, orientation, thumbnails, theme import, Send to slicer
let PUBLIC = false;
// the LAN server has an fc-convert service (FC_VIEWER_CONVERTER_URL): an STL revision can be made into a solid (#44)
let CONVERTER = false;

async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// ---- themes -------------------------------------------------------------------
// choice: 'auto' (follow the system), 'light', 'dark', or 'custom' (an imported VS Code theme)
// or 'srv:<id>' (a theme imported from an extension URL and cached by the server in data/themes/)
const THEME_KEY = 'fc-viewer.theme', CUSTOM_KEY = 'fc-viewer.customTheme', SRV_KEY = 'fc-viewer.serverTheme';
let serverThemes = [];  // [{id, name, type, extension}] from GET /api/themes
const systemDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
const themeChoice = () => localStorage.getItem(THEME_KEY) || 'auto';
function customTheme() {
  try { const t = JSON.parse(localStorage.getItem(CUSTOM_KEY) || 'null'); return t && t.vars ? t : null; } catch { return null; }
}
function activeTheme() {
  const choice = themeChoice();
  const custom = customTheme();
  if (choice === 'custom' && custom) return custom;
  if (choice.startsWith('srv:')) {
    try { const t = JSON.parse(localStorage.getItem(SRV_KEY) || 'null'); if (t?.id === choice.slice(4) && t.vars) return t; } catch { /* fall through */ }
  }
  const type = choice === 'light' || choice === 'dark' ? choice : systemDark() ? 'dark' : 'light';
  return { name: type, type, vars: BUILTIN[type] };
}
function applyTheme() {
  const t = activeTheme();
  const root = document.documentElement;
  for (const k of THEME_VARS) root.style.setProperty(k, t.vars[k] || BUILTIN[t.type][k]);
  root.dataset.theme = t.type;
  root.style.colorScheme = t.type;
  renderThemeCtl();
  current?.viewer?.render();
}
function setThemeChoice(c) { localStorage.setItem(THEME_KEY, c); applyTheme(); }
async function useServerTheme(id) {
  const rec = await api(`/api/themes/${encodeURIComponent(id)}`);
  const t = { ...vscodeToTheme(rec), id };  // mapped exactly like a file import
  localStorage.setItem(SRV_KEY, JSON.stringify(t));
  setThemeChoice('srv:' + id);
  return t;
}
async function loadServerThemes() {
  try { serverThemes = (await api('/api/themes')).themes || []; } catch { serverThemes = []; }
  renderThemeCtl();
}

// "Import theme from URL…": this page fetches the extension's .vsix from Open VSX (vsix.js) and
// saves the chosen theme on the server; if the extension holds several themes, pick one here
function themeUrlDialog() {
  const dlg = h('dialog', { class: 'theme-url-dlg' });
  const input = h('input', { type: 'text', inputmode: 'url', class: 'theme-url', placeholder: 'https://vscodethemes.com/e/publisher.extension/theme  or  publisher.extension', spellcheck: false });
  const status = h('div', { class: 'theme-url-status' });
  const list = h('div', { class: 'theme-url-list' });
  const go = h('button', { class: 'btn', type: 'submit' }, 'Fetch');
  const cancel = h('button', { class: 'btn ghost', type: 'button', onclick: () => dlg.close() }, 'Cancel');
  const closed = new AbortController();  // closing the dialog stops the download
  let pending = null;  // {extension, vsix}: fetched, waiting for a pick
  const save = async ({ extension, vsix }, index) => {
    const t = await loadTheme(vsix, index);
    closed.signal.throwIfAborted();
    const saved = await api('/api/themes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ extension, ...t }) });
    await loadServerThemes();
    await useServerTheme(saved.id);
    dlg.close();
    toast(`Theme “${escapeHtml(saved.name)}” imported (${saved.type}) from ${escapeHtml(extension)}`);
  };
  const form = h('form', { method: 'dialog', onsubmit: async (e) => {
    e.preventDefault();
    go.disabled = true;
    try {
      if (pending) {
        const picked = list.querySelector('input[name=theme-pick]:checked');
        if (!picked) { status.textContent = 'Pick a theme.'; return; }
        status.textContent = 'Importing…';
        return await save(pending, Number(picked.value));
      }
      const { pub, ext, slug } = parseRef(input.value);
      status.textContent = 'Fetching the extension from Open VSX…';
      const { vsix, themes } = await importFromOpenVsx(pub, ext, undefined, { signal: closed.signal });
      const got = { extension: `${pub}.${ext}`, vsix };
      if (themes.length === 1) return await save(got, themes[0].index);
      pending = got;
      const pre = preselect(themes, slug);
      fill(list, ...themes.map((t) => h('label', { class: 'theme-pick' },
        h('input', { type: 'radio', name: 'theme-pick', value: t.index, checked: t.index === pre }),
        ` ${t.label} `, h('span', { class: 'muted' }, t.uiTheme))));
      status.textContent = `${got.extension} has ${themes.length} themes. ` +
        (pre != null ? `Preselected “${themes.find((t) => t.index === pre).label}” from the link.` : 'Pick one.');
      input.disabled = true;
      go.textContent = 'Import';
    } catch (err) { status.textContent = 'Import failed: ' + err.message; }
    finally { go.disabled = false; }
  } }, h('h3', {}, 'Import theme from URL'),
  h('p', { class: 'muted' }, 'A vscodethemes.com, Marketplace or Open VSX link, or publisher.extension. Your browser downloads the extension from Open VSX and reads only its theme JSON. The server keeps a copy of the theme, so it works offline.'),
  input, list, status, h('div', { class: 'dlg-btns' }, cancel, go));
  dlg.append(form);
  dlg.addEventListener('close', () => { closed.abort(); dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  input.focus();
}
function renderThemeCtl() {
  const el = $('#theme-ctl');
  if (!el) return;
  const choice = themeChoice(), custom = customTheme();
  const file = h('input', { type: 'file', accept: '.json,.jsonc,application/json', hidden: true, onchange: async () => {
    const f = file.files[0];
    if (!f) return;
    try {
      const t = vscodeToTheme(parseThemeText(await f.text()));
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(t));
      setThemeChoice('custom');
      toast(`Theme “${escapeHtml(t.name)}” imported (${t.type})`);
    } catch (err) { toast('Theme import failed: ' + escapeHtml(err.message)); }
  } });
  const opt = (v, label) => h('option', { value: v, selected: choice === v }, label);
  const sel = h('select', { class: 'theme-sel', title: 'Theme', onchange: (e) => {
    if (e.target.value === 'import') { e.target.value = choice; file.click(); return; }
    if (e.target.value === 'import-url') { e.target.value = choice; themeUrlDialog(); return; }
    if (e.target.value === 'forget') { localStorage.removeItem(CUSTOM_KEY); setThemeChoice('auto'); return; }
    if (e.target.value === 'forget-srv') {
      const id = choice.slice(4), name = activeTheme().name;
      e.target.value = choice;
      if (!confirm(`Delete the cached theme “${name}”?`)) return;
      api(`/api/themes/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(() => {
        localStorage.removeItem(SRV_KEY); localStorage.setItem(THEME_KEY, 'auto'); loadServerThemes(); applyTheme();
      }, (err) => toast('Delete failed: ' + escapeHtml(err.message)));
      return;
    }
    if (e.target.value.startsWith('srv:')) {
      const v = e.target.value; e.target.value = choice;
      useServerTheme(v.slice(4)).catch((err) => toast('Theme failed: ' + escapeHtml(err.message)));
      return;
    }
    setThemeChoice(e.target.value);
  } },
  opt('auto', `Auto (${systemDark() ? 'dark' : 'light'})`), opt('light', 'Light'), opt('dark', 'Dark'),
  custom ? opt('custom', custom.name) : null,
  serverThemes.length ? h('optgroup', { label: 'Imported from URL' }, ...serverThemes.map((t) => opt('srv:' + t.id, `${t.name} (${t.type})`))) : null,
  h('option', { value: 'import' }, 'Import VS Code theme file…'),
  PUBLIC ? null : h('option', { value: 'import-url' }, 'Import theme from URL…'),
  custom ? h('option', { value: 'forget' }, `Remove “${custom.name}”`) : null,
  !PUBLIC && choice.startsWith('srv:') && serverThemes.some((t) => 'srv:' + t.id === choice) ? h('option', { value: 'forget-srv' }, `Delete cached “${activeTheme().name}”`) : null);
  const toggle = h('button', { class: 'btn ghost theme-toggle', title: 'Light / dark', 'aria-label': 'toggle light or dark theme',
    onclick: () => setThemeChoice(activeTheme().type === 'dark' ? 'light' : 'dark') }, activeTheme().type === 'dark' ? '☀' : '☾');
  fill(el, toggle, sel, file);
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (themeChoice() === 'auto') applyTheme(); else renderThemeCtl(); });

// ---- routing ----------------------------------------------------------------
// #/[?q=<search>&p=<page>]   register of names
// #/m/<name>[/<rev>]         one revision
// #/m/<name>/<a>..<b>[?side|overlay]  compare
let current = null;

function parseHash() {
  const [path, q] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== 'm' || !parts[1]) return { page: 'home', ...parseHome(q) };
  const r = parts[2] || 'latest';
  const m = /^(\d+)\.\.(\d+)$/.exec(r);
  if (m) return { page: 'model', name: parts[1], a: +m[1], b: +m[2], mode: q === 'overlay' ? 'overlay' : 'side' };
  return { page: 'model', name: parts[1], rev: r };
}

function go(hash) { if (location.hash !== hash) location.hash = hash; else route(); }
const modelHash = (name, rev) => `#/m/${encodeURIComponent(name)}/${rev}`;

async function route() {
  const r = parseHash();
  document.querySelectorAll('dialog.dlg').forEach((d) => d.close());
  if (r.page === 'home') { current?.destroy?.(); current = null; return renderHome(r); }
  if (!(current instanceof ModelPage) || current.name !== r.name) {
    current?.destroy?.();
    current = new ModelPage(r.name);
  }
  current.show(r);
}

// ---- home -------------------------------------------------------------------
// The last list seen, drawn at once on every visit while a new one loads: the store may be on a slow disk.
// Each change here (delete, restore) counts up, so a list asked for before the change is dropped, not drawn.
let known = null, changes = 0;

async function renderHome({ q, n }) {
  document.title = 'fc-viewer';
  fill($('#crumbs'), h('h1', {}, 'Models'));
  fill($('#bar-right'));
  const state = { q, n };
  let { models, trash, days } = known || { models: [], trash: [], days: 0 };  // days: how long the trash keeps a model, 0 = for ever
  const search = h('input', { type: 'search', class: 'home-search', placeholder: 'Search models', 'aria-label': 'Search models', value: q });
  const buttons = h('div', { class: 'home-buttons' });
  const list = h('div', { class: 'home-list' });
  const page = h('div', { class: 'home' },
    h('h2', {}, 'Models'),
    h('p', { class: 'lede' }, PUBLIC ? 'Open a model to inspect the assembly, or compare two of its revisions.'
      : 'Every push of a name is its next revision. Open one to inspect the assembly, or compare two revisions.'),
    h('div', { class: 'home-tools' }, search, buttons), list);
  fill($('#app'), page);

  const draw = () => {
    const pg = paginate(filterModels(models, state.q), state.n);
    state.n = pg.page;
    const hash = homeHash(state);
    if (page.isConnected && location.hash !== hash && parseHash().page === 'home') history.replaceState(null, '', hash);
    const turn = (to) => { state.n = to; draw(); page.scrollTo(0, 0); };
    fill(list,
      pg.total ? registerTable(pg.items, remove)
        : h('p', { class: 'empty' }, models.length ? 'No model matches.' : PUBLIC ? 'Nothing is shared here yet.' : 'No models yet. Push one with the button above, or with curl.'),
      pg.pages > 1 ? h('nav', { class: 'pager', 'aria-label': 'Pages' },
        h('button', { class: 'btn', disabled: pg.page === 1, onclick: () => turn(pg.page - 1) }, '‹ Previous'),
        h('span', { class: 'mono' }, `${pg.from}–${pg.to} of ${pg.total}`),
        h('button', { class: 'btn', disabled: pg.page === pg.pages, onclick: () => turn(pg.page + 1) }, 'Next ›')) : null);
  };
  const show = (now) => {
    if (JSON.stringify(now) === JSON.stringify(known) && list.childElementCount) return;  // nothing new: leave the rows alone
    known = now;
    ({ models, trash, days } = now);
    if (!page.isConnected) return;
    fill(buttons,  // not the search box: a refresh must not take the cursor out of it
      trash.length ? h('button', { class: 'btn ghost', onclick: () => trashDialog(trash, days, restored) }, `Trash (${trash.length})`) : null,
      PUBLIC ? null : h('button', { class: 'btn primary', onclick: () => pushDialog(models) }, 'Push a revision'));
    draw();
  };
  const load = async () => {
    const asked = changes;
    const [m, t] = await Promise.all([api('/api/models').then((r) => r.models), PUBLIC ? { trash: [], days: 0 } : api('/api/trash')]);
    if (asked === changes) show({ models: m, ...t });
  };
  // after a change: show it now, then ask the server for the real list
  const changed = (now) => { changes++; show(now); return load().catch((e) => toast(escapeHtml(e.message))); };
  const deleted = (m, id) => changed({ models: models.filter((x) => x.name !== m.name),
    trash: [{ id, name: m.name, deleted: Date.now() / 1000, revisions: m.revisions, latest: m.latest, was: m }, ...trash], days });
  // a model deleted in this visit is known (was), so it can be shown at once; any other appears with the new list
  const restored = (t) => changed({ models: t.was ? [...models, t.was].sort((a, b) => b.latest.created - a.latest.created) : models,
    trash: trash.filter((x) => x.id !== t.id), days });
  const remove = PUBLIC ? null : (m) => deleteDialog(m, days, deleted, restored);

  search.addEventListener('input', () => { state.q = search.value; state.n = 1; draw(); });
  if (!PUBLIC) {  // a file dropped anywhere on the page opens the push dialog with it
    const isFile = (e) => e.dataTransfer?.types?.includes('Files');
    page.addEventListener('dragover', (e) => { if (isFile(e)) { e.preventDefault(); page.classList.add('drag'); } });
    page.addEventListener('dragleave', (e) => { if (!page.contains(e.relatedTarget)) page.classList.remove('drag'); });
    page.addEventListener('drop', (e) => {
      if (!isFile(e)) return;
      e.preventDefault(); page.classList.remove('drag');
      if (e.dataTransfer.files[0]) pushDialog(models, e.dataTransfer.files);
    });
  }
  if (known) show(known);
  else fill(list, h('p', { class: 'empty' }, 'Loading…'));
  try { await load(); } catch (e) {
    if (known) toast(`Could not refresh the list: ${escapeHtml(e.message)}`);
    else fill(list, h('p', { class: 'err' }, e.message));
  }
}

// remove: (model) => ..., or null for no delete buttons
function registerTable(models, remove) {
  return h('table', { class: 'register' },
    h('thead', {}, h('tr', {}, ['', 'Name', 'Rev', 'Latest change', 'Pushed', 'Type', ...(remove ? [''] : [])].map((t) => h('th', {}, t)))),
    h('tbody', {}, models.map((m) => h('tr', { class: 'row', onclick: () => go(modelHash(m.name, 'latest')) },
      h('td', { class: 'thumb' }, m.thumbnail
        ? h('img', { src: `${m.thumbnail}?v=${m.latest.sha256}`, alt: '', loading: 'lazy', width: 72, height: 72, onerror: (e) => e.target.replaceWith(h('span', { class: 'nothumb' })) })
        : h('span', { class: 'nothumb', title: 'no thumbnail yet: open it once' })),
      h('td', { class: 'name' }, m.name, m.public ? h('span', { class: 'pubtag', title: `${m.public} revision${m.public > 1 ? 's' : ''} shared by the public server` }, `public ${m.public}`) : null),
      h('td', { class: 'mono' }, `r${m.latest.rev}`),
      h('td', { class: 'msg' }, m.latest.message || h('span', { class: 'mono' }, m.latest.filename)),
      h('td', { class: 'mono', title: fmtDate(m.latest.created) }, ago(m.latest.created)),
      h('td', {}, h('span', { class: 'ext' }, m.latest.ext)),
      remove ? h('td', { class: 'del' }, h('button', { class: 'btn ghost', title: `Delete ${m.name}…`, 'aria-label': `Delete ${m.name}`,
        html: ICON.trash, onclick: (e) => { e.stopPropagation(); remove(m); } })) : null))));
}

// a modal that removes itself when it closes
function openDialog(cls, ...kids) {
  const dlg = h('dialog', { class: `dlg ${cls}` }, ...kids);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

async function restoreModel(id) {
  return (await api(`/api/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' })).restored;
}

function deleteDialog(m, days, deleted, restored) {
  const status = h('div', { class: 'dlg-status' });
  const ok = h('button', { class: 'btn primary', onclick: async () => {
    ok.disabled = true;
    try {
      const { id } = await api(`/api/models/${encodeURIComponent(m.name)}`, { method: 'DELETE' });
      dlg.close();
      deleted(m, id);
      toast(`“${escapeHtml(m.name)}” is in the trash. `, 10000).append(h('button', { class: 'btn ghost', onclick: async (e) => {
        e.target.disabled = true;
        try { toast(`“${escapeHtml(await restoreModel(id))}” is back`); restored({ id, was: m }); } catch (err) { toast('Undo failed: ' + escapeHtml(err.message)); }
      } }, 'Undo'));
    } catch (err) { status.textContent = 'Delete failed: ' + err.message; ok.disabled = false; }
  } }, 'Move to trash');
  const cancel = h('button', { class: 'btn ghost', onclick: () => dlg.close() }, 'Cancel');
  const dlg = openDialog('delete-dlg', h('h3', {}, `Delete “${m.name}”?`),
    h('p', {}, m.revisions === 1 ? 'Its 1 revision goes to the trash.' : `All ${m.revisions} revisions go to the trash.`, days ? ` You can restore it from there for ${days} day${days === 1 ? '' : 's'}. Then it is removed for good.` : ' You can restore it from there.'),
    m.public ? h('p', { class: 'warn' }, 'It is shared: it also disappears from the public page.') : null,
    status, h('div', { class: 'dlg-btns' }, cancel, ok));
  cancel.focus();
}

function trashDialog(trash, days, restored) {
  const status = h('div', { class: 'dlg-status' });
  const dlg = openDialog('trash-dlg', h('h3', {}, 'Trash'),
    h('ul', { class: 'trash-list' }, trash.map((t) => h('li', {},
      h('b', {}, t.name), h('span', { class: 'mono', title: fmtDate(t.deleted) }, [`r${t.latest.rev}`, `deleted ${ago(t.deleted)}`, keptFor(t.deleted, days)].filter(Boolean).join(' · ')),
      h('button', { class: 'btn', onclick: async (e) => {
        e.target.disabled = true;
        try { const name = await restoreModel(t.id); dlg.close(); toast(`“${escapeHtml(name)}” is back`); restored(t); }
        catch (err) { status.textContent = `“${t.name}”: ${err.message}`; e.target.disabled = false; }
      } }, 'Restore')))),
    status, h('div', { class: 'dlg-btns' }, h('button', { class: 'btn ghost', onclick: () => dlg.close() }, 'Close')));
}

function pushDialog(models, files) {
  const dlg = openDialog('push-dlg', pushForm(models, files, () => dlg.close()));
}

function pushForm(models, files, close) {
  const name = h('input', { name: 'name', list: 'names', placeholder: 'demo-assembly', required: true });
  const file = h('input', { type: 'file', name: 'file', accept: '.step,.stp,.fcstd,.FCStd,.iges,.igs,.brep,.brp,.stl,.zip', required: true });
  const msg = h('input', { name: 'message', placeholder: 'what changed' });
  const status = h('div', { class: 'dlg-status' });
  const send = h('button', { class: 'btn primary', type: 'submit' }, 'Push');
  const form = h('form', { class: 'push' },
    h('h3', {}, 'Push a revision'),
    h('label', {}, 'name', name, h('datalist', { id: 'names' }, models.map((m) => h('option', { value: m.name })))),
    h('label', {}, 'file', file),
    h('label', {}, 'message', msg),
    h('div', { class: 'hint', html: `Tip: drop a file anywhere on the Models page. From a script: <code>curl --data-binary @part.step "${location.origin}/api/models/&lt;name&gt;?filename=part.step&amp;message=..."</code>` }),
    status, h('div', { class: 'dlg-btns' }, h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'Cancel'), send));
  file.addEventListener('change', () => { if (!name.value && file.files[0]) name.value = file.files[0].name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9 ._()+-]/g, '-'); });
  form.addEventListener('dragover', (e) => { e.preventDefault(); form.classList.add('drag'); });
  form.addEventListener('dragleave', () => form.classList.remove('drag'));
  form.addEventListener('drop', (e) => {
    e.preventDefault(); form.classList.remove('drag');
    if (e.dataTransfer.files[0]) { file.files = e.dataTransfer.files; file.dispatchEvent(new Event('change')); }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = file.files[0];
    const q = new URLSearchParams({ filename: f.name, message: msg.value });
    send.disabled = true;
    status.textContent = 'Pushing…';
    try {
      const r = await api(`/api/models/${encodeURIComponent(name.value.trim())}?${q}`, { method: 'POST', body: f });
      close();
      toast(r.unchanged ? `identical to r${r.rev}: nothing new stored` : `stored as r${r.rev}`);
      go(modelHash(name.value.trim(), r.rev));
    } catch (err) { status.textContent = 'Push failed: ' + err.message; send.disabled = false; }
  });
  if (files) { file.files = files; file.dispatchEvent(new Event('change')); }
  return form;
}

// ---- model page ---------------------------------------------------------------
const modelCache = new Map(); // "name/rev/sha256" -> Promise<model>

function getModel(name, rec, onProgress) {
  const k = `${name}/${rec.rev}/${rec.sha256}`;
  if (!modelCache.has(k)) {
    const p = (async () => {
      const t0 = performance.now();
      const r = await fetch(revisionUrl(name, rec));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      const model = await loadModel(bytes, rec.ext, onProgress);
      model.rev = rec.rev; model.rec = rec; model.name = name;
      model.loadMs = Math.round(performance.now() - t0);
      console.info(`loaded ${name}/${rec.rev} in ${model.loadMs} ms`);
      return model;
    })();
    p.catch(() => modelCache.delete(k));
    modelCache.set(k, p);
  }
  return modelCache.get(k);
}

class ModelPage {
  constructor(name) {
    this.name = name;
    this.revs = [];
    this.selected = null; // node
    this.isolated = null;
    this.expanded = new Set();
    this.filter = '';
    this.root = h('div', { class: 'viewer' });
    this.side = h('aside', { class: 'side' });
    this.stage = h('section', { class: 'stage' });
    this.root.append(this.side, this.stage);
    fill($('#app'), this.root);
    this.viewer = new Viewer3D(this.stage);
    this.viewer.onPick = (node, slot, e, best) => this.pick(node, slot, e, best);
    this.viewer.onClick = (e, best) => this.toolClick(e, best);
    this.viewer.onFrame = () => this.frame();
    this.tool = null; // 'measure' | 'pivot' | 'layflat'
    this.orientation = IDENTITY;
    this.measure = new MeasureTool(this.viewer, (msg) => { if (msg) toast(escapeHtml(msg), 4000); this.renderOverlays(); });
    this.overlays = h('div');
    this.labels = h('div', { class: 'mlabels' });
    this.pivotMark = h('div', { class: 'pivot-mark', title: 'orbit pivot' });
    this.nav = h('canvas', { class: 'navcube', title: 'Click a face, edge or corner for that view; drag to orbit' });
    this.stage.append(this.overlays, this.labels, this.pivotMark, this.nav);
    this.bindNavCube();
    this.keys = (e) => this.onKey(e);
    document.addEventListener('keydown', this.keys);
    window.__viewer = this; // for headless checks
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.thumbTimer);
    document.removeEventListener('keydown', this.keys);
    this.measure.dispose();
    this.viewer.controls.dispose();
    this.viewer.renderer.dispose();
  }

  // ---- tools: measure, pivot, lay flat ----------------------------------------------
  setTool(t) {
    this.tool = this.tool === t ? null : t;
    if (this.tool !== 'measure') this.measure.pending = null;
    this.stage.classList.toggle('picking', !!this.tool);
    this.measure.redraw();
    this.renderOverlays();
  }

  toolClick(e, best) {
    if (e.altKey || this.tool === 'pivot') {
      if (!best) { toast('Click on the model to set the pivot', 2500); return true; }
      this.viewer.setPivot(best.hit.point);
      if (this.tool === 'pivot') this.setTool(null); else this.renderOverlays();
      return true;
    }
    if (this.tool === 'measure') { this.measure.click(e, best); return true; }
    if (this.tool === 'layflat') {
      if (!best) { toast('Click a flat face of the model', 2500); return true; }
      this.layFlat(best);
      return true;
    }
    return false;
  }

  onKey(e) {
    if (e.target.closest?.('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (KEYS[e.key] && !e.shiftKey) { this.viewer.view(KEYS[e.key]); return; }
    if (e.key === 'Escape') {
      if (this.tool === 'measure' && (this.measure.results.length || this.measure.pending)) this.measure.clear();
      else if (this.tool) this.setTool(null);
      return;
    }
    if (e.key === 'f' || e.key === 'F') this.viewer.fit(null, this.isolated ? this.twins(this.isolated) : null);
    else if (e.key === 'm' || e.key === 'M') this.setTool('measure');
    else if (e.key === 'p' || e.key === 'P') this.setTool('pivot');
  }

  // per frame: the pivot marker, measurement labels and the navigator follow the camera
  frame() {
    const v = this.viewer;
    const c = v.controls;
    const at = c.pivotLocked ? v.project(c.target, 0) : null;
    this.pivotMark.hidden = !at;
    if (at) this.pivotMark.style.transform = `translate(${at[0]}px, ${at[1]}px)`;
    const els = [];
    const dot = (p, slot, cls = '') => { const q = v.project(p, slot); return q ? h('div', { class: 'mdot ' + cls, style: `transform:translate(${q[0]}px,${q[1]}px)` }) : null; };
    const placed = []; // label boxes so far: labels that would overlap are stacked downward
    this.measure.results.forEach((r, i) => {
      const q = v.project(r.anchor, r.slotIndex);
      if (r.kind === 'distance') els.push(dot(r.a, r.slotIndex), dot(r.b, r.slotIndex));
      if (r.center) els.push(dot(r.center, r.slotIndex, 'centre'));
      if (!q) return;
      const t = MeasureTool.text(r);
      let [x, y] = q;
      while (placed.some(([px, py]) => Math.abs(px - x) < 120 && Math.abs(py - y) < 21)) y += 22;
      placed.push([x, y]);
      els.push(h('div', { class: 'mlabel', style: `transform:translate(${x}px,${y}px)` }, h('b', {}, `${i + 1}`), ' ', t.main));
    });
    if (this.measure.pending) els.push(dot(this.measure.pending.point, this.measure.pending.slotIndex, 'pending'));
    fill(this.labels, ...els);
    this.drawNav();
  }

  // ---- the navigator (after OrcaSlicer's 3D Navigator) -------------------------------------
  navBasis() {
    const q = this.viewer.camera.quaternion;
    const vec = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(q).toArray();
    return { right: vec(1, 0, 0), up: vec(0, 1, 0), back: vec(0, 0, 1) };
  }

  drawNav() {
    const css = 128, dpr = Math.min(window.devicePixelRatio || 1, 2), px = Math.round(css * dpr);
    const cv = this.nav;
    if (cv.width !== px) { cv.width = cv.height = px; cv.style.width = cv.style.height = css + 'px'; }
    const dark = document.documentElement.dataset.theme === 'dark';
    // Orca: faces 0.77 grey (light) / 0.23 (dark), hover F0A060 at half alpha; axes X red, Y green, Z blue
    drawNavCube(cv.getContext('2d'), this.navBasis(), px, {
      face: dark ? '#3b3b3b' : '#c4c4c4', faceEdge: dark ? '#565656' : '#a3a3a3', text: dark ? '#e0e0e0' : '#333333',
      hover: 'rgba(240,160,96,.55)', x: '#e5484d', y: '#2f9e5a', z: '#3e63dd',
    }, this.navHover);
  }

  bindNavCube() {
    const cv = this.nav;
    const toCube = (e) => {
      const r = cv.getBoundingClientRect(), s = r.width * NAV_SCALE;
      return [(e.clientX - r.left - r.width / 2) / s, -(e.clientY - r.top - r.height / 2) / s];
    };
    let drag = null;
    cv.addEventListener('pointermove', (e) => {
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
        if (drag.moved) {
          drag.x = e.clientX; drag.y = e.clientY;
          orbitAbout(this.viewer.camera, this.viewer.controls.target, -dx * 0.012, dy * 0.012);
          this.viewer.controls.changed();
        }
        return;
      }
      const hov = pickCube(this.navBasis(), toCube(e));
      if (String(hov) !== String(this.navHover)) { this.navHover = hov; this.viewer.render(); }
    });
    cv.addEventListener('pointerleave', () => { if (!drag) { this.navHover = null; this.viewer.render(); } });
    cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, moved: false };
      cv.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    cv.addEventListener('pointerup', (e) => {
      const d = drag; drag = null;
      if (!d || d.moved) return;
      const dir = pickCube(this.navBasis(), toCube(e));
      if (dir) this.viewer.view(dir);
    });
  }

  // ---- orientation ------------------------------------------------------------------
  async setOrientation(q, save = true) {
    this.orientation = q;
    this.measure.clear();
    this.viewer.setOrientation(q);
    this.viewer.fit();
    this.renderOverlays();
    if (!save || PUBLIC) return;
    try {
      await api(`/api/models/${encodeURIComponent(this.name)}/meta`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orientation: isIdentity(q) ? null : q }) });
      // the server drops the stale rendered thumbnails; render this revision's again
      for (const r of this.revs) if (r.thumbnail === 'rendered') r.thumbnail = null;
      this.scheduleThumbnail();
    } catch (e) { toast('Could not save the orientation: ' + escapeHtml(e.message)); }
  }

  layFlat(best) {
    const mesh = best.hit.object, src = mesh.userData.src;
    let n = null;
    const topo = src.faces ? topologyOf(src) : null;
    if (topo) {
      const f = faceInfo(src.positions, src.normals, src.index, topo, topo.triFace[best.hit.faceIndex]);
      if (f.kind !== 'plane') { toast('That face is not flat: pick a flat face to lay down', 3000); return; }
      n = new THREE.Vector3(...f.normal);
    } else n = best.hit.face.normal.clone();
    n.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)).normalize();
    this.setTool(null);
    this.setOrientation(layFaceDown(this.orientation, n.toArray()));
  }

  // ---- sharing (the LAN server) ------------------------------------------------------------
  // a revision marked public is what server.py --public serves; the list lives in the name's meta
  async togglePublic(rec) {
    const on = new Set(this.meta.public || []);
    if (on.has(rec.rev)) on.delete(rec.rev); else on.add(rec.rev);
    try {
      this.meta = await api(`/api/models/${encodeURIComponent(this.name)}/meta`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ public: on.size ? [...on] : null }) });
      const pub = new Set(this.meta.public || []);
      for (const x of this.revs) x.public = pub.has(x.rev);
      toast(pub.has(rec.rev) ? `r${rec.rev} is public: the public server shows it` : `r${rec.rev} is private again`, 4000);
      this.renderBar();
    } catch (e) { toast('Could not change sharing: ' + escapeHtml(e.message)); }
  }

  // ---- thumbnails ----------------------------------------------------------------------
  // after a revision is shown, render a fixed iso PNG and store it, unless it has one
  scheduleThumbnail() {
    const rec = this.rec;
    if (PUBLIC || this.compare || !rec || rec.thumbnail === 'rendered') return;
    clearTimeout(this.thumbTimer);
    this.thumbTimer = setTimeout(async () => {
      if (this.destroyed || this.rec !== rec || this.compare || this.busy) return;
      try {
        const blob = await this.viewer.thumbnail(256);
        if (!blob) return;
        await api(`/api/models/${encodeURIComponent(this.name)}/${rec.rev}/thumbnail`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: blob });
        rec.thumbnail = 'rendered';
        window.__thumbnailPosted = `${this.name}/${rec.rev}`;
      } catch (e) { console.warn('thumbnail', e); }
    }, 1500);
  }

  async show(r) {
    const token = (this.token = {});
    this.busy = true;
    try { await this.showInner(r, token); } finally { if (token === this.token) this.busy = false; }
  }

  async showInner(r, token) {
    try {
      const info = await api(`/api/models/${encodeURIComponent(this.name)}`);
      this.revs = info.revisions;
      this.meta = info.meta || {};
      const q = info.meta?.orientation;
      this.orientation = validOrientation(q) ? q : IDENTITY;
      this.viewer.orientation = this.orientation.slice();
    } catch (e) {
      fill($('#app'), h('p', { class: 'err' }, `${this.name}: ${e.message}`));
      return;
    }
    const recOf = (rev) => (rev === 'latest' ? this.revs[this.revs.length - 1] : this.revs.find((x) => x.rev === +rev));
    this.compare = r.a ? { a: recOf(r.a), b: recOf(r.b), mode: r.mode } : null;
    this.rec = this.compare ? this.compare.b : recOf(r.rev);
    if (!this.rec || (this.compare && !this.compare.a)) return this.stageError('no such revision');
    this.renderBar();
    const wanted = this.compare ? [this.compare.a, this.compare.b] : [this.rec];
    const progress = h('div', { class: 'loading' }, h('div', { class: 'box' },
      h('div', { class: 'lbl' }, `Loading ${wanted.map((x) => 'r' + x.rev).join(' + ')} · ${wanted.map((x) => x.filename).join(', ')}`),
      h('div', { class: 'meter' }, h('i'))));
    const showProgress = !wanted.every((x) => this.loaded?.some((m) => m.rev === x.rev));
    if (showProgress) this.stage.append(progress);
    const counts = wanted.map(() => [0, 1]);
    const onProg = (i) => (d, t) => {
      counts[i] = [d, t];
      const done = counts.reduce((s, c) => s + c[0], 0), tot = counts.reduce((s, c) => s + c[1], 0);
      $('i', progress).style.width = `${Math.round((100 * done) / Math.max(tot, 1))}%`;
      $('.lbl', progress).textContent = `Tessellating ${done} / ${tot} shapes`;
    };
    let models;
    try {
      models = await Promise.all(wanted.map((rec, i) => getModel(this.name, rec, onProg(i))));
    } catch (e) {
      progress.remove();
      return this.stageError(e.message);
    }
    progress.remove();
    if (token !== this.token) return;
    const modeChanged = (this.compare ? 'cmp' : 'single') !== (this.loadedMode && this.loadedMode !== 'single' ? 'cmp' : 'single');
    const sameSet = this.loaded && this.loaded.length === models.length && this.loaded.every((m, i) => m === models[i]) && this.loadedMode === (this.compare?.mode || 'single');
    this.loaded = models;
    for (const m of models) linkParents(m.roots);
    this.loadedMode = this.compare?.mode || 'single';
    if (!sameSet) {
      this.isolated = null;
      // start from Show all / As saved: models are cached across pages and revisions, and an
      // isolate or hide left on them would otherwise come back with no banner to undo it
      for (const m of models) this.applyShowAll(m, m.showAll ?? true);
      this.viewer.setModels(models, this.compare ? this.compare.mode : 'single');
      if (this.compare) this.computeDiff(); else this.diff = null;
      this.styleCompare();
      if (!this.framed || modeChanged) { this.viewer.fit(VIEWS.iso); this.framed = true; } else this.viewer.render();
      this.selected = null;
      this.measure.clear();
    }
    this.renderBar();   // again, now the model is loaded: its licence (from the file) goes in the bar
    this.renderTree();
    this.renderOverlays();
    this.scheduleThumbnail();
  }

  stageError(msg) { this.stage.querySelectorAll('.err').forEach((e) => e.remove()); this.stage.append(h('p', { class: 'err' }, msg)); }

  get primary() { return this.loaded?.[this.loaded.length - 1]; }

  // ---- top bar ------------------------------------------------------------------
  renderBar() {
    document.title = `${this.name} · fc-viewer`;
    const rec = this.rec;
    fill($('#crumbs'),
      h('h1', {}, this.name),
      h('span', { class: 'meta', title: fmtDate(rec.created) },
        this.compare ? `r${this.compare.a.rev} → r${this.compare.b.rev}` : `r${rec.rev} · ${rec.message || rec.filename} · ${ago(rec.created)}`),
      this.compare ? null : this.licenceBadge(describeLicence(this.primary?.license), 'licence of this model (from the file)'),
      this.compare ? null : this.commentNote(this.primary?.comment));
    const right = $('#bar-right');
    if (this.compare) {
      const opts = (sel) => this.revs.map((x) => h('option', { value: x.rev, selected: x.rev === sel.rev }, `r${x.rev}  ${x.message || x.filename}`.slice(0, 48)));
      const sa = h('select', { title: 'older (A)', onchange: () => go(`${modelHash(this.name, `${sa.value}..${sb.value}`)}?${this.compare.mode}`) }, opts(this.compare.a));
      const sb = h('select', { title: 'newer (B)', onchange: () => go(`${modelHash(this.name, `${sa.value}..${sb.value}`)}?${this.compare.mode}`) }, opts(this.compare.b));
      const mode = (m) => h('button', { class: this.compare.mode === m ? 'on' : '', onclick: () => go(`${modelHash(this.name, `${this.compare.a.rev}..${this.compare.b.rev}`)}?${m}`) }, m === 'side' ? 'Side by side' : 'Overlay');
      fill(right,
        h('div', { class: 'cmp-pick' }, h('span', { class: 'tag' }, 'A'), sa, h('span', {}, '→'), h('span', { class: 'tag' }, 'B'), sb),
        h('div', { class: 'seg' }, mode('side'), mode('overlay')),
        h('button', { class: 'btn', onclick: () => go(modelHash(this.name, this.compare.b.rev)) }, 'Done'));
    } else {
      const revs = h('div', { class: 'revs' }, this.revs.map((x) => h('button', {
        class: 'rev' + (x.rev === rec.rev ? ' on' : '') + (x.public ? ' pub' : ''),
        title: `${x.message || ''}\n${x.filename} · ${fmtDate(x.created)}${x.public ? '\npublic' : ''}`,
        onclick: () => go(modelHash(this.name, x.rev)) }, `r${x.rev}`,
        x.public ? h('span', { class: 'globe', role: 'img', 'aria-label': 'public', html: ICON.globe }) : null)));
      const prev = this.revs.filter((x) => x.rev < rec.rev).pop() || this.revs.find((x) => x.rev > rec.rev);
      const share = PUBLIC ? null : h('button', { class: 'btn' + (rec.public ? ' pub on' : ''),
        title: rec.public ? `r${rec.rev} is shared by the public server: click to make it private` : `share r${rec.rev} on the public server (server.py --public)`,
        onclick: () => this.togglePublic(rec) }, rec.public ? 'Public' : 'Share');
      fill(right, ...[revs, this.solidControl(rec), this.printControl(rec), share,
        h('button', { class: 'btn', disabled: !prev, title: prev ? `compare r${Math.min(prev.rev, rec.rev)} with r${Math.max(prev.rev, rec.rev)}` : 'only one revision',
          onclick: () => go(`${modelHash(this.name, `${Math.min(prev.rev, rec.rev)}..${Math.max(prev.rev, rec.rev)}`)}?side`) }, 'Compare')].filter(Boolean));
    }
  }

  // ---- visibility -----------------------------------------------------------------
  applyShowAll(model, all = true) {
    model.showAll = all;
    const walk = (n) => { n.hidden = all ? false : !n.ownVisible; n.children.forEach(walk); };
    model.roots.forEach(walk);
  }

  forEachModel(fn) { for (const m of this.loaded || []) fn(m); }

  setShowAll(all) {
    this.isolated = null;
    this.forEachModel((m) => this.applyShowAll(m, all));
    this.viewer.refresh();
    this.renderTree(); this.renderOverlays();
  }

  // nodes in every loaded model that match a node (same key path in compare mode)
  twins(node) {
    if (!this.diff) return [node];
    const key = this.diff.keyOf.get(node) ?? this.diff.groupKeyOf.get(node);
    if (key === undefined) return [node];
    return this.loaded.map((m) => m.byKey.get(key)).filter(Boolean);
  }

  toggleHidden(node) {
    const hidden = !node.hidden;
    for (const n of this.twins(node)) n.hidden = hidden;
    this.viewer.refresh(); this.renderTree();
  }

  isolate(node) {
    this.isolated = node;
    const twins = new Set(this.twins(node));
    this.forEachModel((m) => {
      // hide the outermost nodes that hold none of the isolated ones; show everything else
      const walk = (n, inside) => {
        const here = inside || twins.has(n);
        if (!here && !containsAny(n, twins)) { n.hidden = true; showAllUnder(n); return; }
        n.hidden = false;
        n.children.forEach((c) => walk(c, here));
      };
      m.roots.forEach((r) => walk(r, false));
    });
    this.viewer.refresh();
    this.viewer.fit(null, [...twins]);
    this.renderTree(); this.renderOverlays();
  }

  // ---- selection --------------------------------------------------------------------
  pick(node, slot, e) {
    if (!node) { this.select(null); return; }
    this.select(node, true);
  }

  select(node, reveal = false) {
    // in compare mode prefer the newer revision's twin, which is the one in the tree
    if (node && this.diff) node = this.twins(node).find((t) => this.modelOf(t) === this.primary) || node;
    this.selected = node;
    const leaves = node ? this.twins(node).flatMap(leavesOf) : [];
    this.viewer.select(leaves);
    if (reveal && node) {
      for (let p = node.parent; p; p = p.parent) this.expanded.add(p.id);
    }
    this.renderTree();
    this.renderOverlays();
    if (reveal && node) $(`.row-t[data-id="${node.id}"]`, this.side)?.scrollIntoView({ block: 'nearest' });
  }

  // ---- compare --------------------------------------------------------------------
  computeDiff() {
    const [a, b] = this.loaded;
    const keyOf = new Map(), groupKeyOf = new Map();
    for (const m of [a, b]) {
      if (!m.sigs) {
        m.sigs = new Map(); m.byKey = new Map(); m.keyOf = new Map();
        for (const { key, node } of partKeys(m.roots)) {
          node.outer.updateMatrixWorld(true);
          m.sigs.set(key, signature(node.meshes, node.inner.matrixWorld.toArray()));
          m.byKey.set(key, node); m.keyOf.set(node, key);
        }
        // groups get keys too, so hide/isolate can act on both sides
        const walk = (nodes, prefix) => {
          const seen = new Map();
          for (const n of nodes) {
            const c = (seen.get(n.label) ?? 0) + 1; seen.set(n.label, c);
            const k = (prefix ? prefix + '/' : '') + n.label + (c > 1 ? '#' + c : '');
            if (n.children.length) { m.byKey.set('group:' + k, n); m.groupKey = m.groupKey || new Map(); m.groupKey.set(n, 'group:' + k); walk(n.children, k); }
          }
        };
        walk(m.roots, '');
      }
      for (const [n, k] of m.keyOf) keyOf.set(n, k);
      for (const [n, k] of m.groupKey || []) groupKeyOf.set(n, k);
    }
    const status = diffParts(a.sigs, b.sigs);
    const counts = { changed: 0, moved: 0, added: 0, removed: 0, same: 0 };
    for (const s of status.values()) counts[s]++;
    const focus = counts[this.diff?.focus] ? this.diff.focus : null; // the status picked in the legend
    this.diff = { status, counts, keyOf, groupKeyOf, onlyChanges: this.diff?.onlyChanges ?? false, focus };
  }

  statusOf(node) { return this.diff ? this.diff.status.get(this.diff.keyOf.get(node)) : null; }

  styleCompare() {
    if (!this.diff) { this.viewer.setStyle(0, null); this.viewer.paint(); return; }
    const { onlyChanges, focus } = this.diff;
    const overlay = this.compare.mode === 'overlay';
    this.loaded.forEach((m, i) => {
      const style = new Map();
      for (const p of m.parts) {
        const st = this.statusOf(p);
        if (st) style.set(p, statusStyle(st, { overlay, older: i === 0, onlyChanges, focus }));
      }
      this.viewer.setStyle(i, style);
    });
    this.viewer.paint();
  }

  // ---- tree -----------------------------------------------------------------------------
  renderTree() {
    const m = this.primary;
    if (!m) return;
    linkParents(m.roots);
    const search = h('input', { placeholder: 'Filter parts', value: this.filter,
      oninput: (e) => { this.filter = e.target.value; this.renderTreeBody(body); } });
    const body = h('div', { class: 'tree' });
    const allShown = m.showAll;
    fill(this.side,
      h('div', { class: 'side-head' }, search),
      h('div', { class: 'side-tools' },
        h('span', { class: 'count' }, `${m.parts.length} parts`),
        h('button', { class: 'btn ghost', title: 'show every part', onclick: () => this.setShowAll(true) }, 'Show all'),
        h('button', { class: 'btn ghost' + (allShown === false ? ' on' : ''), title: 'the visibility saved in the file', onclick: () => this.setShowAll(false) }, 'As saved'),
        h('button', { class: 'btn ghost', title: 'collapse the tree', onclick: () => { this.expanded.clear(); this.renderTreeBody(body); } }, '−')),
      this.renderMissing(m),
      this.renderPartsList(m),
      body);
    this.renderTreeBody(body);
  }

  // a licence as a short link (licence.js): the model's in the bar, a part's on its card
  licenceBadge(d, title) {
    if (!d) return null;
    const cls = 'lic' + (d.open === false ? ' restricted' : '');
    const tip = `${d.name}: ${title}`; // the bar cuts a long name short
    return d.url ? h('a', { class: cls, href: d.url, target: '_blank', rel: 'noopener', title: tip }, `Licence: ${d.name}`)
      : h('span', { class: cls, title: tip }, `Licence: ${d.name}`);
  }

  // ---- print files: the 3MF from Print Preflight, beside a FreeCAD revision ------------------------------------
  printControl(rec) {
    if (!(rec.ext === 'fcstd' || (this.primary?.rev === rec.rev && this.primary.assembly) || rec.print) || (PUBLIC && !rec.print)) return null;
    const pop = h('div', { class: 'pop' });
    return h('details', { class: 'solid-ctl print-ctl', open: this.printOpen === rec.rev,
      ontoggle: (e) => { this.printOpen = e.target.open ? rec.rev : null; if (e.target.open) this.renderPrint(rec, pop); } },
    h('summary', { class: 'btn' + (rec.print ? ' on' : ''), title: rec.print ? 'the 3MF for this revision' : 'keep the 3MF from Print Preflight with this revision' }, rec.print ? '3MF' : 'Add 3MF'), pop);
  }

  renderPrint(rec, pop) {
    const p = rec.print;
    const status = h('p', { class: 'refused', hidden: true });
    const say = (t) => { status.textContent = t; status.hidden = !t; };
    const files = h('input', { type: 'file', multiple: true, accept: '.3mf,.json', hidden: true, onchange: async () => {
      const list = [...files.files], got = pickPrintFiles(list.map((f) => f.name));
      files.value = '';
      if (got.error) return say(got.error);
      say('');
      try {
        const zip = {};
        for (const f of list) if (f.name === got.tmf || got.receipts.includes(f.name)) zip[f.name] = new Uint8Array(await f.arrayBuffer());
        const body = zipSync(zip, { level: 0 });
        const send = async (q) => {
          const r = await fetch(`/api/models/${encodeURIComponent(this.name)}/${rec.rev}/print${q}`, { method: 'POST', body });
          const j = await r.json().catch(() => ({}));
          if (r.ok) { rec.print = j; this.renderBar(); return; }
          say(j.error || `HTTP ${r.status}`);
          if (j.made_from) status.append(h('br'), 'Is this revision an assembly of those parts? ', h('button', { class: 'btn', onclick: () => send('?assembly=1').catch((e) => say(e.message)) }, 'Add it'));
        };
        await send('');
      } catch (e) { say(e.message); }
    } });
    const pick = PUBLIC ? null : h('button', { class: 'btn' + (p ? '' : ' primary'), onclick: () => files.click() }, p ? 'Replace…' : 'Choose the files…');
    fill(pop, ...(p ? [
      h('p', {}, printSummary(p)),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: p.url, download: p.name }, 'Download 3MF'),
        PUBLIC ? null : h('button', { class: 'btn primary', onclick: () => this.printToSlicer(p, say) }, 'Send to slicer'), pick),
      h('p', { class: 'note' }, 'The right way up, with the reliefs, slopes and chamfers that help it print. OrcaSlicer 2.5 or newer keeps your own printer, filament and presets.'),
    ] : [
      h('p', {}, 'In FreeCAD, use Export for Printing (Print Preflight). Then choose the .3mf and the .receipt.json from the <project>-print folder. For an assembly, use Make a Plate, and choose every file in the <assembly>-plate folder.'),
      h('div', { class: 'row' }, pick),
    ]), status, files);
  }

  async printToSlicer(p, say) {
    try {
      const r = await fetch(p.url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.openInSlicer((await api(`/api/exports?filename=${encodeURIComponent(p.name)}`, { method: 'POST', body: await r.blob() })).url, p.name);
    } catch (e) { say(`Send to slicer failed: ${e.message}`); }
  }

  // ---- solid from an STL (#44): fc-convert makes a checked .FCStd + .step; refusals show their reason ----------
  solidControl(rec) {
    if (!CONVERTER || rec.ext !== 'stl') return null;
    const label = { ok: 'Solid ✓', refused: 'Solid ✗' }[rec.solid] || 'Make solid';
    const pop = h('div', { class: 'pop' });
    const box = h('details', { class: 'solid-ctl', open: this.solidOpen === rec.rev,
      ontoggle: (e) => { this.solidOpen = e.target.open ? rec.rev : null; if (e.target.open) this.renderSolid(rec, pop); } },
    h('summary', { class: 'btn' + (rec.solid === 'ok' ? ' on' : ''), title: 'make this STL into a FreeCAD solid and a STEP file' }, label), pop);
    return box;   // a details created open fires its own toggle, which renders the pop
  }

  async renderSolid(rec, pop) {
    const base = `/api/models/${encodeURIComponent(this.name)}/${rec.rev}/solid`;
    this.solids ??= new Map();   // rev -> the stored result, fetched once per page
    const key = `${this.name}/${rec.rev}`;
    let s = this.solids.get(key);
    if (!s && rec.solid) {
      fill(pop, h('p', {}, 'Loading…'));
      try { s = await api(base); this.solids.set(key, s); } catch { s = null; }
    }
    const fmt = (n) => (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2));
    if (s?.ok) {
      const dl = (ext, text) => {
        const f = s.files.find((x) => x.name.toLowerCase().endsWith(ext));
        return f ? h('a', { class: 'btn', href: f.url, download: f.name }, text) : null;
      };
      fill(pop,
        h('p', {}, `${s.solids} solid · ${s.faces} faces · ${fmt(s.volume_mm3 / 1000)} cm³`,
          s.size_mm ? ` · ${s.size_mm.map(fmt).join(' × ')} mm` : ''),
        h('div', { class: 'row' }, dl('.fcstd', 'Download FreeCAD'), dl('.step', 'Download STEP')),
        h('p', { class: 'note' }, 'Flat sides are merged into single faces; curved sides stay faceted. Units are read as mm.'));
      return;
    }
    const repair = h('input', { type: 'checkbox', checked: !!s?.options?.repair || s?.reason?.includes('repair=1') });
    const units = h('select', {},
      h('option', { value: '' }, 'mm'), h('option', { value: '1000' }, 'metres (× 1000)'), h('option', { value: '25.4' }, 'inches (× 25.4)'));
    if (s?.reason?.includes('metres')) units.value = '1000';
    const go_ = h('button', { class: 'btn primary', onclick: async () => {
      go_.disabled = true; go_.textContent = 'Converting…';
      const q = new URLSearchParams({ repair: repair.checked ? '1' : '0' });
      if (units.value) q.set('scale', units.value);
      const r = await fetch(`${base}?${q}`, { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (r.status === 201 || r.status === 200 || r.status === 422) {
        rec.solid = j.ok ? 'ok' : 'refused';
        this.solids.set(key, j);
        this.renderBar();   // the button's label changes; the pop stays open and shows the result
      } else {
        go_.disabled = false; go_.textContent = 'Make solid';
        toast(escapeHtml(`Make solid: ${j.error || `HTTP ${r.status}`}`));
      }
    } }, 'Make solid');
    fill(pop,
      s && !s.ok ? h('p', { class: 'refused' }, h('b', {}, 'Refused: '), s.reason || 'the converter refused this mesh') : null,
      h('p', {}, 'FreeCAD checks the mesh (closed, manifold, not crossing itself) and writes a .FCStd and a .step.'),
      h('label', { class: 'row' }, repair, ' Try to repair the mesh (small holes, duplicates)'),
      h('label', { class: 'row' }, 'Units in the STL: ', units),
      h('div', { class: 'row' }, go_));
  }

  // the document's Comment (a remix's credit to its parents): one line in the bar, the whole text on click
  commentNote(text) {
    if (!text) return null;
    return h('details', { class: 'doc-note' },
      h('summary', { title: `${text}\n(the file's Comment: click to keep it open)` }, h('span', { class: 'i' }, 'i'), h('span', { class: 't' }, text)),
      h('div', { class: 'pop' }, text));
  }

  // a node's licence: its own or an enclosing group's, else its model's
  licenceOf(n) {
    for (let p = n; p; p = p.parent) if (p.license) return p.license;
    return (this.modelOf(n) || this.primary)?.license ?? null;
  }

  // the parts list: the file's BOM entries, counted (explode.js); nothing when the file has none
  renderPartsList(m) {
    const list = partsList(m.roots);
    const other = partLicences(m.roots, m.license);
    if (!list.length && !other.length) return null;
    const total = list.reduce((s, r) => s + r.count, 0);
    return h('details', { class: 'bom', open: this.bomOpen ?? true, ontoggle: (e) => { this.bomOpen = e.target.open; } },
      h('summary', {}, list.length ? `Parts list · ${total} items` : 'Licences'),
      list.length ? h('table', {}, ...list.map((r) => h('tr', {}, h('td', { class: 'q' }, `${r.count} ×`), h('td', {}, r.name)))) : null,
      other.length ? h('div', { class: 'other-lic' }, 'Under their own terms:',
        ...other.map((o) => h('div', {}, `${o.labels.join(', ')}: `, this.licenceBadge(describeLicence(o.licence), 'this part\'s own licence')))) : null);
  }

  // the links that aren't drawn, because the file they point into isn't in this revision
  renderMissing(m) {
    if (!m.missing?.length) return null;
    const files = [...new Set(m.missing.map((x) => x.file.split(/[\\/]/).pop()))];
    const n = m.missing.length;
    return h('div', { class: 'missing', title: [...new Set(m.missing.map((x) => `${x.label}: ${x.file}`))].join('\n') },
      `${n} linked part${n === 1 ? ' is' : 's are'} not shown. This revision doesn't have ${files.length === 1 ? 'the file' : 'the files'} ${files.join(', ')}.`,
      PUBLIC ? null : h('div', {}, 'Push the assembly with ', h('code', {}, 'tools/push.py'), ': it sends the linked files too.'));
  }

  renderTreeBody(body) {
    const m = this.primary;
    const f = this.filter.trim().toLowerCase();
    const rows = [];
    const matches = (n) => !f || n.label.toLowerCase().includes(f) || n.children.some(matches);
    if (!this.expandedInit) {
      this.expandedInit = true;
      // open the first two levels
      for (const r of m.roots) { this.expanded.add(r.id); for (const c of r.children) if (m.roots.length === 1) this.expanded.add(c.id); }
    }
    const walk = (n, depth, parentHidden) => {
      if (!matches(n)) return;
      const open = f ? true : this.expanded.has(n.id);
      const isGroup = n.children.length > 0;
      const off = n.hidden || parentHidden;
      const st = this.statusOf(n);
      const row = h('div', {
        class: `row-t${isGroup ? ' group' : ''}${this.selected === n ? ' sel' : ''}${off ? ' off' : ''}`,
        'data-id': n.id, style: `padding-left:${6 + depth * 14}px`, title: n.label,
        onclick: () => this.select(this.selected === n ? null : n),
        ondblclick: () => this.isolate(n),
      },
      h('span', { class: 'chev' + (open && isGroup ? ' open' : ''), onclick: (e) => {
        e.stopPropagation(); if (!isGroup) return;
        if (this.expanded.has(n.id)) this.expanded.delete(n.id); else this.expanded.add(n.id);
        this.renderTreeBody(body);
      } }, isGroup ? '▶' : ''),
      st ? statusMark(st, named(st)) : null,
      h('span', { class: 'lbl' }, n.label || '(unnamed)'),
      isGroup ? h('span', { class: 'n' }, leavesOf(n).length) : null,
      h('button', { class: 'ic', title: 'isolate (double-click the row)', html: ICON.iso, onclick: (e) => { e.stopPropagation(); this.isolate(n); } }),
      h('button', { class: 'ic' + (n.hidden ? ' keep' : ''), title: n.hidden ? 'show' : 'hide', html: n.hidden ? ICON.eyeOff : ICON.eye,
        onclick: (e) => { e.stopPropagation(); this.toggleHidden(n); } }));
      rows.push(row);
      if (isGroup && open) for (const c of n.children) walk(c, depth + 1, off);
    };
    for (const r of m.roots) walk(r, 0, false);
    // parts only in the older revision
    if (this.diff) {
      const removed = [...this.diff.status].filter(([, s]) => s === 'removed').map(([k]) => this.loaded[0].byKey.get(k));
      if (removed.length) {
        rows.push(h('div', { class: 'section-lbl' }, `Removed since r${this.compare.a.rev}`));
        for (const n of removed) if (matches(n)) rows.push(h('div', { class: 'row-t' + (this.selected === n ? ' sel' : ''), style: 'padding-left:24px', title: this.diff.keyOf.get(n),
          onclick: () => this.select(this.selected === n ? null : n) },
          statusMark('removed', named('removed')), h('span', { class: 'lbl' }, n.label)));
      }
    }
    fill(body, ...rows);
  }

  // ---- overlays: toolbar, selection card, banners, legend ---------------------------------
  renderOverlays() {
    const v = this.viewer;
    const els = [];
    if (this.compare?.mode === 'side') {
      els.push(h('div', { class: 'divider' }),
        h('div', { class: 'slot-lbl', style: 'left:12px' }, `A · r${this.compare.a.rev} · ${this.compare.a.message || this.compare.a.filename}`),
        h('div', { class: 'slot-lbl', style: 'left:calc(50% + 12px)' }, `B · r${this.compare.b.rev} · ${this.compare.b.message || this.compare.b.filename}`));
    }
    if (this.isolated) {
      els.push(h('div', { class: 'banner' }, h('span', {}, `Isolated: ${this.isolated.label}`),
        h('button', { class: 'btn', onclick: () => this.setShowAll(this.primary.showAll !== false) }, 'Show all')));
    }
    const right = h('div', { class: 'stack-right', style: this.compare?.mode === 'side' ? 'top:46px' : '' });
    if (this.diff) {
      const c = this.diff.counts;
      right.append(h('div', { class: 'legend' },
        ...STATUS_ORDER.map((s) => h('button', { class: 'li', disabled: !c[s], 'aria-pressed': String(this.diff.focus === s),
          title: this.diff.focus === s ? 'show every part solid again' : `fade every part that is not ${s}`,
          onclick: () => { this.diff.focus = this.diff.focus === s ? null : s; this.styleCompare(); this.renderOverlays(); } },
        statusMark(s, { 'aria-hidden': 'true' }), s, h('span', { class: 'num' }, c[s]))),
        h('label', {}, h('input', { type: 'checkbox', checked: this.diff.onlyChanges, onchange: (e) => { this.diff.onlyChanges = e.target.checked; this.styleCompare(); } }), 'ghost unchanged')));
    }
    if (this.tool === 'measure') right.append(this.measurePanel());
    if (right.childElementCount) els.push(right);
    if (this.tool === 'pivot' || this.tool === 'layflat') {
      els.push(h('div', { class: 'banner hint' }, h('span', {}, this.tool === 'pivot' ? 'Click the model to set the orbit pivot (or Alt+click any time)' : 'Click a flat face: the model turns so that face lies on the bed (−Z)'),
        h('button', { class: 'btn', onclick: () => this.setTool(null) }, 'Cancel')));
    }
    // toolbars: views and tools below, cut / explode / orient above
    const sec = v.section;
    const secBtn = (ax) => h('button', { class: sec?.axis === ax ? 'on' : '', onclick: () => { v.setSection(ax ? { axis: ax, t: sec?.t ?? 0.5, flip: sec?.flip ?? false } : null); this.renderOverlays(); } }, ax ? ax.toUpperCase() : 'off');
    const viewKey = Object.fromEntries(Object.entries(KEYS).map(([k, n]) => [n, k]));
    const views = ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'];
    const rot = (axis, sign) => h('button', { title: `turn the model ${sign > 0 ? '+' : '−'}90° about ${axis.toUpperCase()} (saved for this document)`,
      onclick: () => this.setOrientation(rotate90(this.orientation, axis, sign)) }, `${axis.toUpperCase()}${sign > 0 ? '+' : '−'}`);
    const locked = v.controls.pivotLocked;
    els.push(h('div', { class: 'toolbars' },
      h('div', { class: 'toolbar sub' },
        h('div', { class: 'grp' }, 'section', h('div', { class: 'seg' }, secBtn(null), secBtn('x'), secBtn('y'), secBtn('z')),
          sec ? h('input', { type: 'range', min: 0, max: 1, step: 0.002, value: sec.t, oninput: (e) => v.setSection({ ...v.section, t: +e.target.value }) }) : null,
          sec ? h('button', { class: 'btn ghost', title: 'flip the side that is cut away', onclick: () => { v.setSection({ ...v.section, flip: !v.section.flip }); } }, '⇄') : null),
        h('span', { class: 'sep' }),
        h('div', { class: 'grp' }, 'explode', h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: v.explode, oninput: (e) => v.setExplode(+e.target.value) })),
        PUBLIC ? null : h('span', { class: 'sep' }),
        PUBLIC ? null : h('div', { class: 'grp' }, 'orient', h('div', { class: 'seg' }, rot('x', 1), rot('x', -1), rot('y', 1), rot('y', -1), rot('z', 1), rot('z', -1)),
          h('button', { class: 'btn ghost' + (this.tool === 'layflat' ? ' on' : ''), title: 'pick a flat face to lay on the bed', onclick: () => this.setTool('layflat') }, 'Lay flat'),
          isIdentity(this.orientation) ? null : h('button', { class: 'btn ghost', title: 'back to the orientation in the file', onclick: () => this.setOrientation(IDENTITY) }, 'Reset'))),
      h('div', { class: 'toolbar' },
        h('div', { class: 'grp' },
          h('button', { class: 'btn ghost', title: 'fit to view (F)', onclick: () => v.fit(null, this.isolated ? this.twins(this.isolated) : null) }, 'Fit'),
          h('div', { class: 'seg views' }, views.map((n) => h('button', { title: `${n} view (${viewKey[n]})`, onclick: () => v.view(n) }, n)))),
        h('span', { class: 'sep' }),
        h('div', { class: 'grp' },
          h('button', { class: 'btn ghost' + (this.tool === 'pivot' ? ' on' : ''), title: 'set the orbit pivot: click here, then on the model (or Alt+click, or P)', onclick: () => this.setTool('pivot') }, 'Pivot'),
          locked ? h('button', { class: 'btn ghost', title: 'orbit about the centre of the model again', onclick: () => { v.setPivot(null); this.renderOverlays(); } }, 'Reset pivot') : null,
          h('button', { class: 'btn ghost' + (this.tool === 'measure' ? ' on' : ''), title: 'measure (M); Esc clears', onclick: () => this.setTool('measure') }, 'Measure')),
        h('span', { class: 'sep' }),
        h('label', { class: 'grp chk' }, h('input', { type: 'checkbox', checked: v.edges, onchange: (e) => v.setEdges(e.target.checked) }), 'edges'))));
    // selection card
    const n = this.selected;
    if (n) {
      const path = [];
      for (let p = n.parent; p; p = p.parent) path.unshift(p.label);
      const leaves = this.twins(n).flatMap(leavesOf);
      const tris = leavesOf(n).reduce((s, p) => s + p.meshes.reduce((t, m) => t + (m.index ? m.index.length : m.positions.length / 3) / 3, 0), 0);
      const st = this.statusOf(n);
      const model = this.modelOf(n);
      els.push(h('div', { class: 'card' },
        h('div', { class: 'k' }, n.children.length ? `group · ${leavesOf(n).length} parts` : 'part', st ? ` · ${st}` : '', model && this.compare ? ` · r${model.rev}` : ''),
        h('h3', {}, n.label),
        h('div', { class: 'path' }, path.join(' / ') || '—', ` · ${tris.toLocaleString()} triangles shown`),
        this.licenceBadge(describeLicence(this.licenceOf(n)), 'the licence this part is under'),
        h('div', { class: 'acts' },
          h('button', { class: 'btn', onclick: () => this.isolate(n) }, 'Isolate'),
          h('button', { class: 'btn', onclick: () => this.toggleHidden(n) }, n.hidden ? 'Show' : 'Hide'),
          h('button', { class: 'btn', onclick: () => v.fit(null, leaves) }, 'Zoom'),
          PUBLIC ? null : h('button', { class: 'btn primary', onclick: () => this.sendToSlicer(n, true) }, 'Send to slicer'),
          h('button', { class: 'btn', onclick: () => this.sendToSlicer(n, false) }, 'Download STL')),
        h('div', { class: 'note' }, 'Exports re-tessellate at 0.01 mm / 0.1 rad, in the part\'s own frame.')));
    }
    fill(this.overlays, ...els);
  }

  measurePanel() {
    const m = this.measure;
    const mode = (k, label) => h('button', { class: m.mode === k ? 'on' : '', onclick: () => m.setMode(k) }, label);
    const hint = m.mode === 'distance'
      ? (m.pending ? 'Click the second point' : 'Click two points (snaps to vertices and hole centres)')
      : 'Click an edge for its length, a circular edge or a cylinder for Ø';
    return h('div', { class: 'mpanel' },
      h('div', { class: 'mhead' }, h('span', { class: 'k' }, 'Measure'), h('div', { class: 'seg' }, mode('edge', 'Edge / Ø'), mode('distance', 'Distance'))),
      h('div', { class: 'mhint' }, hint),
      m.results.length ? h('ol', { class: 'mlist' }, m.results.map((r, i) => {
        const t = MeasureTool.text(r);
        return h('li', {}, h('div', { class: 'mmain' }, h('b', {}, `${i + 1}`), ' ', t.main,
          h('button', { class: 'ic', title: 'remove', onclick: () => { m.results.splice(i, 1); m.redraw(); this.renderOverlays(); } }, '×')),
        h('div', { class: 'msub' }, t.sub), h('div', { class: 'msub' }, r.title));
      })) : null,
      h('div', { class: 'mfoot' }, h('button', { class: 'btn ghost', onclick: () => m.clear(), disabled: !m.results.length && !m.pending }, 'Clear (Esc)'),
        h('button', { class: 'btn ghost', onclick: () => this.setTool(null) }, 'Done')));
  }

  modelOf(node) {
    let r = node; while (r.parent) r = r.parent;
    return this.loaded.find((m) => m.roots.includes(r));
  }

  // ---- send to slicer --------------------------------------------------------------------
  async exportStl(node) {
    const model = this.modelOf(node);
    const leaves = leavesOf(node);
    const meshesOut = [];
    // frame: a single part in its own frame; a group relative to the group
    node.outer.updateMatrixWorld(true);
    // A link can scale its target. The scale belongs to the part you print, so the frame leaves it out.
    const scale = new THREE.Vector3().setFromMatrixScale(node.inner.matrixWorld);
    const isScaled = scale.toArray().some((v) => Math.abs(v - 1) > 1e-6);
    const frame = node.inner.matrixWorld.clone();
    if (isScaled) frame.scale(new THREE.Vector3(1 / scale.x, 1 / scale.y, 1 / scale.z));
    const groupInv = frame.invert();
    const oriented = !isIdentity(this.orientation);
    for (const p of leaves) {
      const ms = await exportMeshes(p, EXPORT_TESSELLATION);
      let mat;
      if (oriented) {
        // reoriented document: export as displayed, so "down" is the chosen face
        mat = p.inner.matrixWorld.clone();
      } else if (leaves.length === 1 && p === node) {
        mat = p.partFrame ? new p.inner.matrix.constructor().fromArray(p.partFrame).invert() : null;
        if (isScaled) mat = new THREE.Matrix4().makeScale(scale.x, scale.y, scale.z).multiply(mat ?? new THREE.Matrix4());
      } else {
        // undo the explode offsets: use the resting world matrix of each part relative to the group
        mat = groupInv.clone().multiply(p.inner.matrixWorld);
        if (p.partFrame === undefined) { /* STEP: meshes already in world coordinates */ }
      }
      meshesOut.push({ meshes: ms, matrix: mat ? mat.toArray() : null });
    }
    // centre on the bed: shift so the bounding box sits at the origin
    const flat = [];
    let tris = 0;
    for (const { meshes, matrix } of meshesOut) for (const m of meshes) { flat.push({ ...m, matrix }); tris += (m.index ? m.index.length : m.positions.length / 3) / 3; }
    const merged = mergeTransformed(flat);
    const buf = toBinaryStl([merged]);
    const filename = exportFilename(this.name, model.rev, node.label);
    return { buf, filename, tris };
  }

  openInSlicer(url, what) {
    const link = slicerUrl(url);
    window.__lastSlicerLink = link;
    toast(`Opening OrcaSlicer with ${escapeHtml(what)}. Nothing happened? <a href="${url}" download>Download it</a> and use File → Import.`, 15000);
    if (!window.__noSlicerLaunch) location.href = link;
  }

  async sendToSlicer(node, toSlicer) {
    const wasExploded = this.viewer.explode;
    if (wasExploded) this.viewer.setExplode(0);
    toast('Tessellating for print…', 0);
    try {
      const { buf, filename, tris } = await this.exportStl(node);
      if (wasExploded) this.viewer.setExplode(wasExploded);
      if (!toSlicer) {
        const a = h('a', { href: URL.createObjectURL(new Blob([buf], { type: 'model/stl' })), download: filename });
        document.body.append(a); a.click(); a.remove();
        toast(`Downloaded ${filename} · ${tris.toLocaleString()} triangles`);
        return;
      }
      const r = await api(`/api/exports?filename=${encodeURIComponent(filename)}`, { method: 'POST', body: buf });
      this.openInSlicer(r.url, `${filename} (${tris.toLocaleString()} triangles)`);
    } catch (e) {
      if (wasExploded) this.viewer.setExplode(wasExploded);
      toast('Export failed: ' + e.message);
    }
  }
}

// ---- helpers ------------------------------------------------------------------------------
function linkParents(roots) {
  const walk = (n, p) => { n.parent = p; n.children.forEach((c) => walk(c, n)); };
  roots.forEach((r) => walk(r, null));
}

function leavesOf(n) {
  if (!n.children.length) return n.kind === 'part' ? [n] : [];
  return n.children.flatMap(leavesOf);
}

function showAllUnder(n) { for (const c of n.children) { c.hidden = false; showAllUnder(c); } }

function containsAny(n, set) {
  return n.children.some((c) => set.has(c) || containsAny(c, set));
}

// apply each mesh's matrix and merge into one {positions, index}; then move the
// bounding box to sit centred on the origin with its bottom at z = 0
function mergeTransformed(list) {
  let nv = 0, ni = 0;
  for (const m of list) { nv += m.positions.length; ni += m.index ? m.index.length : m.positions.length / 3; }
  const positions = new Float32Array(nv), index = new Uint32Array(ni);
  let vo = 0, io = 0;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of list) {
    const e = m.matrix, p = m.positions, base = vo / 3;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      const v = e ? [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]] : [x, y, z];
      for (let k = 0; k < 3; k++) { positions[vo + k] = v[k]; if (v[k] < min[k]) min[k] = v[k]; if (v[k] > max[k]) max[k] = v[k]; }
      vo += 3;
    }
    if (m.index) for (let i = 0; i < m.index.length; i++) index[io++] = m.index[i] + base;
    else for (let i = 0; i < p.length / 3; i++) index[io++] = base + i;
  }
  const shift = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
  for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) positions[i + k] += shift[k];
  return { positions, index };
}

// the running version beside the name, linked to its release notes (the public mode sends none)
function showVersion(v) {
  if (!/^\d+\.\d+\.\d+$/.test(v || '')) return;
  const el = $('#ver');
  el.textContent = 'v' + v;
  el.href = `https://github.com/dvystrcil/fc-viewer/releases/tag/v${v}`;
  el.title = `fc-viewer ${v}: release notes`;
  el.hidden = false;
}

// start (after every class above is defined)
(async () => {
  try {
    const cfg = await api('/api/config');
    PUBLIC = cfg.mode === 'public';
    CONVERTER = !!cfg.converter && !PUBLIC;
    showVersion(cfg.version);
  } catch { /* an older server: private, no converter */ }
  document.body.classList.toggle('public', PUBLIC);
  applyTheme();
  loadServerThemes();   // the public server offers the LAN's imported themes, read-only
  window.addEventListener('hashchange', route);
  route();
})();
