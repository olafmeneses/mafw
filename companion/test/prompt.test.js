import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt } from '../src/prompt.js';

const element = {
  selector: 'ytd-rich-shelf-renderer[is-shorts]', altSelectors: ['#contents > ytd-rich-section-renderer'], label: 'ytd-rich-shelf-renderer “Shorts”',
  tag: 'ytd-rich-shelf-renderer', text: 'Shorts', outerHTML: '<ytd-rich-shelf-renderer is-shorts="">' + 'x'.repeat(5000) + '</ytd-rich-shelf-renderer>',
  ancestors: ['ytd-app', 'ytd-browse'], rect: { x: 10, y: 300, width: 1200, height: 420 }, styles: { display: 'block' },
};
const current = {
  change: { id: 'youtube.com--hide-shorts', name: 'Hide Shorts', prompt: 'hide shorts', version: 3, matches: ['https://www.youtube.com/*'], excludeMatches: [], world: 'USER_SCRIPT', runAt: 'document_idle' },
  script: "mafw.css('ytd-rich-shelf-renderer[is-shorts]{display:none!important}');",
  check: { assert: [{ hidden: 'ytd-rich-shelf-renderer[is-shorts]' }] },
};
const base = {
  prompt: 'hide the shorts shelf', url: 'https://www.youtube.com/', title: 'YouTube', elements: [element],
  page: { viewport: { w: 1280, h: 800 }, skeleton: '<ytd-app>' + 'y'.repeat(40000) + '</ytd-app>' }, screenshot: 'screenshot.png',
  others: [{ id: 'youtube.com--hide-comments', name: 'Hide comments', script: "mafw.css('#comments{display:none!important}')" }],
};

function sane(p) {
  assert.doesNotMatch(p, /undefined|\[object Object\]|[^|]null/);
  for (const must of ['mafw.css(text)', '"assert"', 'Stable selectors', 'mafw preview', 'mafw done', 'draft/script.js', 'Hide comments']) assert.ok(p.includes(must), must);
  assert.ok(p.length < 45000, `prompt is ${p.length} chars`);
}

test('create prompt: words, elements, page, files, workflow; big inputs clipped', () => {
  const p = buildPrompt('create', base);
  sane(p);
  assert.match(p, /"hide the shorts shelf"/);
  assert.match(p, /selector: ytd-rich-shelf-renderer\[is-shorts\]/);
  assert.match(p, /"matches": \["https:\/\/www\.youtube\.com\/\*"\]/);
  assert.match(p, /screenshot\.png/);
  assert.ok(!p.includes('x'.repeat(3001)), 'element html clipped to 3000');
  assert.ok(!p.includes('y'.repeat(25001)), 'skeleton clipped to 25000');
  assert.doesNotMatch(p, /Change as little/);
});

test('edit prompt includes the current files and the request', () => {
  const p = buildPrompt('edit', { ...base, current });
  sane(p);
  assert.match(p, /Change to update: "Hide Shorts" \(youtube\.com--hide-shorts, version 3\)/);
  assert.match(p, /\{"assert":\[\{"hidden":"ytd-rich-shelf-renderer\[is-shorts\]"\}\]\}/);
  assert.match(p, /Keep what the user did not ask to change/);
});

test('repair prompt: failure, last working version, minimal change, live selectors', () => {
  const p = buildPrompt('repair', {
    ...base, prompt: 'Repair "Hide Shorts"', elements: undefined, screenshot: null, current,
    failure: { status: 'fail', url: 'https://www.youtube.com/', failures: [{ index: 0, assertion: { hidden: 'ytd-rich-shelf-renderer[is-shorts]' }, detail: '1 visible match' }] },
    live: { queries: [{ selector: 'ytd-rich-shelf-renderer[is-shorts]', count: 1, matches: [{ tag: 'ytd-rich-shelf-renderer', visible: true, text: 'Shorts' }] }] },
  });
  sane(p);
  assert.match(p, /stopped working/);
  assert.match(p, /1 visible match/);
  assert.match(p, /worked until the site changed/);
  assert.match(p, /Change as little as possible/);
  assert.match(p, /ytd-rich-shelf-renderer\[is-shorts\]: 1 match\n {2}<ytd-rich-shelf-renderer> visible "Shorts"/);
  assert.doesNotMatch(p, /Picked elements/);
});
