// The models page's logic without the DOM: search, paging, its address, and a revision's URL.

export const PAGE_SIZE = 15;

// every word must appear in the name, the latest message or the latest file name
export function filterModels(models, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((m) => {
    const text = `${m.name}\n${m.latest.message || ''}\n${m.latest.filename || ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export function paginate(items, page, size = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const p = Math.min(pages, Math.max(1, Math.trunc(page) || 1));
  const start = (p - 1) * size;
  const shown = items.slice(start, start + size);
  return { items: shown, page: p, pages, from: shown.length ? start + 1 : 0, to: start + shown.length, total: items.length };
}

// the search and page are kept in the address (#/?q=arm&p=2), so Back from a model returns to them
export function homeHash({ q, n }) {
  const s = new URLSearchParams();
  if (q.trim()) s.set('q', q);
  if (n > 1) s.set('p', n);
  return '#/' + (s.size ? `?${s}` : '');
}
export function parseHome(query) {
  const s = new URLSearchParams(query || '');
  return { q: s.get('q') || '', n: Math.max(1, parseInt(s.get('p'), 10) || 1) };
}

// Browsers keep a revision's file for a year. A name can be deleted and pushed again, so its r1 is not
// always the same file: the content hash in the URL keeps the old one from being shown for the new.
export const revisionUrl = (name, rec) => `/api/models/${encodeURIComponent(name)}/${rec.rev}?v=${rec.sha256}`;
