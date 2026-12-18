// Unit tests for the pure parts of the extension core (no browser).
// Run: node --test tests/extension/unit.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesPattern, changeMatchesUrl } from '../../extension/src/bg/match.js';
import { retarget } from '../../extension/src/popup/diff.js';
import { setupHelp } from '../../extension/src/popup/setup-help.js';
import { badgeFor } from '../../extension/src/bg/badge.js';
import { hash, changeCode, checkerCode, suppressCheck, cssOnly, takeBackCode } from '../../extension/src/bg/code.js';

test('popup source setup keeps its npm commands', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));
  const help = setupHelp(manifest, 'Linux x86_64');
  assert.match(help.missing, /Node 22\.12/);
  assert.equal(help.installCommand, 'npm run setup');
  assert.equal(help.startCommand, 'npm start');
  assert.equal(help.voiceCommand, 'npm run mafw -- setup-voice');
  assert.equal(help.downloads, undefined);
});

test('popup desktop setup points to the installer and platform-specific voice wrapper', () => {
  const version = '0.3.0';
  const platforms = [['MacIntel', '.command'], ['Win32', '.cmd'], ['Linux x86_64', '.sh']];
  for (const [platform, suffix] of platforms) {
    for (const version_name of [version + ' (e9a9a0ecf71c)', version + ' (local)', version + ' desktop']) {
      const help = setupHelp({ version, version_name }, platform);
      assert.match(help.stopped, /Run MAFW Setup again/);
      assert.match(help.missing, /Finish setup\.html/);
      assert.equal(help.downloads, 'https://github.com/olafmeneses/mafw/releases/tag/v' + version);
      assert.ok(help.voice.includes('setup-voice' + suffix + ' in the installed MAFW folder'));
      assert.equal(help.installCommand, undefined);
      assert.equal(help.startCommand, undefined);
      assert.equal(help.voiceCommand, undefined);
    }
  }
});

// Runtime files are classic-script fragments; evaluate them and pull out their functions.
const runtime = (files, names) => {
  const src = files.map((f) => readFileSync(new URL(`../../extension/src/runtime/${f}.js`, import.meta.url), 'utf8')).join('\n');
  return new Function(`${src}\nreturn { ${names.join(', ')} };`)();
};
const { evaluateAssertions, isVisible } = runtime(['assert'], ['evaluateAssertions', 'isVisible']);
const { cleanHtml, toJsonSafe } = runtime(['assert', 'inspect'], ['cleanHtml', 'toJsonSafe']);

// A fake page: elements by selector, with visibility/text/style.
function fakeEnv(page) {
  return {
    all(sel) {
      if (sel.startsWith('!')) throw new SyntaxError('bad selector');
      return page[sel] ?? [];
    },
    visible: (el) => el.visible,
    text: (el) => el.text,
    style: (el, prop) => el.style[prop],
    js: (body) => new Function(body)(),
  };
}

test('assertions: pass and fail details', async () => {
  const env = fakeEnv({
    '.ad': [{ visible: false }, { visible: true }],
    '.gone': [],
    '.btn': [{ visible: false }, { visible: true }],
    h1: [{ text: '  Inbox \n (3) ', style: { width: '180px', display: 'none' } }],
  });
  const check = async (a) => (await evaluateAssertions([a], env))[0]?.detail ?? null;
  assert.equal(await check({ hidden: '.gone' }), null);
  assert.equal(await check({ hidden: '.ad' }), '1 visible match');
  assert.equal(await check({ visible: '.btn' }), null);
  assert.equal(await check({ visible: '.gone' }), 'no matches');
  assert.equal(await check({ exists: '.ad' }), null);
  assert.equal(await check({ exists: '.ad', min: 3 }), '2 matches, want at least 3');
  assert.equal(await check({ exists: '.ad', max: 1 }), '2 matches, want at most 1');
  assert.equal(await check({ absent: '.gone' }), null);
  assert.equal(await check({ absent: 'h1' }), '1 match');
  assert.equal(await check({ text: 'h1', includes: 'Inbox (3)' }), null);
  assert.equal(await check({ text: 'h1', includes: 'Sent' }), 'text is "Inbox (3)"');
  assert.equal(await check({ style: 'h1', prop: 'width', max: 200 }), null);
  assert.equal(await check({ style: 'h1', prop: 'width', max: 100 }), 'width is 180, want at most 100');
  assert.equal(await check({ style: 'h1', prop: 'display', equals: 'none' }), null);
  assert.equal(await check({ style: 'h1', prop: 'display', max: 1 }), 'display is "none"');
  assert.equal(await check({ js: 'return 1 + 1 === 2' }), null);
  assert.equal(await check({ js: 'return Promise.resolve(0)' }), 'returned a falsy value');
  assert.equal(await check({ js: 'throw new TypeError("x")' }), 'threw TypeError: x');
  assert.equal(await check({ hidden: '!bad' }), 'invalid selector !bad');
  assert.match(await check({ hidden: '.a', visible: '.b' }), /^needs exactly one of/);
  assert.match(await check({}), /^needs exactly one of/);
});

