// End-to-end check of "Send to slicer" without launching the slicer:
// select a part in the headless app, run the export (the orcaslicer:// navigation is
// suppressed), then fetch the export URL and validate the binary STL.
//   node tools/check-export.mjs http://127.0.0.1:8642 demo-assembly 2 Pin [shot.png]
import { chromium } from 'playwright-core';
import path from 'node:path';

const [,, base, model, rev, label, shotPath] = process.argv;
const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
page.on('pageerror', (e) => console.error('[pageerror]', e.message));
await page.addInitScript(() => { window.__noSlicerLaunch = true; });
await page.goto(`${base}/#/m/${encodeURIComponent(model)}/${rev}`);
await page.waitForFunction(() => window.__viewer?.loaded && !window.__viewer.busy && !document.querySelector('.loading'), null, { timeout: 300000 });
const info = await page.evaluate(async (label) => {
  const v = window.__viewer;
  const find = (ns) => { for (const n of ns) { if (n.label === label) return n; const r = find(n.children); if (r) return r; } };
  const n = find(v.primary.roots);
  if (!n) return { error: 'no part ' + label };
  const shown = n.children.length ? null : n.meshes.reduce((t, m) => t + m.index.length / 3, 0);
  await v.sendToSlicer(n, true);
  return { link: window.__lastSlicerLink, shownTriangles: shown };
}, label);
console.log(JSON.stringify(info));
if (info.error) process.exit(1);
const url = decodeURIComponent(info.link.split('file=')[1]);
const r = await fetch(url);
const buf = Buffer.from(await r.arrayBuffer());
const n = buf.readUInt32LE(80);
const ok = r.ok && buf.length === 84 + n * 50;
const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
for (let t = 0; t < n; t++) for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) {
  const x = buf.readFloatLE(84 + t * 50 + 12 + v * 12 + k * 4);
  if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x;
}
console.log(`GET ${url} -> ${r.status} ${r.headers.get('content-type')} ${buf.length} bytes, ${n} triangles, valid=${ok}`);
console.log(`bbox min ${min.map((v) => v.toFixed(2))} max ${max.map((v) => v.toFixed(2))}`);
if (shotPath) {
  // render the exported STL on its own, to eyeball smoothness
  await page.evaluate(async (url) => {
    const THREE = await import('three');
    const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
    const g = new STLLoader().parse(await (await fetch(url)).arrayBuffer());
    const v = window.__viewer.viewer;
    const model = { roots: [], parts: [] };
    v.setModels([model]);
    const s = v.slots[0];
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.5, flatShading: true }));
    s.root.add(m);
    const e = new THREE.LineSegments(new THREE.WireframeGeometry(g), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.15 }));
    s.root.add(e);
    s.box = new THREE.Box3().setFromObject(m);
    window.__viewer.select(null);
    v.fit([1, -1.2, 0.9]);
  }, url);
  await page.waitForTimeout(800);
  await page.screenshot({ path: shotPath });
}
await browser.close();
process.exit(ok ? 0 : 1);
