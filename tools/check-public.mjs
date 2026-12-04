// Headless check of sharing and the public read-only mode (issue #8). Needs two servers on one
// scratch store with the examples seeded (see run.sh): the LAN one and a --public one.
//   python3 server.py --data /tmp/s --port 8642 &  python3 server.py --data /tmp/s --port 8643 --public &
//   node tools/check-public.mjs http://127.0.0.1:8642 http://127.0.0.1:8643 [screens-dir]
// On the LAN server it shares demo-assembly r2 with the Share button (and makes it private
// again at the end). On the public one it checks the page leaves out every write (push form,
// orientation, Send to slicer, theme import), that nothing it does is refused (no 405), that
// the private r1 isn't there, and that comparing needs two public revisions.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const [,, lan = 'http://127.0.0.1:8642', pub = 'http://127.0.0.1:8643', shots] = process.argv;
const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
page.on('pageerror', (e) => { console.error('[pageerror]', e.message); process.exitCode = 1; });
const refused = [];
page.on('response', (r) => { if (r.status() === 405) refused.push(`${r.request().method()} ${r.url()}`); });
let failures = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? '  ' + detail : ''}`); if (!ok) failures++; };
if (shots) fs.mkdirSync(shots, { recursive: true });
const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };

async function open(base, hash) {
  await page.goto(base + '/#/');
  await page.goto(base + '/' + hash);
  for (let i = 0; i < 600; i++) {
    if (await page.evaluate(() => !!(window.__viewer?.loaded && !window.__viewer.busy && !document.querySelector('.loading')))) break;
    if (await page.locator('.err').count()) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(500);
}
const text = () => page.evaluate(() => document.body.innerText);
const selectPart = (label) => page.evaluate((l) => {
  const v = window.__viewer;
  const find = (ns) => { for (const n of ns) { if (n.label === l) return n; const r = find(n.children); if (r) return r; } };
  v.select(find(v.primary.roots), true);
}, label);

// ---- LAN: share r2 ----
await open(lan, '#/m/demo-assembly/2');
const share = page.locator('#bar-right button', { hasText: /^Share$/ });
const ghLink = async (where) => {
  const gh = page.locator('header.bar a.gh');
  check(await gh.count() === 1 && await gh.isVisible(), `${where}: the octocat links to the repo`);
  check(await gh.getAttribute('href') === 'https://github.com/dvystrcil/fc-viewer' && await gh.getAttribute('target') === '_blank',
    `${where}: it opens github.com/dvystrcil/fc-viewer in a new tab`);
};
await ghLink('LAN');
check(await share.count() === 1, 'LAN: a Share button for the revision shown');
await share.click();
await page.waitForTimeout(500);
check(await page.locator('#bar-right button.pub', { hasText: 'Public' }).count() === 1, 'LAN: after Share it reads Public');
check(await page.locator('.rev.pub').count() === 1, 'LAN: the r2 chip is marked public');
await shot('lan-shared');
await page.goto(lan + '/#/');
await page.waitForTimeout(800);
check((await text()).includes('public 1'), 'LAN: the model list says "public 1"');

// ---- public ----
await page.goto(pub + '/#/');
await page.waitForTimeout(1000);
const home = await text();
check(await page.locator('form.push').count() === 0, 'public: no push form');
await ghLink('public');
check(home.includes('demo-assembly') && !home.includes('demo-assembly-step'), 'public: lists only the shared name');
check(!home.includes('public 1'), 'public: no sharing badge');
check(!(await page.locator('.theme-sel option').allTextContents()).some((t) => /from URL|Delete cached/.test(t)), 'public: no theme import from URL');
const themeNames = async (base) => (await (await fetch(base + '/api/themes')).json()).themes.map((x) => `${x.name} (${x.type})`);
const lanThemes = await themeNames(lan);
const offered = await page.locator('.theme-sel optgroup[label="Imported from URL"] option').allTextContents();
check(lanThemes.length > 0 && JSON.stringify(offered) === JSON.stringify(lanThemes),
  'public: offers the themes imported on the LAN, read-only', `LAN ${JSON.stringify(lanThemes)}, offered ${JSON.stringify(offered)}`);
await shot('public-home');
await open(pub, '#/m/demo-assembly/2');
check(await page.evaluate(() => !!window.__viewer?.loaded), 'public: r2 loads');
const viewer = await text();
check(!/Lay flat|\bShare\b|\bPublic\b/.test(viewer), 'public: no orient toolbar, no Share button');
check(!/\b(null|undefined)\b/.test(await page.locator('#bar-right').innerText()), 'public: no stray null in the top bar');
check(await page.locator('.rev').count() === 1, 'public: one revision chip (r1 is private)');
check(await page.locator('#bar-right button', { hasText: 'Compare' }).isDisabled(), 'public: Compare off with one public revision');
await selectPart('Arm');
await page.waitForTimeout(300);
const card = await text();
check(card.includes('Download STL') && !card.includes('Send to slicer'), 'public: Download STL, no Send to slicer');
await shot('public-viewer');
await page.waitForTimeout(2500); // past the thumbnail timer: it must not post
await open(pub, '#/m/demo-assembly/1');
check(/no such revision|HTTP 404/.test(await text()), 'public: the private r1 is not there');
await open(pub, '#/m/demo-assembly-step/latest');
check(/no such name|404/.test(await text()), 'public: an unshared name is not there');
check(refused.length === 0, 'public: the page made no write (no 405)', refused.join(', '));

// ---- LAN: back to private ----
await open(lan, '#/m/demo-assembly/2');
await page.locator('#bar-right button', { hasText: /^Public$/ }).click();
await page.waitForTimeout(500);
check(await page.locator('.rev.pub').count() === 0, 'LAN: Public again makes it private');

await browser.close();
console.log(failures ? `check-public: ${failures} FAILED` : 'check-public: OK');
process.exitCode = failures ? 1 : process.exitCode;