test('assertions: failures keep index and assertion', async () => {
  const list = [{ absent: '.gone' }, { exists: '.gone' }];
  assert.deepEqual(await evaluateAssertions(list, fakeEnv({})), [{ index: 1, assertion: list[1], detail: '0 matches, want at least 1' }]);
});

test('visibility rules', () => {
  const el = (style, rect = { width: 10, height: 10 }, parent = null) =>
    ({ nodeType: 1, isConnected: true, style, parentElement: parent, getBoundingClientRect: () => rect });
  const shown = { display: 'block', visibility: 'visible', opacity: '1' };
  const styleOf = (e) => e.style;
  assert.equal(isVisible(el(shown), styleOf), true);
  assert.equal(isVisible({ ...el(shown), isConnected: false }, styleOf), false);
  assert.equal(isVisible(el({ ...shown, visibility: 'hidden' }), styleOf), false);
  assert.equal(isVisible(el(shown, { width: 10, height: 0 }), styleOf), false);
  assert.equal(isVisible(el(shown, undefined, el({ ...shown, opacity: '0' })), styleOf), false);
  assert.equal(isVisible(el(shown, undefined, el({ ...shown, display: 'none' })), styleOf), false);
  // visibility is inherited, so a visible child of a visibility:hidden parent shows
  assert.equal(isVisible(el(shown, undefined, el({ ...shown, visibility: 'hidden' })), styleOf), true);
});

// Tiny DOM-shaped objects for the cleaner.
const text = (data) => ({ nodeType: 3, data });
const comment = (data) => ({ nodeType: 8, data });
const node = (name, attrs = {}, ...childNodes) =>
  ({ nodeType: 1, nodeName: name.toUpperCase(), attributes: Object.entries(attrs).map(([n, value]) => ({ name: n, value })), childNodes });

test('cleanHtml drops noise and trims attributes', () => {
  const tree = node('div', { id: 'app', class: 'a b', style: 'color:red', onclick: 'x()', 'data-testid': 'main', 'data-long': 'x'.repeat(60), 'aria-label': 'Main' },
    comment('hi'),
    node('script', {}, text('alert(1)')),
    node('style', {}, text('.a{}')),
    node('noscript', {}, text('enable js')),
    text('\n   Hello\n   world   '),
    node('img', { src: `data:image/png;base64,${'A'.repeat(500)}`, alt: 'Logo', width: '20' }),
    node('svg', { class: 'icon', viewBox: '0 0 24 24' }, node('path', { d: 'M0 0L10 10' })),
    node('a', { href: `https://example.com/${'p'.repeat(200)}`, target: '_blank' }, text('y'.repeat(300))),
  );
  const out = cleanHtml(tree);
  assert.equal(out, `<div id="app" class="a b" data-testid="main" data-long="${'x'.repeat(40)}…" aria-label="Main">`
    + ' Hello world <img src="data:…" alt="Logo"><svg class="icon"></svg>'
    + `<a href="https://example.com/${'p'.repeat(80)}…">${'y'.repeat(200)}…</a></div>`);
});

