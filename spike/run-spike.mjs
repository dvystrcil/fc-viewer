// Headless-browser spike: serve O3DV + occt-import-js + test files via
// Playwright request routing (no server, no network), screenshot, dump JSON.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const [,, page_, inDir, outDir, ...files] = process.argv;
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const nm = path.join(root, 'node_modules');
const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const types = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html' };
fs.mkdirSync(outDir, { recursive: true });
const results = {};
for (const f of files) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') console.error('[console]', m.text()); });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    let p = null;
    if (u.hostname === 'cdn.jsdelivr.net' && u.pathname.includes('occt-import-js'))
      p = path.join(nm, 'occt-import-js/dist', path.basename(u.pathname));
    else if (u.pathname.startsWith('/o3dv/')) p = path.join(nm, 'online-3d-viewer/build/engine', path.basename(u.pathname));
    else if (u.pathname.startsWith('/files/')) p = path.join(inDir, decodeURIComponent(u.pathname.slice(7)));
    else if (u.pathname === '/page.html') p = path.join(root, 'spike', page_);
    if (!p || !fs.existsSync(p)) return route.fulfill({ status: 404, body: 'nf ' + u.href });
    route.fulfill({ status: 200, body: fs.readFileSync(p), contentType: types[path.extname(p)] || 'application/octet-stream' });
  });
  await page.goto('http://spike.local/page.html?file=' + encodeURIComponent(f));
  await page.waitForFunction(() => window.spike && window.spike.done, null, { timeout: 600000 });
  await page.waitForTimeout(1500);
  const r = await page.evaluate(() => window.spike);
  await page.screenshot({ path: path.join(outDir, f.replace(/\W+/g, '_') + '.png') });
  results[f] = r;
  console.log(f, 'ms=', r.ms, 'meshes=', r.meshCount, r.failed ? 'FAILED' : '');
  await ctx.close();
}
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 1));
await browser.close();
