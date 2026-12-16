// Fake web app for the e2e tests: a "video site" with two DOM versions (v1, v2) that differ like a real
// redesign, so a change written against v1 breaks on v2.
//
//   startFixtureServer() -> { port, origin, altOrigin, url(path), setVersion(n), version, close() }
//   node tests/fixtures/server.js [port]      (standalone, prints the URL)
//
// Version: server-wide, switch with `POST /__version/2` (or setVersion(2)); a `?v=2` query or a `fxv=2`
// cookie overrides it per request.
//
// Routes
//   /            SPA shell, "Home" route (feed + shorts shelf). Links with data-spa navigate with pushState.
//   /library     SPA shell, "Library" route (another list + shorts shelf, re-rendered on navigation).
//   /csp         strict CSP page (`script-src 'self'`): its inline script is blocked, app.js still runs.
//   /plain       tiny page with nothing special (used on the alt origin for the "no matching change" test).
//   /app.js      the SPA router (same-origin script, allowed by the CSP).
//
// What changes in v2 (a "site update"):
//   promo banner   v1 <div id="promo-banner" class="promo sticky-promo css-1x2y3z">
//                  v2 <div id="top-offer" class="offer-strip is-sticky css-9q8w7e">        (new id, classes)
//   header button  v1 <button class="btn subscribe-btn">   v2 <button class="button follow-button">
//   shorts shelf   v1 <section class="shorts-shelf"> inside <main>
//                  v2 <section class="reel-shelf"> moved into <aside class="side-nav">  (moved container)
//   sidebar        v1 <aside class="sidebar">            v2 <aside class="side-nav">
//   feed           v1 <ul class="feed-list"><li class="feed-item">  v2 <div class="stream"><article class="stream-card">
// Texts stay the same across versions (as on real sites), which is what a repair can key on.

import http from 'node:http';
import { pathToFileURL } from 'node:url';

const FEED = ['How to fold a fitted sheet', 'Ten minutes of rain on a tin roof', 'Building a desk from one plank',
  'Why trains are late in autumn', 'Cooking rice without a cooker', 'A walk through an empty mall'];
const LIBRARY = ['Watch later', 'Liked videos', 'Your clips'];
const SHORTS = ['Cat vs cucumber', 'One-second pasta', 'Tiny horse'];
export const BANNER_TEXT = 'Get Premium: three months free';

const CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.4 system-ui, sans-serif; color: #222; background: #fafafa; }
  header.topbar, header.masthead { display: flex; gap: 8px; align-items: center; padding: 8px 16px; background: #fff; border-bottom: 1px solid #ddd; height: 52px; }
  header .logo { font-weight: 700; margin-right: auto; }
  header button { padding: 6px 12px; border-radius: 6px; border: 1px solid #ccc; background: #fff; cursor: pointer; }
  .sticky-promo, .is-sticky { position: sticky; top: 0; z-index: 10; padding: 12px 16px; background: #ffe9a8; color: #222; font-weight: 600; }
  .layout { display: flex; min-height: 600px; }
  aside { width: 220px; flex: none; padding: 12px; border-right: 1px solid #ddd; background: #fff; }
  aside nav a { display: block; padding: 6px 4px; color: #222; text-decoration: none; }
  main { flex: 1; padding: 16px; }
  .shorts-shelf, .reel-shelf { display: flex; gap: 8px; padding: 8px; margin-bottom: 16px; background: #eee; border-radius: 8px; }
  .short, .reel { width: 90px; height: 140px; background: #ccc; border-radius: 6px; padding: 4px; font-size: 12px; }
  .feed-list { list-style: none; padding: 0; margin: 0; }
  .feed-item, .stream-card { padding: 12px; margin-bottom: 8px; background: #fff; border: 1px solid #e3e3e3; border-radius: 8px; }
  .library-list li { padding: 6px 0; }
`;

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// Route content, rendered on the server for the first load and by app.js after pushState.
// Kept as data so both renderers agree.
function shelfHtml(v) {
  const cls = v === 2 ? 'reel-shelf' : 'shorts-shelf';
  const item = v === 2 ? 'reel' : 'short';
  return `<section class="${cls}" aria-label="Shorts">${SHORTS.map((t) => `<div class="${item}">${esc(t)}</div>`).join('')}</section>`;
}
function routeHtml(route, v) {
  if (route === '/library') {
    return `<h1>Library</h1>${v === 2 ? '' : shelfHtml(v)}<ul class="library-list">${LIBRARY.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;
  }
  const feed = v === 2
    ? `<div class="stream">${FEED.map((t) => `<article class="stream-card">${esc(t)}</article>`).join('')}</div>`
    : `<ul class="feed-list">${FEED.map((t) => `<li class="feed-item">${esc(t)}</li>`).join('')}</ul>`;
  return `<h1>Home</h1>${v === 2 ? '' : shelfHtml(v)}${feed}`;
}

function shell(route, v) {
  const header = v === 2
    ? `<header class="masthead"><span class="logo">ClipTube</span><button class="button" id="menu">Menu</button><button class="button follow-button">Subscribe</button><button class="button upload-button">Upload</button></header>`
    : `<header class="topbar"><span class="logo">ClipTube</span><button class="btn" id="menu-btn">Menu</button><button class="btn subscribe-btn">Subscribe</button><button class="btn upload-btn">Upload</button></header>`;
  const banner = v === 2
    ? `<div id="top-offer" class="offer-strip is-sticky css-9q8w7e">${BANNER_TEXT}</div>`
    : `<div id="promo-banner" class="promo sticky-promo css-1x2y3z">${BANNER_TEXT}</div>`;
  const navLinks = `<nav><a href="/" data-spa>Home</a><a href="/library" data-spa>Library</a><a href="/csp">Strict page</a></nav>`;
  // v2 moves the shorts shelf out of <main> into the side nav.
  const aside = v === 2
    ? `<aside class="side-nav">${navLinks}${shelfHtml(2)}</aside>`
    : `<aside class="sidebar">${navLinks}</aside>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ClipTube · ${route === '/library' ? 'Library' : 'Home'}</title>
<style>${CSS}</style></head><body data-version="${v}">
${header}${banner}<div class="layout">${aside}<main id="content">${routeHtml(route, v)}</main></div>
<script src="/app.js?v=${v}"></script></body></html>`;
}

function cspPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Strict page</title><style>${CSS}</style></head><body>
<div id="csp-banner" class="sticky-promo">This page forbids inline scripts</div>
<main id="content"><h1>Strict</h1><p class="note">Content-Security-Policy: script-src 'self'</p></main>
<script>window.__inlineRan = true;</script>
<script src="/app.js?csp=1"></script></body></html>`;
}

function plainPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plain</title></head><body>
<h1>Plain page</h1><p id="para">Nothing to change here.</p>${Array.from({ length: 200 }, (_, i) => `<div class="row">row ${i}</div>`).join('')}
</body></html>`;
}

// Client side: SPA router. Same data as the server renderer, embedded as JSON.
function appJs(v) {
  return `(() => {
  window.__appRan = true;
  const V = ${v};
  const FEED = ${JSON.stringify(FEED)}, LIBRARY = ${JSON.stringify(LIBRARY)}, SHORTS = ${JSON.stringify(SHORTS)};
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  ${shelfHtml.toString()}
  ${routeHtml.toString()}
  const main = document.getElementById('content');
  if (!main || location.pathname === '/csp') return;
  function render(path) {
    const route = path === '/library' ? '/library' : '/';
    // Replace the whole route subtree, like a framework re-render.
    const fresh = document.createElement('main');
    fresh.id = 'content';
    fresh.innerHTML = routeHtml(route, V);
    document.getElementById('content').replaceWith(fresh);
    document.title = 'ClipTube · ' + (route === '/library' ? 'Library' : 'Home');
    window.__routeRenders = (window.__routeRenders || 0) + 1;
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[data-spa]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    if (a.getAttribute('href') === location.pathname) return;
    history.pushState({}, '', a.getAttribute('href'));
    render(location.pathname);
  });
  window.addEventListener('popstate', () => render(location.pathname));
  window.__spaNavigate = (p) => { history.pushState({}, '', p); render(location.pathname); };
})();`;
}

function cookieVersion(req) {
  const m = /(?:^|;\s*)fxv=(\d)/.exec(req.headers.cookie || '');
  return m ? Number(m[1]) : null;
}

export function startFixtureServer({ port = 0, host = '127.0.0.1' } = {}) {
  const state = { version: 1, hits: [] };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    state.hits.push(u.pathname);
    const qv = u.searchParams.get('v');
    const v = qv === '1' || qv === '2' ? Number(qv) : cookieVersion(req) || state.version;
    const send = (code, type, body, extra = {}) => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...extra });
      res.end(body);
    };
    const vm = /^\/__version\/(\d)$/.exec(u.pathname);
    if (vm && req.method === 'POST') { state.version = Number(vm[1]); return send(200, 'application/json', JSON.stringify({ version: state.version })); }
    if (u.pathname === '/__version') return send(200, 'application/json', JSON.stringify({ version: state.version }));
    if (u.pathname === '/app.js') return send(200, 'text/javascript', appJs(v));
    if (u.pathname === '/csp') {
      return send(200, 'text/html; charset=utf-8', cspPage(), { 'content-security-policy': "script-src 'self'; object-src 'none'" });
    }
    if (u.pathname === '/plain') return send(200, 'text/html; charset=utf-8', plainPage());
    if (u.pathname === '/' || u.pathname === '/library') return send(200, 'text/html; charset=utf-8', shell(u.pathname, v));
    if (u.pathname === '/favicon.ico') return send(204, 'image/x-icon', '');
    return send(404, 'text/plain', 'not found');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const p = server.address().port;
      resolve({
        port: p,
        origin: `http://127.0.0.1:${p}`,
        // Same server, other host name = other origin/site ("localhost"), for "no matching change" pages.
        altOrigin: `http://localhost:${p}`,
        url: (path = '/') => `http://127.0.0.1:${p}${path}`,
        setVersion(n) { state.version = n; },
        get version() { return state.version; },
        hits: state.hits,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const s = await startFixtureServer({ port: Number(process.argv[2] || 0) });
  console.log(`fixture site on ${s.origin} (v1; POST /__version/2 to switch)`);
}