test('cleanHtml escapes and caps at max', () => {
  assert.equal(cleanHtml(node('p', { title: 'a "q" & b' }, text('1 < 2 & 3'))), '<p title="a &quot;q&quot; &amp; b">1 &lt; 2 &amp; 3</p>');
  const long = node('ul', {}, ...Array.from({ length: 100 }, (_, i) => node('li', {}, text(`item ${i}`))));
  const out = cleanHtml(long, 200);
  assert.ok(out.endsWith('\n<!-- truncated -->'));
  assert.equal(out.length, 200 + '\n<!-- truncated -->'.length);
});

test('toJsonSafe handles undefined, cycles, maps, errors, functions', () => {
  const cyc = { a: 1 };
  cyc.self = cyc;
  assert.deepEqual(toJsonSafe({ u: undefined, n: NaN, f() {}, cyc, m: new Map([['k', 1]]), s: new Set([1, 2]), e: new Error('x') }),
    { u: null, n: 'NaN', f: '[Function f]', cyc: { a: 1, self: '[Circular]' }, m: { k: 1 }, s: [1, 2], e: 'Error: x' });
});

test('match patterns', () => {
  assert.ok(matchesPattern('https://www.youtube.com/*', 'https://www.youtube.com/watch?v=1'));
  assert.ok(!matchesPattern('https://www.youtube.com/*', 'http://www.youtube.com/'));
  assert.ok(matchesPattern('*://*.example.com/*', 'http://example.com/a'));
  assert.ok(matchesPattern('*://*.example.com/*', 'https://a.b.example.com/'));
  assert.ok(!matchesPattern('*://*.example.com/*', 'https://notexample.com/'));
  assert.ok(matchesPattern('http://127.0.0.1/*', 'http://127.0.0.1:8080/x'));
  assert.ok(matchesPattern('http://127.0.0.1:8080/*', 'http://127.0.0.1:8080/x'));
  assert.ok(!matchesPattern('http://127.0.0.1:8080/*', 'http://127.0.0.1:9090/x'));
  assert.ok(matchesPattern('https://site.com/inbox*', 'https://site.com/inbox/3'));
  assert.ok(!matchesPattern('https://site.com/inbox*', 'https://site.com/sent'));
  assert.ok(matchesPattern('<all_urls>', 'https://x.org/'));
  assert.ok(!matchesPattern('not a pattern', 'https://x.org/'));
  const c = { matches: ['https://site.com/*'], excludeMatches: ['https://site.com/admin*'] };
  assert.ok(changeMatchesUrl(c, 'https://site.com/home#top'));
  assert.ok(!changeMatchesUrl(c, 'https://site.com/admin/users'));
});

test('badge: broken beats review beats count; old-version results ignored', () => {
  const url = 'https://site.com/';
  const c = (id, over = {}) => ({ id, matches: ['https://site.com/*'], enabled: true, version: 2, status: 'ok', ...over });
  assert.deepEqual(badgeFor(url, []).text, '');
  assert.equal(badgeFor(url, [c('a'), c('b'), c('x', { enabled: false }), c('y', { matches: ['https://other.com/*'] })]).text, '2');
  assert.equal(badgeFor(url, [c('a', { status: 'review' })]).text, '•');
  assert.equal(badgeFor(url, [c('a', { status: 'review' }), c('b')], { b: { status: 'fail', version: 2 } }).text, '!');
  assert.equal(badgeFor(url, [c('a')], { a: { status: 'error', version: 1 } }).text, '1');
});

test('change code wraps the script and names it for error attribution', () => {
  const code = changeCode({ prelude: '/*prelude*/' }, 'site.com--x', 'return 1', { suppressToken: 'tok' });
  assert.ok(code.startsWith(`if (!${suppressCheck('site.com--x', 'tok')}) (() => {`));
  assert.ok(!changeCode({ prelude: '' }, 'site.com--x', 'return 1').includes('mafw:suppress'), 'drafts are never suppressed');
  assert.match(code, /async \(\) => \{\nreturn 1\n\}/);
  assert.ok(code.endsWith('//# sourceURL=mafw/site.com--x.js'));
  assert.notEqual(hash('a'), hash('b'));
  assert.equal(hash('abc'), hash('abc'));
});

