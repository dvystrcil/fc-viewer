// End-to-end check of print files, in a headless browser against a running fc-viewer (and optionally a public one on the same store).
//   node tools/check-print.mjs <fc-viewer url> <project.FCStd> <its -print folder> [public url] [shot prefix]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const [,, base, project, folder, pub, shots] = process.argv;
if (!folder) { console.error('usage: node tools/check-print.mjs <url> <project.FCStd> <-print folder> [public url] [shot prefix]'); process.exit(2); }
let failed = false;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failed = true; };
const name = `check-print-${Date.now().toString(36)}`;
const post = (p, body) => fetch(`${base}/api/models/${name}${p}`, { method: 'POST', body });
await post(`?filename=${path.basename(project)}`, fs.readFileSync(project));
await post(`?filename=${path.basename(project)}`, Buffer.concat([fs.readFileSync(project), Buffer.from('x')]));   // r2: another version

const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, acceptDownloads: true })).newPage();
await page.addInitScript(() => { window.__noSlicerLaunch = true; });
page.on('pageerror', (e) => { console.error('[pageerror]', e.message); failed = true; });
const open = async (b, rev) => {
  await page.goto(`${b}/#/m/${name}/${rev}`);
  await page.waitForFunction((r) => location.hash.endsWith(`/${r}`) && document.querySelector('.revs .rev.on')?.textContent === `r${r}`, rev, { timeout: 60000 });
  await page.waitForFunction(() => !document.querySelector('.loading'), null, { timeout: 60000 });
};
const showPop = async () => { await page.click('.print-ctl summary'); await page.waitForSelector('.print-ctl .pop .btn'); };   // it is drawn when it opens
const pop = () => page.textContent('.print-ctl .pop');
const files = fs.readdirSync(folder).map((f) => path.join(folder, f));

await open(base, 1);
await showPop();
check(/Export for Printing/.test(await pop()), 'an empty revision says how to get a 3MF');
await page.setInputFiles('.print-ctl input[type=file]', files.filter((f) => f.endsWith('.3mf')));
await page.waitForFunction(() => /receipt too/.test(document.querySelector('.print-ctl .pop').textContent));
check(true, 'a 3MF without its receipt is asked for');
await page.setInputFiles('.print-ctl input[type=file]', files);
await page.waitForSelector('.print-ctl a:has-text("Download 3MF")');
check(true, `the whole folder is taken: ${(await pop()).slice(0, 40)}`);
if (shots) await page.screenshot({ path: `${shots}-lan.png` });
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.print-ctl a:has-text("Download 3MF")')]);
const want = fs.readFileSync(files.find((f) => f.endsWith('.3mf')));
check(fs.readFileSync(await dl.path()).equals(want), `the download is the same file (${dl.suggestedFilename()})`);
await page.click('.print-ctl button:has-text("Send to slicer")');
await page.waitForFunction(() => window.__lastSlicerLink);
const url = decodeURIComponent((await page.evaluate(() => window.__lastSlicerLink)).split('file=')[1]);
check(url.endsWith('-r1.3mf') && Buffer.from(await (await fetch(url)).arrayBuffer()).equals(want), 'the slicer link gives the same file');

await open(base, 2);
await showPop();
await page.setInputFiles('.print-ctl input[type=file]', files);
await page.waitForFunction(() => /another version/.test(document.querySelector('.print-ctl .pop').textContent));
check(true, 'the 3MF is refused on another version of the project');

const other = files.filter((f) => /\.(3mf|receipt\.json)$/.test(f)).map((f) => ({ name: path.basename(f), mimeType: 'application/octet-stream', buffer: f.endsWith('.json')
  ? Buffer.from(JSON.stringify({ ...JSON.parse(fs.readFileSync(f)), project: 'part.FCStd', project_sha256: 'x' })) : fs.readFileSync(f) }));
await page.setInputFiles('.print-ctl input[type=file]', other);
await page.click('.print-ctl button:has-text("Add it")');
await page.waitForSelector('.print-ctl a:has-text("Download 3MF")');
check(/from part\.FCStd/.test(await pop()), 'an assembly takes the 3MF of a part, and names its project');
if (shots) await page.screenshot({ path: `${shots}-assembly.png` });
await page.reload();

if (pub) {
  await fetch(`${base}/api/models/${name}/meta`, { method: 'PUT', body: JSON.stringify({ public: [1, 2] }) });
  await open(pub, 1);
  await showPop();
  const b = await page.$$eval('.print-ctl .pop .btn', (x) => x.map((e) => e.textContent));
  check(b.join() === 'Download 3MF', `the public page offers only the download: ${b.join()}`);
  if (shots) await page.screenshot({ path: `${shots}-public.png` });
  await post(`?filename=${path.basename(project)}`, Buffer.concat([fs.readFileSync(project), Buffer.from('y')]));   // r3: no 3MF
  await fetch(`${base}/api/models/${name}/meta`, { method: 'PUT', body: JSON.stringify({ public: [1, 3] }) });
  await open(pub, 3);
  check(!(await page.$('.print-ctl')), 'a revision without a 3MF shows nothing there');
}
await fetch(`${base}/api/models/${name}`, { method: 'DELETE' });
await browser.close();
console.log(failed ? 'check-print: FAILED' : 'check-print: OK');
process.exit(failed ? 1 : 0);
