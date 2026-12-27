// Headless checks of the viewer's interaction (needs the server running):
//   node tools/check-ui.mjs http://127.0.0.1:8642
// pan (right / middle / shift+left drag), the navigator, view keys, the orbit pivot,
// and a real measurement through the UI (the example's Pin: Ø4 shank, Ø7 head).
// Expects the examples seeded (see run.sh). It writes an orientation and resets it:
// point it at a scratch store (server.py --data <dir>).
import { chromium } from 'playwright-core';
import path from 'node:path';

const [,, base = 'http://127.0.0.1:8642'] = process.argv;
const exe = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const browser = await chromium.launch({ executablePath: exe,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
page.on('pageerror', (e) => { console.error('[pageerror]', e.message); process.exitCode = 1; });
let failures = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? '  ' + detail : ''}`); if (!ok) failures++; };

async function open(hash) {
  await page.goto(base + '/#/'); // a fresh model page every time
  await page.goto(base + '/' + hash);
  for (let i = 0; i < 600; i++) {
    if (await page.evaluate(() => !!(window.__viewer?.loaded && !window.__viewer.busy && !document.querySelector('.loading')))) break;
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(500);
}
const cam = () => page.evaluate(() => {
  const v = window.__viewer.viewer;
  return { pos: v.camera.position.toArray(), quat: v.camera.quaternion.toArray(), target: v.controls.target.toArray(), locked: v.controls.pivotLocked };
});
const sub = (a, b) => a.map((x, i) => x - b[i]);
const len = (a) => Math.hypot(...a);
const canvasBox = () => page.locator('.stage > canvas').first().boundingBox();

async function drag(button, mods, dx, dy, from) {
  const b = await canvasBox();
  const [x, y] = from || [b.x + b.width * 0.6, b.y + b.height * 0.35];
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
  for (let i = 1; i <= 10; i++) await page.mouse.move(x + (dx * i) / 10, y + (dy * i) / 10);
  await page.mouse.up({ button });
  for (const m of mods) await page.keyboard.up(m);
}

// ---- pan -------------------------------------------------------------------------
await open('#/m/demo-assembly-step/2');
for (const [label, button, mods] of [['right-drag', 'right', []], ['middle-drag', 'middle', []], ['shift+left-drag', 'left', ['Shift']]]) {
  const a = await cam();
  await drag(button, mods, 150, 40);
  const b = await cam();
  const moved = len(sub(b.pos, a.pos));
  const sameDir = len(sub(sub(b.pos, b.target), sub(a.pos, a.target))) < 1e-6 * len(sub(a.pos, a.target)) + 1e-9;
  const sameRot = len(sub(b.quat, a.quat)) < 1e-9;
  check(moved > 1 && len(sub(b.target, a.target)) > 1 && sameDir && sameRot, `${label} pans`, `camera moved ${moved.toFixed(1)} mm, rotation unchanged: ${sameRot}`);
}
{
  const a = await cam();
  await drag('left', [], 120, 0);
  const b = await cam();
  check(len(sub(b.quat, a.quat)) > 0.05, 'left-drag orbits');
}

// ---- views: toolbar, keys, navigator ---------------------------------------------------
const fwd = () => page.evaluate(() => { const v = window.__viewer.viewer; const THREEv = v.camera.getWorldDirection(v.camera.position.clone()); return THREEv.toArray(); });
const near = (a, b, eps = 1e-3) => a.every((x, i) => Math.abs(x - b[i]) < eps);
for (const [name, dir] of [['front', [0, 1, 0]], ['back', [0, -1, 0]], ['left', [1, 0, 0]], ['right', [-1, 0, 0]], ['top', [0, 0, -1]], ['bottom', [0, 0, 1]]]) {
  await page.click(`.toolbar .views button:text-is("${name}")`);
  check(near(await fwd(), dir), `${name} view button looks along ${dir}`);
}
for (const [key, dir] of [['1', [0, 1, 0]], ['6', [1, 0, 0]], ['2', [0, 0, -1]]]) {
  await page.keyboard.press(key);
  check(near(await fwd(), dir), `key ${key} looks along ${dir}`);
}
{
  await page.keyboard.press('1'); // front: the navigator shows its Front face square on
  const nb = await page.locator('canvas.navcube').boundingBox();
  await page.mouse.click(nb.x + nb.width / 2 + nb.width * 0.42 * 0.45, nb.y + nb.height / 2); // right band of the Front face
  const f = await fwd();
  const s = Math.SQRT1_2;
  check(near(f, [-s, s, 0]), 'navigator: the right edge band of Front gives the front-right view', JSON.stringify(f.map((x) => +x.toFixed(3))));
  await page.mouse.click(nb.x + nb.width / 2, nb.y + nb.height / 2); // the face nearest the viewer now is a corner band... click the centre
  const g = await fwd();
  check(Math.abs(len(g) - 1) < 1e-6, 'navigator centre click gives a view', JSON.stringify(g.map((x) => +x.toFixed(3))));
}

// ---- pivot -------------------------------------------------------------------------------
{
  await page.keyboard.press('0');
  const b = await canvasBox();
  // find a point on the model: probe a grid until the raycast hits
  const hitAt = await page.evaluate(([bx, by, bw, bh]) => {
    const v = window.__viewer.viewer;
    for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
      const x = bx + (bw * i) / 20, y = by + (bh * j) / 20;
      const r = v.raycast(x, y);
      if (r) return [x, y];
    }
    return null;
  }, [b.x, b.y, b.width, b.height]);
  const a = await cam();
  await page.keyboard.down('Alt');
  await page.mouse.click(hitAt[0], hitAt[1]);
  await page.keyboard.up('Alt');
  const c = await cam();
  check(c.locked && len(sub(c.pos, a.pos)) < 1e-9 && len(sub(c.quat, a.quat)) < 1e-12, 'Alt+click sets the pivot without moving the camera');
  check(len(sub(c.target, a.target)) > 1, 'the pivot moved to the clicked point');
  const markerAt = async () => page.waitForTimeout(150).then(() => page.evaluate(() => { const m = document.querySelector('.pivot-mark'); return m.hidden ? null : m.style.transform; }));
  const m1 = await markerAt();
  check(!!m1, 'pivot marker shown', m1);
  // orbit: the pivot stays put on screen
  const screenOf = () => page.evaluate(() => { const v = window.__viewer.viewer; return v.project(v.controls.target, 0); });
  const s1 = await screenOf();
  await drag('left', [], 90, 50, [b.x + b.width * 0.2, b.y + b.height * 0.2]);
  const s2 = await screenOf();
  const d = await cam();
  check(len(sub(d.quat, c.quat)) > 0.05 && Math.hypot(s2[0] - s1[0], s2[1] - s1[1]) < 0.5, 'orbiting about the pivot keeps it still on screen', `moved ${Math.hypot(s2[0] - s1[0], s2[1] - s1[1]).toFixed(3)} px`);
  await page.click('button:text-is("Reset pivot")');
  const e = await cam();
  check(!e.locked && len(sub(e.pos, d.pos)) < 1e-9 && !(await markerAt()), 'Reset pivot: back to the model centre, camera unmoved, marker hidden');
}

// ---- measure: the example Pin's shank (a cylindrical face) and head (a circular edge) ------------
// tools/make-examples.py: shank Ø4.00, head Ø7.00
const clickMeasure = async (want, from) => {
  // screen points on `want` ('cylinder' face or 'circle' edge) of the part, that the raycast reaches
  const pts = await page.evaluate(async ([want, label]) => {
    const { topologyOf } = await import('/lib/measuretool.js');
    const { edgeInfo, faceInfo } = await import('/lib/measure.js');
    const v = window.__viewer.viewer;
    const rect = v.renderer.domElement.getBoundingClientRect();
    const out = [];
    for (const s of v.slots) for (const mesh of s.meshes) {
      if (mesh.userData.node.label !== label) continue;
      const src = mesh.userData.src, topo = topologyOf(src);
      const V = mesh.position.constructor;
      const visible = (q) => {
        const w = mesh.localToWorld(new V(...q));
        const sp = v.project(w, 0);
        if (!sp) return null;
        const hit = v.raycast(rect.left + sp[0], rect.top + sp[1]);
        return hit && hit.hit.object === mesh && hit.hit.point.distanceTo(w) < 0.05 ? [rect.left + sp[0], rect.top + sp[1]] : null;
      };
      if (want === 'circle') {
        for (const e of topo.edges) {
          const info = edgeInfo(topo, e);
          if (!info.circle) continue;
          for (const q of info.points) { const at = visible(q); if (at) out.push({ d: 2 * info.circle.radius, at }); }
        }
      } else {
        for (let f = 0; f < topo.faceCount; f++) {
          const fi = faceInfo(src.positions, src.normals, src.index, topo, f);
          if (fi.kind !== 'cylinder') continue;
          for (let t = 0; t < topo.triFace.length; t++) {
            if (topo.triFace[t] !== f) continue;
            const c = [0, 1, 2].map((k) => [0, 1, 2].reduce((a, j) => a + src.positions[3 * src.index[3 * t + j] + k], 0) / 3);
            const at = visible(c);
            if (at) out.push({ d: 2 * fi.radius, at });
          }
        }
      }
    }
    return out;
  }, [want, 'Pin']);
  return pts;
};
{
  await open('#/m/demo-assembly/2');
  const found = await page.evaluate(() => {
    const p = window.__viewer;
    const find = (ns, l) => { for (const n of ns) { if (n.label === l) return n; const r = find(n.children, l); if (r) return r; } };
    const n = find(p.primary.roots, 'Pin');
    if (n) p.isolate(n);
    return !!n;
  });
  check(found, 'found the Pin part');
  await page.click('button:text-is("Measure")');
  const tryClicks = async (cands, kind, nominal, what) => {
    const near = cands.filter((c) => Math.abs(c.d - nominal) < 0.3);
    for (const c of near.slice(0, 40)) {
      await page.mouse.click(c.at[0], c.at[1]);
      const r = await page.evaluate(() => { const a = window.__viewer.measure.results; const x = a[a.length - 1]; return x ? { kind: x.kind, value: x.value, radius: x.radius, n: a.length } : null; });
      if (r && r.kind === kind) {
        check(true, `${what}: a click gives a ${kind} result`);
        console.log(`MEASURED ${what}: D = ${r.value.toFixed(4)} mm, R = ${r.radius.toFixed(4)} mm (nominal Ø${nominal.toFixed(2)}), error ${(r.value - nominal).toExponential(2)} mm`);
        return r;
      }
      await page.evaluate(() => { const m = window.__viewer.measure; m.results.pop(); m.redraw(); });
    }
    check(false, `${what}: no click produced a ${kind} result`, `${cands.length} candidates, diameters ${[...new Set(cands.map((c) => c.d.toFixed(3)))].join(', ')}`);
    return null;
  };
  for (const key of ['1', '3', '0', '4', '6']) { // views until the shank shows
    await page.keyboard.press(key);
    await page.evaluate(() => { const p = window.__viewer; p.viewer.fit(null, p.twins(p.isolated)); });
    await page.waitForTimeout(200);
    const cands = await clickMeasure('cylinder');
    if (cands.some((c) => Math.abs(c.d - 4) < 0.3)) { await tryClicks(cands, 'cylinder', 4.0, 'Pin shank (cylindrical face)'); break; }
  }
  await page.keyboard.press('2');
  await page.evaluate(() => { const p = window.__viewer; p.viewer.fit(null, p.twins(p.isolated)); });
  await page.waitForTimeout(200);
  await tryClicks(await clickMeasure('circle'), 'circle', 7.0, 'Pin head (circular edge)');
  await page.screenshot({ path: process.env.SHOT || '/dev/null' }).catch(() => {});
}
// ---- lay flat, and the orientation in compare ------------------------------------------------
{
  await open('#/m/demo-assembly/2');
  await page.keyboard.press('0');
  await page.click('button:text-is("Lay flat")');
  // a point on a flat face, found through the same face test the tool uses
  const spot = await page.evaluate(async () => {
    const { topologyOf } = await import('/lib/measuretool.js');
    const { faceInfo } = await import('/lib/measure.js');
    const v = window.__viewer.viewer;
    const rect = v.renderer.domElement.getBoundingClientRect();
    for (let j = 4; j < 16; j++) for (let i = 4; i < 16; i++) {
      const x = rect.left + (rect.width * i) / 20, y = rect.top + (rect.height * j) / 20;
      const r = v.raycast(x, y);
      if (!r || !r.hit.object.userData.src.faces) continue;
      const src = r.hit.object.userData.src, topo = topologyOf(src);
      const f = faceInfo(src.positions, src.normals, src.index, topo, topo.triFace[r.hit.faceIndex]);
      if (f.kind !== 'plane') continue;
      const THREE = await import('three');
      const n = new THREE.Vector3(...f.normal).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(r.hit.object.matrixWorld)).normalize();
      if (Math.abs(n.z) > 0.9) continue; // want one that has to turn
      return { x, y, n: n.toArray(), part: r.node.label, face: topo.triFace[r.hit.faceIndex], uuid: r.hit.object.uuid };
    }
    return null;
  });
  check(!!spot, 'found a flat face that is not already horizontal', spot && `${spot.part} n=${spot.n.map((x) => x.toFixed(2))}`);
  if (spot) {
    await page.mouse.click(spot.x, spot.y);
    await page.waitForTimeout(500);
    const after = await page.evaluate(async (spot) => {
      const THREE = await import('three');
      const { topologyOf } = await import('/lib/measuretool.js');
      const { faceInfo } = await import('/lib/measure.js');
      const p = window.__viewer, v = p.viewer;
      let mesh = null;
      for (const s of v.slots) for (const m of s.meshes) if (m.uuid === spot.uuid) mesh = m;
      const src = mesh.userData.src, topo = topologyOf(src);
      const f = faceInfo(src.positions, src.normals, src.index, topo, spot.face);
      const n = new THREE.Vector3(...f.normal).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)).normalize();
      const meta = await (await fetch('/api/models/demo-assembly/meta')).json();
      return { n: n.toArray(), q: p.orientation, saved: meta.orientation };
    }, spot);
    check(after.n[2] < -0.9999, 'Lay flat turns the picked face to -Z', `n=${after.n.map((x) => x.toFixed(4))}`);
    check(JSON.stringify(after.saved) === JSON.stringify(after.q), 'the orientation is saved on the server', JSON.stringify(after.saved));
    // a Z section now cuts across the new Z
    await page.click('.toolbar.sub .seg button:text-is("Z")');
    const plane = await page.evaluate(() => window.__viewer.viewer.clipPlane.normal.toArray());
    check(Math.abs(Math.abs(plane[2]) - 1) < 1e-9, 'Z section plane is horizontal in the reoriented frame');
    await page.click('.toolbar.sub .seg button:text-is("off")');
    // compare: both revisions in the same orientation
    await open('#/m/demo-assembly/1..2?side');
    const qs = await page.evaluate(() => window.__viewer.viewer.slots.map((s) => s.root.quaternion.toArray()));
    check(qs.length === 2 && qs.every((q) => q.every((c, i) => Math.abs(c - after.q[i]) < 1e-12)), 'compare applies the orientation to both revisions');
    // the compare statuses without colour: a mark in the tree, and the legend picks one status in 3D
    await page.click('.row-t:has(.lbl:text-is("Tip")) .chev'); // the added Knob is in this closed group
    const marks = await page.$$eval('.row-t .st', (els) => els.map((e) => `${e.textContent} ${e.getAttribute('aria-label')}`));
    check(marks.includes('→ moved') && marks.includes('+ added') && marks.includes('= same'), 'tree rows show a mark per status', [...new Set(marks)].join(', '));
    const solid = () => page.evaluate(() => { const v = window.__viewer; return [...new Set(v.loaded.flatMap((m) => m.parts.filter((p) => !p.mats[0].userData.ghost).map((p) => v.statusOf(p))))].sort().join(); });
    const all = await solid();
    await page.click('.legend button:has-text("added")');
    const one = await solid();
    const pressed = await page.getAttribute('.legend button:has-text("added")', 'aria-pressed');
    await page.click('.legend button:has-text("added")');
    check(one === 'added' && pressed === 'true' && all === await solid(), 'a click in the legend leaves one status solid, a second brings the rest back', `${all} -> ${one}`);
    // put it back
    await open('#/m/demo-assembly/2');
    await page.click('.toolbar.sub button:text-is("Reset")');
    await page.waitForTimeout(300);
    const cleared = await page.evaluate(async () => (await (await fetch('/api/models/demo-assembly/meta')).json()));
    check(!cleared.orientation, 'Reset clears the saved orientation');
  }
}
await browser.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exitCode = failures ? 1 : process.exitCode;
