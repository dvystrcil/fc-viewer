// A minimal XML reader for the documents inside an .FCStd zip.
// Same code in the browser and in node tests (node has no DOMParser).
// Returns { tag, attrs, children } elements; text content is dropped,
// because the documents keep everything we need in attributes.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescape(s) {
  if (s.indexOf('&') === -1) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] ?? m;
  });
}

const ATTR = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

export function parseXml(text) {
  const root = { tag: '#document', attrs: {}, children: [] };
  const stack = [root];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt === -1) break;
    if (text.startsWith('<!--', lt)) { i = text.indexOf('-->', lt + 4) + 3; if (i < 3) break; continue; }
    if (text.startsWith('<![CDATA[', lt)) { i = text.indexOf(']]>', lt + 9) + 3; if (i < 3) break; continue; }
    if (text[lt + 1] === '?' || text[lt + 1] === '!') { i = text.indexOf('>', lt) + 1; if (i < 1) break; continue; }
    // find the end of the tag, skipping '>' inside quoted attribute values
    let j = lt + 1, q = null;
    for (; j < n; j++) {
      const c = text[j];
      if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break;
    }
    const body = text.slice(lt + 1, j);
    i = j + 1;
    if (body[0] === '/') { if (stack.length > 1) stack.pop(); continue; }
    const selfClose = body.endsWith('/');
    const inner = selfClose ? body.slice(0, -1) : body;
    const m = /^[^\s/>]+/.exec(inner);
    const el = { tag: m ? m[0] : '', attrs: {}, children: [] };
    ATTR.lastIndex = m ? m[0].length : 0;
    let a;
    while ((a = ATTR.exec(inner)) !== null) el.attrs[a[1]] = unescape(a[3] ?? a[4]);
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
  }
  return root.children.find((c) => c.tag) ?? root;
}

export function child(el, tag) {
  return el?.children.find((c) => c.tag === tag) ?? null;
}

export function children(el, tag) {
  return el ? el.children.filter((c) => c.tag === tag) : [];
}

// depth-first search for the first descendant with this tag
export function find(el, tag) {
  if (!el) return null;
  for (const c of el.children) {
    if (c.tag === tag) return c;
    const r = find(c, tag);
    if (r) return r;
  }
  return null;
}

export function findAll(el, tag, out = []) {
  if (!el) return out;
  for (const c of el.children) {
    if (c.tag === tag) out.push(c);
    findAll(c, tag, out);
  }
  return out;
}
