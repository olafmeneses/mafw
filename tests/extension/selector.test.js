import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

import "../../extension/src/shared/selector.js";
import "../../extension/src/shared/context.js";

const S = globalThis.__mafwShared;

function dom(body) {
  const { document } = parseHTML(`<!doctype html><html><head></head><body>${body}</body></html>`);
  return document;
}
function unique(doc, sel, el) {
  const list = doc.querySelectorAll(sel);
  return list.length === 1 && list[0] === el;
}

test("hashed tokens are recognised", () => {
  for (const c of ["css-1x2y3z", "sc-bdVaJa", "_a1b2c", "Button_primary__3xYz1", "x1n2onr6", "kUEBhP", "jss123",
    "svelte-1abc9z", "a8f3e2d1c9b7e6f5a4", "post-1234567"]) {
    assert.equal(S.stableClass(c), false, c);
  }
  for (const c of ["card", "nav-item", "btn-primary", "item2", "col-md-6", "grid-cols-12", "w-[320px]", "bg-[#1a2b3c]",
    "MuiButton-root", "navItem", "myNavBar", "h1", "mt-10"]) {
    assert.equal(S.stableClass(c), true, c);
  }
});

test("generated ids are rejected", () => {
  for (const id of [":r1:", "«r2»", "ember123", "react-select-3-input", "radix-:R1:", "post-8812345", "a7f3c9e2b1",
    "9abc", "mwBg", "mwAQ", "headlessui-menu-button-1", "el12", "f3a9b0c2-11aa-4bb2-9cc3-1234567890ab"]) {
    assert.equal(S.stableId(id), false, id);
  }
  for (const id of ["content", "main-nav", "comments", "search_input", "player", "mw-content-text", "firstHeading"]) {
    assert.equal(S.stableId(id), true, id);
  }
});

test("prefers a stable id", () => {
  const doc = dom(`<div id="content"><p class="x">a</p></div>`);
  const el = doc.getElementById("content");
  assert.equal(S.selector(el).selector, "#content");
});

test("skips a generated id and uses data-testid", () => {
  const doc = dom(`<button id=":r7:" data-testid="subscribe" class="css-1x2y3z">Sub</button><button>b</button>`);
  const el = doc.querySelector("button");
  const r = S.selector(el);
  assert.equal(r.selector, '[data-testid="subscribe"]');
  assert.ok(!r.altSelectors.some((s) => s.includes("css-") || s.includes(":r7:")));
});

test("never uses hashed classes", () => {
  const doc = dom(`<div class="sc-abc kUEBhP"><span class="css-9xk2l1 _q1w2e">a</span></div>
    <div class="sc-abc kUEBhP"><span class="css-9xk2l1 _q1w2e">b</span></div>`);
  const el = doc.querySelectorAll("span")[1];
  const r = S.selector(el);
  assert.ok(unique(doc, r.selector, el), r.selector);
  for (const s of [r.selector, ...r.altSelectors]) assert.ok(!/css-|sc-|_q1w2e|kUEBhP/.test(s), s);
});

test("uses stable classes and aria-label", () => {
  const doc = dom(`<nav class="sidebar"><a class="item" aria-label="Home" href="/">H</a><a class="item" href="/x">X</a></nav>`);
  const el = doc.querySelector("a");
  const r = S.selector(el);
  assert.ok(unique(doc, r.selector, el), r.selector);
  assert.match(r.selector, /aria-label="Home"|href="\/"/);
});

test("result is always unique, falls back to nth-of-type", () => {
  const doc = dom(`<div><div><span>a</span><span>b</span><span>c</span></div></div><div><div><span>d</span></div></div>`);
  for (const el of doc.querySelectorAll("span")) {
    const r = S.selector(el);
    assert.ok(unique(doc, r.selector, el), r.selector);
  }
});

test("custom elements and boolean attributes", () => {
  const doc = dom(`<ytd-rich-shelf-renderer is-shorts></ytd-rich-shelf-renderer><ytd-rich-shelf-renderer></ytd-rich-shelf-renderer>`);
  const el = doc.querySelector("[is-shorts]");
  assert.equal(S.selector(el).selector, "ytd-rich-shelf-renderer[is-shorts]");
});

