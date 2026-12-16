// End-to-end check of Make solid (#44), in a headless browser against a running fc-viewer with
// FC_VIEWER_CONVERTER_URL set to a running fc-convert:
//   1. push an STL as a new name (the API, like an upload)
//   2. open its page, open the Solid control, tick nothing, click Make solid, wait for the result
//   3. read the report line, then fetch both download links and save them
//   4. a second STL with a hole: Make solid shows "Refused", ticking repair and trying again makes the solid
// Check the saved files in FreeCAD afterwards (tools/check_solid_fc.py: one valid solid each).
//   node tools/check-solid.mjs http://127.0.0.1:8642 <out dir> [shot.png]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const [,, base, outDir, shotPath] = process.argv;
if (!base || !outDir) { console.error('usage: node tools/check-solid.mjs <fc-viewer url> <out dir> [shot.png]'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

// a 20 x 10 x 5 box as a binary STL; drop = leave out that many triangles (an open mesh)
function boxStl(drop = 0) {
  const p = [];
  for (const z of [0, 5]) for (const y of [0, 10]) for (const x of [0, 20]) p.push([x, y, z]);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  let tris = quads.flatMap(([a, b, c, d]) => [[p[a], p[b], p[c]], [p[a], p[c], p[d]]]);
  tris = tris.slice(0, tris.length - drop);
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write('check-solid', 0);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => t.forEach((v, j) => v.forEach((c, k) => buf.writeFloatLE(c, 84 + i * 50 + 12 + j * 12 + k * 4))));
  return buf;
}

async function push(name, filename, data) {
  const r = await fetch(`${base}/api/models/${encodeURIComponent(name)}?filename=${filename}&message=check-solid`, { method: 'POST', body: data });
  if (!r.ok) throw new Error(`push ${name}: HTTP ${r.status}`);
  return (await r.json()).rev;
}

const stamp = Date.now().toString(36);
const good = `check-solid-${stamp}`, open = `check-solid-open-${stamp}`;
const goodRev = await push(good, 'check-box.stl', boxStl());
const openRev = await push(open, 'check-open.stl', boxStl(1));

const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, acceptDownloads: true })).newPage();
page.on('pageerror', (e) => console.error('[pageerror]', e.message));
let failed = false;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failed = true; };

async function openPage(name, rev) {
  await page.goto(`${base}/#/m/${encodeURIComponent(name)}/${rev}`);
  await page.waitForFunction(() => window.__viewer?.loaded && !window.__viewer.busy && !document.querySelector('.loading'), null, { timeout: 120000 });
}
async function makeSolid() {
  await page.click('.solid-ctl summary');
  await page.click('.solid-ctl .pop button:has-text("Make solid")');
  await page.waitForFunction(() => /Download|Refused/.test(document.querySelector('.solid-ctl .pop')?.textContent || ''), null, { timeout: 420000 });
}

// 1-3: the closed box
await openPage(good, goodRev);
const label0 = await page.textContent('.solid-ctl summary');
check(label0.trim() === 'Make solid', `button before: "${label0.trim()}"`);
await makeSolid();
const report = (await page.textContent('.solid-ctl .pop p')).trim();
check(/1 solid · 6 faces · 1\.00 cm³ · 20\.0 × 10\.0 × 5\.00 mm/.test(report), `report line: "${report}"`);
check((await page.textContent('.solid-ctl summary')).includes('✓'), 'button shows the solid');
for (const [text, ext] of [['Download FreeCAD', '.FCStd'], ['Download STEP', '.step']]) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`.solid-ctl .pop a:has-text("${text}")`)]);
  const to = path.join(outDir, `check-box${ext}`);
  await dl.saveAs(to);
  const head = fs.readFileSync(to).subarray(0, 12).toString('latin1');
  check(dl.suggestedFilename() === `check-box${ext}` && (ext === '.step' ? head.startsWith('ISO-10303-21') : head.startsWith('PK')),
    `${text}: ${dl.suggestedFilename()}, ${fs.statSync(to).size} bytes`);
}
if (shotPath) await page.screenshot({ path: shotPath });

// 4: the open box: refused, then repaired
await openPage(open, openRev);
await makeSolid();
const refused = (await page.textContent('.solid-ctl .pop')).trim();
check(/Refused: not closed/.test(refused) && refused.includes('repair=1'), `open box refused: "${refused.slice(0, 90)}..."`);
check((await page.textContent('.solid-ctl summary')).includes('✗'), 'button shows the refusal');
check(await page.isChecked('.solid-ctl .pop input[type=checkbox]'), 'repair is ticked for the retry (the reason asks for it)');
await page.click('.solid-ctl .pop button:has-text("Make solid")');
await page.waitForFunction(() => /Download/.test(document.querySelector('.solid-ctl .pop')?.textContent || ''), null, { timeout: 420000 });
const repaired = (await page.textContent('.solid-ctl .pop p')).trim();
check(/1 solid · \d+ faces · 1\.00 cm³/.test(repaired), `repaired: "${repaired}"`);
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.solid-ctl .pop a:has-text("Download STEP")')]);
await dl.saveAs(path.join(outDir, 'check-open-repaired.step'));

await browser.close();
console.log(failed ? 'CHECK-SOLID FAILED' : `CHECK-SOLID-OK (names ${good}, ${open}; files in ${outDir})`);
process.exit(failed ? 1 : 0);
