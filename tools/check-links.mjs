// Headless check of App::Link copies on a running server:
//   node tools/check-links.mjs http://127.0.0.1:8642
// Builds "links-check" from examples/demo-assembly-r2.FCStd plus one App::Link to its Pin, 50 mm along X, written
// the way FreeCAD 1.x writes a link within the same file (<XLink file="" name="Pin"/>), and checks the page draws
// the copy (its meshes loaded) beside the original. Before the fix every such link was dropped (vt350#383: one foot
// of four, half the filament unit). Point it at a scratch store.
import { chromium } from 'playwright-core';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import fs from 'node:fs';
import path from 'node:path';

const [,, base = 'http://127.0.0.1:8642'] = process.argv;
const files = unzipSync(new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, '..', 'examples', 'demo-assembly-r2.FCStd'))));
let doc = strFromU8(files['Document.xml']);
const swap = (re, f) => { const before = doc; doc = doc.replace(re, f); if (doc === before) throw new Error(`no match for ${re}`); };
swap(/<Objects Count="(\d+)"/, (_, n) => `<Objects Count="${+n + 1}"`);
swap(/<ObjectData Count="(\d+)"/, (_, n) => `<ObjectData Count="${+n + 1}"`);
swap(/(<Objects Count="\d+"[^>]*>)/, `$1\n<Object type="App::Link" name="PinCopy" id="9999"/>`);
swap(/(<ObjectData Count="\d+"[^>]*>)/, `$1\n<Object name="PinCopy"><Properties Count="3">
<Property name="Label" type="App::PropertyString"><String value="Pin copy"/></Property>
<Property name="Placement" type="App::PropertyPlacement"><PropertyPlacement Px="50" Py="0" Pz="0" Q0="0" Q1="0" Q2="0" Q3="1" A="0" Ox="0" Oy="0" Oz="1"/></Property>
<Property name="LinkedObject" type="App::PropertyXLink"><XLink file="" stamp="" name="Pin"/></Property>
</Properties></Object>`);
// into the Assembly's group, after the Pin
swap(/(<Object name="Assembly"[^>]*>[\s\S]*?<LinkList count=")(\d+)("[^>]*>[\s\S]*?<Link value="Pin"\/>)/, (_, a, n, b) => `${a}${+n + 1}${b}\n<Link value="PinCopy"/>`);
files['Document.xml'] = strToU8(doc);
const body = zipSync(files);
const r = await fetch(`${base}/api/models/links-check?filename=links-check.FCStd&message=XLink`, { method: 'POST', body });
if (r.status >= 300) throw new Error(`push: HTTP ${r.status}`);
const rev = (await r.json()).rev;

const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
page.on('pageerror', (e) => { console.error('[pageerror]', e.message); process.exitCode = 1; });
let failures = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? '  ' + detail : ''}`); if (!ok) failures++; };
await page.goto(base + '/#/');
await page.goto(`${base}/#/m/links-check/${rev}`);
for (let i = 0; i < 600; i++) {
  if (await page.evaluate(() => !!(window.__viewer?.loaded && !window.__viewer.busy && !document.querySelector('.loading')))) break;
  if (await page.locator('.err').count()) break;
  await page.waitForTimeout(500);
}
const got = await page.evaluate(() => {
  const out = {};
  const walk = (n) => { if (n.label === 'Pin' || n.label === 'Pin copy') out[n.label] = { meshes: n.meshes?.length ?? 0, kids: n.children.length, x: n.matrix ? n.matrix[12] : null }; n.children.forEach(walk); };
  window.__viewer.primary.roots.forEach(walk);
  return out;
});
check(got.Pin && got.Pin.meshes > 0, 'the Pin draws', JSON.stringify(got.Pin));
const copy = got['Pin copy'];
check(copy && copy.kids === 1, 'the App::Link (XLink) copy is in the tree', JSON.stringify(copy));
check(copy && copy.x === 50, 'placed by the link: 50 mm along X', JSON.stringify(copy));
const copyMeshes = await page.evaluate(() => {
  let m = 0; const walk = (n, inCopy) => { const c = inCopy || n.label === 'Pin copy'; if (c && n.kind === 'part') m += n.meshes.length; n.children.forEach((k) => walk(k, c)); };
  window.__viewer.primary.roots.forEach((r) => walk(r, false)); return m;
});
check(copyMeshes > 0, "the copy's geometry loaded (shared with the Pin's)", `${copyMeshes} meshes`);
await browser.close();
console.log(failures ? `check-links: ${failures} FAILED` : 'check-links: OK');
process.exitCode = failures ? 1 : process.exitCode;