test("same-kind generalisation", () => {
  const doc = dom(`<div id="contents">
    <ytd-rich-section-renderer><ytd-rich-shelf-renderer is-shorts class="style-scope"></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
    <ytd-rich-item-renderer class="style-scope"></ytd-rich-item-renderer>
    <ytd-rich-item-renderer class="style-scope"></ytd-rich-item-renderer>
    <ytd-rich-section-renderer><ytd-rich-shelf-renderer is-shorts class="style-scope"></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
    <ytd-rich-section-renderer><ytd-rich-shelf-renderer class="style-scope"></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
    <ytd-rich-section-renderer><ytd-rich-shelf-renderer is-shorts class="style-scope"></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
  </div>`);
  const picked = Array.from(doc.querySelectorAll("[is-shorts]")).slice(0, 2);
  const common = S.commonSelector(picked);
  const matched = doc.querySelectorAll(common);
  assert.ok(picked.every((e) => Array.from(matched).includes(e)), common);
  assert.ok(matched.length <= 3, `${common} matched ${matched.length}`);
  const r = S.selectorFor(picked);
  assert.equal(r.altSelectors[0], common);
  assert.equal(doc.querySelectorAll(r.selector).length, 2);
});

test("generalisation over list items stays inside their list", () => {
  const doc = dom(`<ul class="feed"><li class="post">1</li><li class="post">2</li><li class="post">3</li></ul>
    <ul class="ads"><li class="post">x</li><li class="post">y</li></ul>`);
  const lis = doc.querySelectorAll(".feed li");
  const common = S.commonSelector([lis[0], lis[2]]);
  const matched = doc.querySelectorAll(common);
  assert.ok(matched.length >= 2 && matched.length <= 3, `${common} matched ${matched.length}`);
});

test("weird DOMs never throw", () => {
  const doc = dom(`<svg class="icon"><g><path d="M0 0"/></g></svg>
    <my-el:thing id="a:b.c" class="x:y [weird] 0lead"></my-el:thing>
    <div id="1two" class="--x"></div><div data-foo='{"a":1}'></div>
    <p id="dup">a</p><p id="dup">b</p>`);
  for (const el of doc.querySelectorAll("*")) {
    const r = S.selector(el);
    assert.equal(typeof r.selector, "string");
    if (r.selector) assert.doesNotThrow(() => doc.querySelectorAll(r.selector), r.selector);
  }
  assert.deepEqual(S.selector(null), { selector: "", altSelectors: [] });
  assert.equal(S.commonSelector([]), "");
  const dups = doc.querySelectorAll("p");
  assert.ok(unique(doc, S.selector(dups[1]).selector, dups[1]));
});

test("cssEscape handles leading digits and specials", () => {
  assert.equal(S.cssEscape("1a"), "\\31 a");
  assert.equal(S.cssEscape("a:b"), "a\\:b");
  assert.equal(S.cssEscape("-"), "\\-");
});

test("skeleton strips scripts and summarises repeats", () => {
  const items = Array.from({ length: 40 }, (_, i) => `<li class="item">Item ${i}</li>`).join("");
  const doc = dom(`<script>var x=1</script><style>.a{}</style><!-- c --><main id="m"><ul>${items}</ul>
    <svg><path d="M0 0 L 10 10"/></svg></main>`);
  const sk = S.skeleton(doc.body, 25000);
  assert.ok(!sk.includes("var x") && !sk.includes(".a{}") && !sk.includes("<!--") && !sk.includes("M0 0"));
  assert.match(sk, /…\(\+37 more li\.item\)/);
  assert.match(sk, /<main id="m">/);
});

test("skeleton respects its budget on a huge page", () => {
  let html = "";
  for (let i = 0; i < 3000; i++) html += `<div class="r${i % 7 ? "a" : "b"}-${i}"><span>text ${i}</span><b>x</b></div>`;
  const doc = dom(html);
  const sk = S.skeleton(doc.body, 25000);
  assert.ok(sk.length <= 25000, String(sk.length));
});

test("speed: median selector CPU time under 50 ms in linkedom", () => {
  let html = "";
  for (let i = 0; i < 400; i++) html += `<section class="card"><h2 class="title">T${i}</h2><div class="meta"><a href="/u/${i}">u</a><span class="css-x9k2m1">s</span></div></section>`;
  const doc = dom(html);
  const els = doc.querySelectorAll(".meta span");
  // Exclude time descheduled on busy machines and absorb outliers from compilation and GC.
  const batches = Array.from({length:7}, (_, batch) => {
    const start = process.cpuUsage();
    for (let i = 0; i < 5; i++) S.selector(els[(batch*5+i)*11]);
    const used = process.cpuUsage(start);
    return (used.user + used.system)/5000;
  });
  const median = batches.sort((a,b) => a-b)[3];
  assert.ok(median < 50, `${median.toFixed(2)} ms`);
});
