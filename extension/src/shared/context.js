// ElementContext / PageContext builders.
// Classic-script safe like selector.js; load selector.js first. Fills globalThis.__mafwShared.
(function () {
  "use strict";
  const NS = (globalThis.__mafwShared = globalThis.__mafwShared || {});
  if (NS.elementContext) return;

  const DROP = new Set(["script", "style", "noscript", "template", "link", "meta", "base", "title", "head"]);
  const VOID = new Set(["area", "br", "col", "embed", "hr", "img", "input", "source", "track", "wbr"]);
  const KEEP_ATTRS_SKELETON = /^(id|class|role|name|type|href|for|title|alt|placeholder|aria-label|aria-labelledby|aria-hidden|hidden|data-[\w-]+|is-[\w-]+|itemprop|lang|dir|open)$/;
  const LABEL_TEXT_TAGS = new Set(["button", "a", "h1", "h2", "h3", "h4", "h5", "h6", "label", "summary", "option", "th", "li"]);

  function tagOf(el) { return (el.localName || el.tagName || "").toLowerCase(); }
  function squash(s) { return String(s || "").replace(/\s+/g, " ").trim(); }
  function cut(s, n) { return s.length > n ? s.slice(0, Math.max(0, n - 1)) + "…" : s; }
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function escAttr(s) { return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;"); }

  // ---------- labels ----------

  // "div.card", "main#content", "ytd-rich-shelf-renderer"
  function shortLabel(el, maxClasses) {
    if (!el || el.nodeType !== 1) return "";
    const tag = tagOf(el);
    const id = el.getAttribute("id");
    if (id && NS.stableId && NS.stableId(id)) return tag + "#" + id;
    const classes = NS.stableClasses ? NS.stableClasses(el) : [];
    return tag + classes.slice(0, maxClasses == null ? 2 : maxClasses).map((c) => "." + c).join("");
  }

  function visibleText(el) {
    const aria = el.getAttribute && el.getAttribute("aria-label");
    if (aria) return squash(aria);
    return squash(el.textContent || "");
  }

  // "button “Subscribe”", "a “Home”", "div.sidebar"
  function label(el) {
    if (!el || el.nodeType !== 1) return "";
    const tag = tagOf(el);
    const role = el.getAttribute("role");
    if (LABEL_TEXT_TAGS.has(tag) || role === "button" || role === "link" || role === "tab" || role === "menuitem") {
      const t = visibleText(el);
      if (t && t.length <= 60) return (role && !LABEL_TEXT_TAGS.has(tag) ? role : tag) + " “" + cut(t, 40) + "”";
    }
    if (tag === "input" || tag === "textarea") {
      const t = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name");
      if (t) return tag + " “" + cut(squash(t), 40) + "”";
    }
    if (tag === "img") {
      const alt = el.getAttribute("alt");
      if (alt) return "img “" + cut(squash(alt), 40) + "”";
    }
    return shortLabel(el);
  }

  // ---------- cleaned HTML ----------

  function trimAttr(name, v, max) {
    if (name === "style") return cut(v, 80);
    if (name === "src" || name === "href" || name === "srcset") {
      if (/^data:/i.test(v)) return v.slice(0, 20) + "…";
      return cut(v, max);
    }
    return cut(v, max);
  }

  function attrsOf(el, mode) {
    let out = "";
    const attrs = el.attributes ? Array.from(el.attributes) : [];
    for (const a of attrs) {
      const n = a.name.toLowerCase();
      if (n.startsWith("on")) continue;
      if (mode === "skeleton" && !KEEP_ATTRS_SKELETON.test(n)) continue;
      if (mode === "skeleton" && n === "href") { out += ' href="' + escAttr(cut(a.value, 60)) + '"'; continue; }
      if (n === "d" || n === "points" || n === "jsaction" || n === "jslog" || n === "srcset" || n === "nonce") continue;
      out += a.value === "" ? " " + a.name : " " + a.name + '="' + escAttr(trimAttr(n, a.value, mode === "skeleton" ? 60 : 120)) + '"';
    }
    return out;
  }

  // Siblings with the same signature are "repeats" and get summarised. Anything with an id is unique.
  let sigSeq = 0;
  function sig(el) {
    if (el.id && NS.stableId && NS.stableId(el.id)) return "#" + (++sigSeq);
    return tagOf(el) + "|" + (typeof el.className === "string" ? el.className : el.getAttribute("class") || "");
  }

  function cheaplyHidden(el) {
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return true;
    const st = el.getAttribute("style");
    return !!st && /display\s*:\s*none/i.test(st);
  }

  // Serialize a subtree. opts: {mode:"skeleton"|"element", text, keepRepeats, maxDepth, budget}
  function serialize(root, opts) {
    const parts = [];
    let size = 0;
    let visits = 0;
    const maxVisits = opts.maxVisits || 40000;
    const budget = opts.budget;
    let truncated = false;
    const view = root.ownerDocument && root.ownerDocument.defaultView;

    function push(s) {
      if (size + s.length > budget) { truncated = true; return false; }
      parts.push(s); size += s.length; return true;
    }

    function walk(node, depth) {
      if (truncated || ++visits > maxVisits) { truncated = true; return; }
      if (node.nodeType === 3) {
        if (!opts.text) return;
        const t = squash(node.nodeValue);
        if (t) push(esc(cut(t, opts.text)));
        return;
      }
      if (node.nodeType !== 1) return; // comments, PIs
      const tag = tagOf(node);
      if (DROP.has(tag)) return;
      if (tag.indexOf("mafw") === 0 || node.hasAttribute("data-mafw-host")) return;
      if (tag === "svg") { push("<svg" + attrsOf(node, opts.mode) + "></svg>"); return; }
      const kids = node.children;
      if (opts.mode === "skeleton" && kids.length > 20 && (cheaplyHidden(node) ||
          (view && view.getComputedStyle && view.getComputedStyle(node).display === "none"))) {
        push("<" + tag + attrsOf(node, opts.mode) + ">…(hidden, " + kids.length + " children)</" + tag + ">");
        return;
      }
      if (!push((opts.mode === "skeleton" ? "\n" : "") + "<" + tag + attrsOf(node, opts.mode) + ">")) return;
      if (VOID.has(tag)) return;
      if (depth >= opts.maxDepth) {
        const n = node.getElementsByTagName ? node.getElementsByTagName("*").length : 0;
        if (n) push("…(" + n + " elements)");
        else if (opts.text) { const t = squash(node.textContent); if (t) push(esc(cut(t, opts.text))); }
        push("</" + tag + ">");
        return;
      }
      if (tag === "iframe") { push("</iframe>"); return; }
      // Repeated siblings (same tag+class, consecutive or interleaved like table rows) are summarised.
      const seen = new Map(), skipped = new Map();
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 1) {
          const s = sig(c);
          const n = (seen.get(s) || 0) + 1;
          seen.set(s, n);
          if (n > opts.keepRepeats) {
            const k = shortLabel(c, 2);
            skipped.set(k, (skipped.get(k) || 0) + 1);
            continue;
          }
        } else if (c.nodeType === 3 && !squash(c.nodeValue)) {
          continue;
        }
        walk(c, depth + 1);
        if (truncated) break;
      }
      for (const [k, n] of skipped) push("\n…(+" + n + " more " + k + ")");
      push("</" + tag + ">");
    }

    walk(root, 0);
    let out = parts.join("");
    if (truncated) out += "\n…(truncated)";
    return { html: out.replace(/^\n/, ""), truncated };
  }

  function cleanOuterHTML(el, max) {
    max = max || 3000;
    let r = serialize(el, { mode: "element", text: 200, keepRepeats: 3, maxDepth: 1e9, budget: max - 16 });
    if (r.truncated) r = serialize(el, { mode: "element", text: 80, keepRepeats: 2, maxDepth: 6, budget: max - 16 });
    return r.html.slice(0, max);
  }

  function skeleton(root, max) {
    max = max || 25000;
    root = root || document.body || document.documentElement;
    if (!root) return "";
    const passes = [
      { text: 60, keepRepeats: 3, maxDepth: 1e9 },
      { text: 40, keepRepeats: 2, maxDepth: 1e9 },
      { text: 24, keepRepeats: 1, maxDepth: 1e9 },
      { text: 0, keepRepeats: 2, maxDepth: 1e9 },
      { text: 0, keepRepeats: 1, maxDepth: 40 },
      { text: 0, keepRepeats: 1, maxDepth: 24 },
      { text: 0, keepRepeats: 1, maxDepth: 16 },
      { text: 0, keepRepeats: 1, maxDepth: 11 },
    ];
    let r = null;
    for (const p of passes) {
      r = serialize(root, Object.assign({ mode: "skeleton", budget: max - 16 }, p));
      if (!r.truncated) return r.html;
    }
    return r.html.slice(0, max);
  }

  // ---------- shapes ----------

  function rectOf(el) {
    try {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    } catch (_) { return { x: 0, y: 0, width: 0, height: 0 }; }
  }

  function stylesOf(el) {
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    if (!view || !view.getComputedStyle) return {};
    try {
      const cs = view.getComputedStyle(el);
      const bgImg = cs.backgroundImage && cs.backgroundImage !== "none" ? " " + cut(cs.backgroundImage, 80) : "";
      return {
        display: cs.display, position: cs.position, width: cs.width, height: cs.height,
        color: cs.color, background: cs.backgroundColor + bgImg, "font-size": cs.fontSize,
      };
    } catch (_) { return {}; }
  }

  function ancestorsOf(el) {
    const out = [];
    for (let a = el.parentElement; a && out.length < 8; a = a.parentElement) {
      const t = tagOf(a);
      if (t === "html" || t === "body") break;
      out.unshift(shortLabel(a, 3));
    }
    // Crossed into a shadow root: name the host.
    const root = el.getRootNode && el.getRootNode();
    if (root && root.host && out.length < 8) out.unshift(shortLabel(root.host, 2) + " (shadow)");
    return out;
  }

  // ElementContext. `common` (optional): the "same kind" selector of all picked elements.
  function elementContext(el, common) {
    const sel = NS.selector ? NS.selector(el) : { selector: tagOf(el), altSelectors: [] };
    let alts = sel.altSelectors.slice();
    if (common && common !== sel.selector) alts = [common].concat(alts.filter((a) => a !== common));
    return {
      selector: sel.selector,
      altSelectors: alts.slice(0, 3),
      label: label(el),
      tag: tagOf(el),
      text: cut(squash(el.innerText != null ? el.innerText : el.textContent), 300),
      outerHTML: cleanOuterHTML(el, 3000),
      ancestors: ancestorsOf(el),
      rect: rectOf(el),
      styles: stylesOf(el),
    };
  }

  function elementContexts(els) {
    const common = els.length > 1 && NS.commonSelector ? NS.commonSelector(els) : "";
    return els.map((e) => elementContext(e, common));
  }

  function pageContext(opts) {
    opts = opts || {};
    const d = document;
    return {
      url: location.href,
      title: d.title || "",
      lang: (d.documentElement && d.documentElement.getAttribute("lang")) || "",
      viewport: { w: window.innerWidth, h: window.innerHeight },
      skeleton: opts.skeleton === false ? "" : skeleton(d.body || d.documentElement, 25000),
    };
  }

  NS.shortLabel = shortLabel;
  NS.label = label;
  NS.cleanOuterHTML = cleanOuterHTML;
  NS.skeleton = skeleton;
  NS.elementContext = elementContext;
  NS.elementContexts = elementContexts;
  NS.pageContext = pageContext;
})();
