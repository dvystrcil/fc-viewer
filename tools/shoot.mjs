// Headless screenshots of the running app (playwright-core + the cached Chromium).
//   node tools/shoot.mjs http://127.0.0.1:8642 docs/screens [scene,scene...]
// scenes: assembly compare step theme orient tools thumbs (default: all of these), and themeurl
// (fetches a real extension, so only when named). Expects the examples seeded (see run.sh).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const [,, base = 'http://127.0.0.1:8642', out = 'docs/screens', only] = process.argv;
const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: exe,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const log = [];
page.on('console', (m) => { log.push(`[${m.type()}] ${m.text()}`); if (m.type() === 'error') console.error('[console]', m.text()); });
let pageError = null;
page.on('pageerror', (e) => { pageError = e; console.error('[pageerror]', e.message); });

async function loaded() {
  for (let i = 0; i < 600; i++) {
    if (pageError) throw pageError;
    if (await page.evaluate(() => !!(window.__viewer?.loaded && !window.__viewer.busy && !document.querySelector('.loading')))) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(800);
}
async function shot(name) { await page.screenshot({ path: path.join(out, name + '.png') }); console.log('shot', name); }
const t = async (label, fn) => { const t0 = Date.now(); await fn(); console.log(label, Date.now() - t0, 'ms'); };

const M = 'demo-assembly', S = 'demo-assembly-step';
const scenes = {
  async assembly() {
    await t(`load ${M} r2`, async () => { await page.goto(base + `/#/m/${M}/2`); await loaded(); });
    await shot('02-assembly');
    await page.evaluate(() => {
      const v = window.__viewer;
      const find = (ns, l) => { for (const n of ns) { if (n.label === l) return n; const r = find(n.children, l); if (r) return r; } };
      v.select(find(v.primary.roots, 'Arm'), true);
    });
    await page.waitForTimeout(500);
    await shot('03-nested-part-selected');
    await page.evaluate(() => { const v = window.__viewer; v.select(null); v.viewer.setSection({ axis: 'x', t: 0.4, flip: false }); v.renderOverlays(); });
    await page.waitForTimeout(500);
    await shot('04-section-x');
    await page.evaluate(() => { const v = window.__viewer; v.viewer.setSection(null); v.viewer.setExplode(0.6); v.viewer.fit(); v.renderOverlays(); });
    await page.waitForTimeout(500);
    await shot('05-exploded');
    await page.evaluate(() => { const v = window.__viewer; v.viewer.setExplode(0); v.viewer.fit(); v.renderOverlays(); });
  },
  async compare() {
    await t(`load ${M} r1..r2`, async () => { await page.goto(base + `/#/m/${M}/1..2?side`); await loaded(); });
    await shot('06-compare-side');
    await page.goto(base + `/#/m/${M}/1..2?overlay`); await loaded();
    await shot('07-compare-overlay');
  },
  async step() {
    await t(`load ${S} r1..r2`, async () => { await page.goto(base + `/#/m/${S}/1..2?overlay`); await loaded(); });
    await page.evaluate(() => { const v = window.__viewer; v.diff.onlyChanges = true; v.styleCompare(); v.renderOverlays(); });
    await page.waitForTimeout(400);
    await shot('08-step-compare-overlay');
  },
  async theme() {
    await page.goto(base + `/#/m/${M}/2`); await loaded();
    await page.selectOption('.theme-sel', 'dark');
    await page.evaluate(() => {
      const v = window.__viewer;
      const find = (ns, l) => { for (const n of ns) { if (n.label === l) return n; const r = find(n.children, l); if (r) return r; } };
      v.select(find(v.primary.roots, 'Base plate'), true);
    });
    await page.waitForTimeout(500);
    await shot('09-dark-mode');
    await page.setInputFiles('#theme-ctl input[type=file]', path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'test', 'fixtures', 'harbour-night.color-theme.jsonc'));
    await page.waitForTimeout(800);
    await shot('10-vscode-theme-imported');
    await page.selectOption('.theme-sel', 'light');
    await page.evaluate(() => window.__viewer.select(null));
  },
  async orient() {
    await t(`load ${M} r2`, async () => { await page.goto(base + `/#/m/${M}/2`); await loaded(); });
    // start from the file's own orientation
    await page.evaluate(async () => { const v = window.__viewer; if (!v.orientation.every((c, i) => c === [0, 0, 0, 1][i])) await v.setOrientation([0, 0, 0, 1]); });
    // -90 deg about Y takes +X to +Z: the plate stands on its end
    await page.click('.toolbar.sub .seg button:text-is("Y−")');
    await page.waitForTimeout(400);
    await page.click('.toolbar.sub .seg button:text-is("Z")');
    await page.evaluate(() => { const v = window.__viewer; v.viewer.setSection({ axis: 'z', t: 0.5, flip: false }); v.renderOverlays(); });
    await page.waitForTimeout(800);
    await shot('11-reoriented-z-section');
    await page.click('.toolbar.sub .seg button:text-is("off")');
    await page.click('.toolbar.sub button:text-is("Reset")');
    await page.waitForTimeout(4000); // the thumbnail is rendered again in the file's orientation
  },
  async tools() {
    await page.goto(base + `/#/m/${M}/2`); await loaded();
    // navigator: hover the top-front edge band
    const nb = await page.locator('canvas.navcube').boundingBox();
    await page.mouse.move(nb.x + nb.width * 0.5, nb.y + nb.height * 0.36);
    await page.waitForTimeout(300);
    await shot('12-navigator');
    // pivot: Alt+click a point on the model, then orbit about it
    const cb = await page.locator('.stage > canvas').first().boundingBox();
    const at = await page.evaluate(([x, y, w, h]) => {
      const v = window.__viewer.viewer;
      for (let j = 6; j < 14; j++) for (let i = 8; i < 16; i++) { const px = x + (w * i) / 20, py = y + (h * j) / 20; if (v.raycast(px, py)) return [px, py]; }
      return null;
    }, [cb.x, cb.y, cb.width, cb.height]);
    await page.keyboard.down('Alt'); await page.mouse.click(at[0], at[1]); await page.keyboard.up('Alt');
    await page.mouse.move(cb.x + 200, cb.y + 200); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(cb.x + 200 + i * 12, cb.y + 200 + i * 4);
    await page.mouse.up();
    await page.waitForTimeout(400);
    await shot('13-pivot-marker');
    await page.click('button:text-is("Reset pivot")');
    // measure: a Base plate hole (Ø6) and its counterbore (Ø10)
    await page.evaluate(() => {
      const v = window.__viewer;
      const find = (ns, l) => { for (const n of ns) { if (n.label === l) return n; const r = find(n.children, l); if (r) return r; } };
      v.isolate(find(v.primary.roots, 'Base plate'));
    });
    await page.click('button:text-is("Measure")');
    for (const key of ['0', '2', '1', '3', '4', '5', '6']) {
      await page.keyboard.press(key);
      await page.evaluate(() => { const v = window.__viewer; v.viewer.fit(null, v.twins(v.isolated)); });
      await page.waitForTimeout(200);
      const spots = await page.evaluate(async () => {
        const { topologyOf } = await import('/lib/measuretool.js');
        const { edgeInfo } = await import('/lib/measure.js');
        const v = window.__viewer.viewer;
        const rect = v.renderer.domElement.getBoundingClientRect();
        const found = {};
        for (const s of v.slots) for (const mesh of s.meshes) {
          if (mesh.userData.node.label !== 'Base plate') continue;
          const topo = topologyOf(mesh.userData.src);
          for (const e of topo.edges) {
            const info = edgeInfo(topo, e);
            if (!info.circle) continue;
            const d = (2 * info.circle.radius).toFixed(2);
            if (!['6.00', '10.00'].includes(d) || found[d]) continue;
            for (const q of info.points) {
              const w = mesh.localToWorld(new mesh.position.constructor(...q));
              const sp = v.project(w, 0);
              if (!sp) continue;
              const hit = v.raycast(rect.left + sp[0], rect.top + sp[1]);
              if (hit && hit.hit.object === mesh && hit.hit.point.distanceTo(w) < 0.05) { found[d] = [rect.left + sp[0], rect.top + sp[1]]; break; }
            }
          }
        }
        return found;
      });
      if (spots['6.00'] && spots['10.00']) {
        await page.mouse.click(...spots['6.00']);
        await page.mouse.click(...spots['10.00']);
        // zoom in on the hole (the wheel zooms toward the cursor)
        await page.mouse.move(...spots['6.00']);
        for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -240);
        break;
      }
    }
    await page.waitForTimeout(400);
    await shot('14-measure-hole-diameter');
    await page.keyboard.press('Escape');
  },
  async thumbs() {
    for (const h of [`#/m/${S}/2`, `#/m/${M}/2`]) { await page.goto(base + '/' + h); await loaded(); await page.waitForTimeout(3500); }
    await page.goto(base + '/#/');
    await page.waitForSelector('.register tr.row');
    await page.waitForTimeout(1500);
    await shot('01-home');
  },
  async themeurl() {
    await page.goto(base + `/#/m/${M}/2`); await loaded();
    await page.selectOption('.theme-sel', 'import-url');
    await page.fill('.theme-url', 'https://vscodethemes.com/e/SamsadChalilValappil.liquid-glass-theme/liquid-glass-dark-by-samsad');
    await page.click('.theme-url-dlg button[type=submit]');
    await page.waitForSelector('.theme-pick', { timeout: 60000 });
    await page.waitForTimeout(300);
    await shot('15-theme-from-url');
    await page.click('.theme-url-dlg button[type=submit]');
    await page.waitForSelector('.theme-url-dlg', { state: 'detached', timeout: 60000 });
    await page.waitForTimeout(800);
    await shot('15b-theme-from-url-applied');
    await page.selectOption('.theme-sel', 'light');
  },
};
const DEFAULT = ['assembly', 'compare', 'step', 'theme', 'orient', 'tools', 'thumbs'];
for (const [name, fn] of Object.entries(scenes)) if (only ? only.split(',').includes(name) : DEFAULT.includes(name)) await fn();
if (process.env.SHOOT_LOG) fs.writeFileSync(process.env.SHOOT_LOG, log.join('\n'));
await browser.close();
