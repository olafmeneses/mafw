import crypto from 'node:crypto';

// Change ids must match store.getChange's /^[a-z0-9.-]+--…/: hosts like "my_app.local" or "[::1]" would
// otherwise give a change that is saved but never listed, registered or deletable.
const cleanSite = (host) => host.toLowerCase().replace(/[^a-z0-9.-]+/g, '-');

/** "https://www.youtube.com/watch" → "youtube.com". Ports dropped; file: URLs → "file". */
export function siteFromUrl(url) {
  const u = new URL(url);
  if (u.protocol === 'file:') return 'file';
  return cleanSite(u.hostname.replace(/^www\./, '')) || 'all-sites';
}

/** Host of the first match pattern, e.g. "https://*.github.com/*" → "github.com". */
export function siteFromMatch(pattern) {
  const m = /^[a-z*]+:\/\/(?:\*\.)?([^/:]*)/.exec(pattern);
  if (!m || !m[1] || m[1] === '*') return 'all-sites';
  return cleanSite(m[1].replace(/^www\./, ''));
}

/** Chrome match pattern for every page of the URL's origin. Chrome patterns without a port match any port. */
export function originPattern(url) {
  const u = new URL(url);
  if (u.protocol === 'file:') return 'file:///*';
  return `${u.protocol}//${u.hostname}/*`;
}

export function slugify(text, max = 40) {
  const slug = String(text || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (slug.slice(0, max).replace(/-+$/, '') || 'change');
}

/** `<site>--<slug>`, made unique with -2, -3… while keeping the slug ≤ 40 chars. */
export function uniqueChangeId(site, name, taken) {
  const base = slugify(name);
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const slug = base.slice(0, 40 - suffix.length).replace(/-+$/, '') + suffix;
    const id = `${site}--${slug}`;
    if (!taken(id)) return id;
  }
}

/** Sortable, readable job id: 20261212-225001-a3f9. */
export function newJobId(now = new Date()) {
  const iso = now.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}-${crypto.randomBytes(2).toString('hex')}`;
}

/** A real URL to open for a match pattern: "*://www.x.com/*" → "https://www.x.com/". */
export function urlFromPattern(pattern) {
  const m = /^(\*|https?|file):\/\/(?:\*\.)?([^/]*)(\/.*)?$/.exec(pattern || '');
  if (!m || !m[2] || m[2] === '*') return '';
  const scheme = m[1] === '*' ? 'https' : m[1];
  return `${scheme}://${m[2]}${(m[3] || '/').replace(/\*.*$/, '')}`;
}