test('preview suppression needs the change\'s token: a page cannot forge it', () => {
  const store = new Map();
  const sessionStorage = { getItem: (k) => store.get(k) ?? null };
  const suppressed = (token) => new Function('sessionStorage', `return ${suppressCheck('site.com--x', token)}`)(sessionStorage);
  const until = Date.now() + 30000;
  assert.equal(suppressed('tok'), false, 'no flag');
  store.set('mafw:suppress', JSON.stringify({ changeId: 'site.com--x', until })); // the old, unsigned flag
  assert.equal(suppressed('tok'), false);
  store.set('mafw:suppress', JSON.stringify({ changeId: 'site.com--x', until: 9e15, sig: 'guess' }));
  assert.equal(suppressed('tok'), false);
  store.set('mafw:suppress', JSON.stringify({ changeId: 'site.com--x', until, sig: 'tok' }));
  assert.equal(suppressed('tok'), true);
  assert.equal(suppressed('rotated'), false, 'a token read during a preview is dead after rotation');
  store.set('mafw:suppress', JSON.stringify({ changeId: 'site.com--y', until, sig: 'tok' }));
  assert.equal(suppressed('tok'), false, 'other change');
  store.set('mafw:suppress', JSON.stringify({ changeId: 'site.com--x', until: Date.now() - 1, sig: 'tok' }));
  assert.equal(suppressed('tok'), false, 'expired');
  const check = checkerCode({ prelude: '', assert: '', checker: '' }, { changeId: 'site.com--x', version: 1, check: {}, suppressToken: 'tok' });
  assert.match(check, /const SUPPRESSED = \(\(\) => \{ 'use strict';/);
  const preview = checkerCode({ prelude: '', assert: '', checker: '' }, { changeId: 'site.com--x', version: 1, check: {}, previewId: 'p', suppressToken: 'tok' });
  assert.match(preview, /const SUPPRESSED = false;/);
});

test('undo in place: only mafw.css scripts count as css-only; takeBack needs a runtime that knows remove', () => {
  assert.equal(cssOnly('/* mafw-fake: {"a":1} */\nmafw.css("a{color:red!important}");\n'), true);
  assert.equal(cssOnly("mafw.css(`.a{x:1}\n.b{y:2}`);\nmafw.css('c' + 'd')"), true);
  assert.equal(cssOnly('mafw.css(`${x}`)'), false);
  assert.equal(cssOnly('mafw.each(".a", (el) => el.remove());'), false);
  assert.equal(cssOnly('mafw.css("a{}"); document.body.append(1)'), false);
  assert.equal(cssOnly(null), false);
  const run = (core) => { const g = {}; if (core) g[Symbol.for('mafw.core')] = core; return new Function('globalThis', `return ${takeBackCode(['x', 'draft--1'])}`)(g); };
  assert.equal(run(null), true, 'nothing ran in this world');
  assert.equal(run({}), false, 'old runtime: reload instead');
  const removed = [];
  assert.equal(run({ remove: (id) => removed.push(id) }), true);
  assert.deepEqual(removed, ['x', 'draft--1']);
});

test('repair summary collapses only an identical style retargeted in both script and check', () => {
  const change = sel => ({ script: 'mafw.css("' + sel + '{display:none}");', check: { assert: [{ hidden: sel }] } });
  const a = change('.ad'), b = change('.promotion');
  assert.deepEqual(retarget(a, b), {from:'.ad', to:'.promotion'});
  assert.equal(retarget(a, {...b, check:a.check}), null);
  assert.equal(retarget(a, {...b, script:b.script + ' run();'}), null);
  assert.equal(retarget(a, {...b, script:b.script.replace('none','block')}), null);
});
