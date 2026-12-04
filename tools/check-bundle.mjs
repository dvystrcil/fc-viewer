// Headless check of bundles (a .zip revision of several model files) on a running server:
//   node tools/check-bundle.mjs http://127.0.0.1:8642
// Pushes "bundle-check" r1 = examples/demo-assembly-r2.FCStd alone, and r2 = a bundle of that same
// file (no label) plus examples/demo-assembly-r1.step under the label "STEP copy". Checks that r2
// draws both in one tree, and that r1 -> r2 compares the FCStd's parts as the same and the STEP's
// as added (the unlabelled file keeps its own part paths). Point it at a scratch store.
import { chromium } from 'playwright-core';
import { zipSync, strToU8 } from 'fflate';
import fs from 'node:fs';
import path from 'node:path';

const [,, base = 'http://127.0.0.1:8642'] = process.argv;
const ex = (f) => new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, '..', 'examples', f)));
const NAME = 'bundle-check';
const push = async (filename, body) => {
  const r = await fetch(`${base}/api/models/${NAME}?filename=${filename}&message=${filename}`, { method: 'POST', body });
  if (r.status >= 300) throw new Error(`push ${filename}: HTTP ${r.status} ${await r.text()}`);
  return r.json();
};
const r1 = await push('demo-assembly-r2.FCStd', ex('demo-assembly-r2.FCStd'));
const zip = zipSync({
  'bundle.json': strToU8(JSON.stringify({ files: [{ file: 'demo-assembly-r2.FCStd' }, { file: 'demo-assembly-r1.step', label: 'STEP copy' }] })),
  'demo-assembly-r2.FCStd': [ex('demo-assembly-r2.FCStd'), { level: 0 }],
  'demo-assembly-r1.step': ex('demo-assembly-r1.step'),
});
const r2 = await push('demo.zip', zip);

const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
page.on('pageerror', (e) => { console.error('[pageerror]', e.message); process.exitCode = 1; });
let failures = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? '  ' + detail : ''}`); if (!ok) failures++; };
async function open(hash) {
  await page.goto(base + '/#/');
  await page.goto(base + '/' + hash);
  for (let i = 0; i < 600; i++) {
    if (await page.evaluate(() => !!(window.__viewer?.loaded && !window.__viewer.busy && !document.querySelector('.loading')))) break;
    if (await page.locator('.err').count()) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(500);
}
const info = () => page.evaluate(() => {
  const m = window.__viewer.primary;
  const count = (ns) => ns.reduce((a, n) => a + (n.kind === 'part' ? 1 : 0) + count(n.children), 0);
  return { roots: m.roots.map((n) => n.label), parts: count(m.roots), loaded: !!window.__viewer.loaded };
});

check(r1.rev === 1 && r2.rev === 2 && r2.ext === 'zip', 'pushed r1 (FCStd) and r2 (bundle)', `r2 ext ${r2.ext}`);
await open(`#/m/${NAME}/1`);
const one = await info();
await open(`#/m/${NAME}/2`);
const two = await info();
check(two.loaded && !(await page.locator('.err').count()), 'the bundle loads');
check(JSON.stringify(two.roots) === JSON.stringify([...one.roots, 'STEP copy']),
  "its tree: the FCStd's own roots, then the labelled STEP", JSON.stringify(two.roots));
check(two.parts > one.parts, 'it has the STEP parts too', `${one.parts} -> ${two.parts}`);
await open(`#/m/${NAME}/1..2?overlay`);
const c = await page.evaluate(() => window.__viewer.diff?.counts);
check(c && c.same === one.parts && c.added === two.parts - one.parts && !c.removed && !c.changed && !c.moved,
  'r1 -> r2: the FCStd parts the same, the STEP parts added', JSON.stringify(c));
await browser.close();
console.log(failures ? `check-bundle: ${failures} FAILED` : 'check-bundle: OK');
process.exitCode = failures ? 1 : process.exitCode;
