// Headless check of linked assemblies on a running server:
//   node tools/check-linked.mjs http://127.0.0.1:8642 [shot prefix]
// Pushes test/fixtures/linked (FreeCAD's own files) with tools/push.py, and checks that the page draws every link where
// FreeCAD puts it (truth.json), prints a scaled link at its scaled size, compares two revisions part by part, and names the
// files that are missing when the assembly is pushed on its own. Point it at a scratch store.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [,, base = 'http://127.0.0.1:8642', shots] = process.argv;
const root = path.join(import.meta.dirname, '..'), fixtures = path.join(root, 'test', 'fixtures', 'linked');
const truth = JSON.parse(fs.readFileSync(path.join(fixtures, 'truth.json')));
let failures = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? '  ' + detail : ''}`); if (!ok) failures++; };
const push = (name, file) => execFileSync('python3', [path.join(root, 'tools', 'push.py'), name, file, '--url', base], { encoding: 'utf8' });

// r2 of the stand: the same, with the bracket's file in the place of the leg's (another body with the same object name)
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'check-linked-'));
fs.cpSync(fixtures, work, { recursive: true });
push('linked-stand', path.join(work, 'stand', 'stand.FCStd'));
fs.copyFileSync(path.join(work, 'parts', 'bracket.FCStd'), path.join(work, 'parts', 'leg.FCStd'));
push('linked-stand', path.join(work, 'stand', 'stand.FCStd'));
push('linked-asm', path.join(fixtures, 'stand', 'asm.FCStd'));
fs.rmSync(work, { recursive: true });
const alone = await fetch(`${base}/api/models/linked-alone?filename=stand.FCStd`, { method: 'POST', body: fs.readFileSync(path.join(fixtures, 'stand', 'stand.FCStd')) });
check(alone.ok, 'pushed');

const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
page.on('pageerror', (e) => { console.error('[pageerror]', e.message); failures++; });
async function open(hash) {
  await page.goto(`${base}/#/`);
  await page.goto(`${base}/#/m/${hash}`);
  await page.waitForFunction(() => document.querySelector('.err') || (window.__viewer?.loaded && !window.__viewer.busy && !document.querySelector('.loading')), null, { timeout: 60000 });
  const err = await page.locator('.err').allTextContents();
  check(!err.length, `${hash} loads`, err.join());
}

for (const [name, file] of [['linked-stand', 'stand/stand.FCStd'], ['linked-asm', 'stand/asm.FCStd']]) {
  await open(`${name}/1`);
  const got = await page.evaluate(() => Object.fromEntries(window.__viewer.primary.roots[0].children.map((n) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    n.outer.updateWorldMatrix(true, true);
    const walk = (k) => {
      const e = k.inner.matrixWorld.elements;
      for (const m of k.meshes) for (let i = 0; i < m.positions.length; i += 3) for (let r = 0; r < 3; r++) {
        const v = e[r] * m.positions[i] + e[4 + r] * m.positions[i + 1] + e[8 + r] * m.positions[i + 2] + e[12 + r];
        b[r] = Math.min(b[r], v); b[3 + r] = Math.max(b[3 + r], v);
      }
      k.children.forEach(walk);
    };
    walk(n);
    return [n.label, b];
  })));
  for (const [label, want] of Object.entries(truth[file])) {
    check(got[label]?.every((v, i) => Math.abs(v - want.box[i]) < 1e-2), `${file}: "${label}" is where FreeCAD puts it`);
  }
  check(!(await page.locator('.missing').count()), `${file}: nothing is missing`);
  if (shots) await page.screenshot({ path: `${shots}-${name}.png` });
}

await open('linked-stand/1');
const sizes = await page.evaluate(async () => {
  const v = window.__viewer, link = v.primary.roots[0].children.find((n) => n.label === 'Twice the size');
  const size = async (n) => {
    const dv = new DataView((await v.exportStl(n)).buf), b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let t = 0; t < dv.getUint32(80, true); t++) for (let k = 0; k < 9; k++) {
      const x = dv.getFloat32(84 + t * 50 + 12 + k * 4, true), r = k % 3;
      b[r] = Math.min(b[r], x); b[3 + r] = Math.max(b[3 + r], x);
    }
    return [0, 1, 2].map((r) => Math.round((b[3 + r] - b[r]) * 100) / 100);
  };
  return [await size(link), await size(link.children[0])];
});
check(sizes.every((s) => s.join() === '20,40,60'), 'a scaled link prints at its scaled size, from the link and from its part', JSON.stringify(sizes));

await open('linked-stand/1..2?overlay');
const diff = await page.evaluate(() => window.__viewer.diff?.counts);
check(diff && diff.same === 3 && diff.changed + diff.added + diff.removed > 0, 'a changed linked file shows in the comparison, the rest is the same', JSON.stringify(diff));

await open('linked-alone/1');
const said = (await page.locator('.missing').allTextContents()).join();
check(/not shown/.test(said) && /leg\.FCStd/.test(said) && /push\.py/.test(said), 'an assembly on its own names the files it needs', said);
if (shots) await page.screenshot({ path: `${shots}-alone.png` });
await browser.close();
console.log(failures ? `check-linked: ${failures} FAILED` : 'check-linked: OK');
process.exitCode = failures ? 1 : 0;
