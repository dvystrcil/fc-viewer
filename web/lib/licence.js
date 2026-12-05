// The model's licence, from FreeCAD's own document properties License / LicenseURL (fcstd.js), and the parts whose
// licence differs (a vendor's model carrying its own License / LicenseURL strings). Shown in the header and the part
// card, so a public gallery says on what terms a model may be used.
//
// License may be an SPDX id (CC-BY-NC-4.0, GPL-3.0-or-later...): the viewer names it and links its text when the file
// gives no URL. Anything else is shown as written. "All rights reserved" is FreeCAD's default for a new document.
const KNOWN = {
  'CC-BY-4.0': ['CC BY 4.0 (Attribution)', 'https://creativecommons.org/licenses/by/4.0/', true],
  'CC-BY-SA-4.0': ['CC BY-SA 4.0 (Attribution-ShareAlike)', 'https://creativecommons.org/licenses/by-sa/4.0/', true],
  'CC-BY-NC-4.0': ['CC BY-NC 4.0 (Attribution-NonCommercial)', 'https://creativecommons.org/licenses/by-nc/4.0/', false],
  'CC-BY-NC-SA-4.0': ['CC BY-NC-SA 4.0 (Attribution-NonCommercial-ShareAlike)', 'https://creativecommons.org/licenses/by-nc-sa/4.0/', false],
  'CC-BY-NC-ND-4.0': ['CC BY-NC-ND 4.0 (Attribution-NonCommercial-NoDerivatives)', 'https://creativecommons.org/licenses/by-nc-nd/4.0/', false],
  'CC0-1.0': ['CC0 1.0 (public domain)', 'https://creativecommons.org/publicdomain/zero/1.0/', true],
  'GPL-3.0-or-later': ['GPL-3.0-or-later', 'https://www.gnu.org/licenses/gpl-3.0.html', true],
  'GPL-3.0-only': ['GPL-3.0-only', 'https://www.gnu.org/licenses/gpl-3.0.html', true],
  MIT: ['MIT', 'https://opensource.org/license/mit', true],
  'All rights reserved': ['All rights reserved', null, false],
};

// { name, url, open } where open is true for an open licence, false for a restrictive one, null when unknown
export function describeLicence(l) {
  if (!l || !l.text) return null;
  const k = KNOWN[l.text.trim()];
  if (k) return { name: k[0], url: l.url || k[1], open: k[2] };
  return { name: l.text, url: l.url || null, open: null };
}

// [{ labels, licence }] for the parts (or groups) whose licence is not the model's; a group's own licence covers it
export function partLicences(roots, model) {
  const same = (a, b) => !!a && !!b && a.text.trim() === b.text.trim();
  const out = [];
  const walk = (n) => {
    if (n.license && !same(n.license, model)) {
      const hit = out.find((o) => same(o.licence, n.license) && o.licence.url === n.license.url);
      if (hit) hit.labels.push(n.label); else out.push({ labels: [n.label], licence: n.license });
      return;
    }
    (n.children || []).forEach(walk);
  };
  roots.forEach(walk);
  return out;
}
