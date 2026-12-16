// Robust CSS selectors for picked elements.
// Classic-script safe: no import/export. Loaded as a classic script (picker injection) or imported
// for its side effect as a module (tests); either way it fills globalThis.__mafwShared.
(function () {
  "use strict";
  const NS = (globalThis.__mafwShared = globalThis.__mafwShared || {});
  if (NS.selector) return;

  // ---------- escaping ----------

  function cssEscape(value) {
    const s = String(value);
    if (globalThis.CSS && typeof globalThis.CSS.escape === "function") return globalThis.CSS.escape(s);
    // https://drafts.csswg.org/cssom/#serialize-an-identifier
    let out = "";
    const first = s.charCodeAt(0);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 0) { out += "�"; continue; }
      if ((c >= 1 && c <= 31) || c === 127 ||
          (i === 0 && c >= 48 && c <= 57) ||
          (i === 1 && c >= 48 && c <= 57 && first === 45)) {
        out += "\\" + c.toString(16) + " ";
        continue;
      }
      if (i === 0 && c === 45 && s.length === 1) { out += "\\" + s.charAt(i); continue; }
      if (c >= 128 || c === 45 || c === 95 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
        out += s.charAt(i);
        continue;
      }
      out += "\\" + s.charAt(i);
    }
    return out;
  }

  function attrValue(v) {
    return '"' + String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\a ") + '"';
  }

  // ---------- stability heuristics ----------

  // Count letter<->digit transitions; "3xYz1" has 4, "item2023" has 1.
  function transitions(seg) {
    let t = 0, prev = 0;
    for (let i = 0; i < seg.length; i++) {
      const c = seg.charCodeAt(i);
      const k = c >= 48 && c <= 57 ? 1 : 2;
      if (prev && k !== prev) t++;
      prev = k;
    }
    return t;
  }

  function caseSwitches(seg) {
    let t = 0, prev = 0;
    for (let i = 0; i < seg.length; i++) {
      const ch = seg[i];
      const k = ch >= "a" && ch <= "z" ? 1 : ch >= "A" && ch <= "Z" ? 2 : 0;
      if (!k) continue;
      if (prev && k !== prev) t++;
      prev = k;
    }
    return t;
  }

  function looksHashed(token) {
    if (!token) return true;
    if (token.length > 40) return true;
    token = token.replace(/\[[^\]]*\]/g, "");                     // tailwind arbitrary values: w-[320px]
    if (/\d{4,}/.test(token)) return true;                          // long digit runs: ids, timestamps
    if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(token)) return true;        // uuid
    const segs = token.split(/[-_:.]+/);
    for (const seg of segs) {
      if (seg.length >= 5 && /\d/.test(seg) && /[a-z]/i.test(seg) && transitions(seg) >= 2) return true;
      if (seg.length >= 5 && seg.length <= 10 && /^[a-zA-Z]+$/.test(seg) && caseSwitches(seg) >= 3 &&
          (/[a-z][A-Z]{2}/.test(seg) || /[a-z][A-Z]$/.test(seg) || /^[A-Z][a-z][A-Z]/.test(seg))) return true;
      if (seg.length >= 16 && !/[aeiou]{1}.*[aeiou].*[aeiou]/i.test(seg)) return true; // long, vowel-poor
    }
    if (token.length >= 20 && /^[A-Za-z0-9]+$/.test(token) && /\d/.test(token)) return true;
    return false;
  }

  const UNSTABLE_CLASS = [
    /^css-/, /^sc-/, /^jsx-\d/, /^jss\d/, /^svelte-/, /^emotion-/, /^astro-/, /^tw-[a-z0-9]{6,}$/,
    /^_[a-zA-Z0-9]{4,}$/,              // css-modules short form
    /__[a-zA-Z0-9]{5}$/,               // css-modules Name_local__hash
    /^makeStyles-/, /^withStyles/,     // jss
    /^ng-/, /^cdk-/,                   // angular state classes
    /^(is|has)-/, /^(active|hover|focus|focused|selected|open|opened|visible|hidden|show|shown|collapsed|expanded|disabled|loading|loaded|current|checked)$/,
    /^mafw/,
  ];

  function stableClass(c) {
    if (!c || c.length < 2) return false;
    for (const re of UNSTABLE_CLASS) if (re.test(c)) return false;
    return !looksHashed(c);
  }

  // Tailwind arbitrary values and variants are stable but noisy: allowed, ranked lower.
  function classCost(c) {
    return /[\[\]:\/!@]/.test(c) ? 3 : 1;
  }

  const GENERATED_ID = [
    /^:r[0-9a-z]*:$/, /^«r[0-9a-z]*»$/, /^r:[0-9a-z]+:?$/,  // React useId
    /^ember\d/, /^react-/, /^radix-/, /^headlessui-/, /^mui-\d/, /^uid-/, /^yui_/, /^ext-gen/, /^__/,
    /^[0-9]/, /^(id|el|node|ui|gen)[-_]?\d/, /^[a-z]{1,3}\d+$/i,
    /^mw[A-Z][A-Za-z0-9_-]{0,4}$/,                          // MediaWiki Parsoid
  ];

  function stableId(id) {
    if (!id || id.length > 60 || /\s/.test(id)) return false;
    for (const re of GENERATED_ID) if (re.test(id)) return false;
    return !looksHashed(id);
  }

  const TEST_ATTRS = ["data-testid", "data-test-id", "data-test", "data-qa", "data-cy", "data-testing", "data-automation-id"];
  const SKIP_ATTRS = new Set([
    "id", "class", "style", "src", "srcset", "sizes", "d", "width", "height", "tabindex", "value", "checked",
    "selected", "disabled", "hidden", "aria-hidden", "aria-expanded", "aria-selected", "aria-pressed",
    "aria-checked", "aria-current", "aria-busy", "aria-describedby", "aria-labelledby", "aria-controls",
    "aria-owns", "aria-activedescendant", "jsaction", "jscontroller", "jsname", "jsmodel", "jslog", "jsdata",
    "data-reactid", "data-reactroot", "data-styled", "data-emotion", "data-n-head", "data-mafw", "nonce",
    "integrity", "crossorigin", "loading", "decoding", "fetchpriority", "draggable", "contenteditable",
    "spellcheck", "autocomplete", "dir", "translate", "lang", "xmlns", "viewbox", "fill", "stroke",
    "transform", "points", "x", "y", "cx", "cy", "r", "rx", "ry", "data-v-app",
  ]);
  const NAMED_ATTRS = { "aria-label": 3, name: 3, role: 4, title: 5, alt: 5, for: 5, type: 6, itemprop: 4,
    placeholder: 5, rel: 7, href: 7, "aria-roledescription": 5 };
  const SEMANTIC = new Set(["main", "nav", "header", "footer", "aside", "article", "section", "form", "h1",
    "h2", "h3", "dialog", "table", "thead", "tbody", "ul", "ol", "video", "audio", "iframe", "canvas",
    "button", "label", "textarea", "select", "picture", "figure", "figcaption", "summary", "details"]);

  function tagOf(el) {
    return (el.localName || el.tagName || "").toLowerCase();
  }

  function stableAttrValue(name, v) {
    if (v == null) return false;
    if (v.length > 80) return false;
    if (/^[\[{]/.test(v)) return false;           // json blobs
    if (name === "href") {
      if (/^(javascript:|data:|#$)/i.test(v)) return false;
      if (/[?#&]/.test(v)) return false;
      if (v.length > 60) return false;
    }
    if (name === "aria-label" || name === "title" || name === "alt" || name === "placeholder") {
      return v.trim().length > 0 && v.length <= 60 && !/\d{3,}/.test(v);
    }
    if (v === "") return true;
    return !looksHashed(v.replace(/[\/\s]+/g, "-"));
  }

  // Simple selectors for el, cheapest first. Each {sel, cost}.
  function ownCandidates(el) {
    const tag = tagOf(el);
    const out = [];
    const tagSel = cssEscape(tag);
    const isCustom = tag.indexOf("-") > 0;

    const id = el.getAttribute && el.getAttribute("id");
    if (id && stableId(id)) out.push({ sel: "#" + cssEscape(id), cost: 0 });

    for (const a of TEST_ATTRS) {
      const v = el.getAttribute(a);
      if (v != null && v.length <= 80) out.push({ sel: "[" + a + "=" + attrValue(v) + "]", cost: 1 });
    }

    const attrs = el.attributes ? Array.from(el.attributes) : [];
    for (const at of attrs) {
      const name = at.name.toLowerCase();
      if (SKIP_ATTRS.has(name) || TEST_ATTRS.includes(name) || name.startsWith("on") || name.startsWith("data-v-")) continue;
      if (name.indexOf(":") >= 0 || !/^[a-z_][a-z0-9_.-]*$/.test(name)) continue;
      const v = at.value;
      let cost;
      if (name in NAMED_ATTRS) cost = NAMED_ATTRS[name];
      else if (name.startsWith("data-")) cost = 4;
      else if (name.startsWith("aria-")) cost = 6;
      else if (isCustom || v === "") cost = 5;             // e.g. ytd-rich-shelf-renderer[is-shorts]
      else continue;
      if (!stableAttrValue(name, v)) continue;
      const attrSel = v === "" && (isCustom || name.startsWith("data-")) ? "[" + name + "]" : "[" + name + "=" + attrValue(v) + "]";
      out.push({ sel: tagSel + attrSel, cost });
      if (v !== "" && name.startsWith("data-")) out.push({ sel: tagSel + "[" + name + "]", cost: cost + 2 });
    }

    if (isCustom) out.push({ sel: tagSel, cost: 2 });
    else if (SEMANTIC.has(tag)) out.push({ sel: tagSel, cost: 4 });

    const classes = stableClasses(el);
    for (let i = 0; i < Math.min(classes.length, 4); i++) {
      out.push({ sel: tagSel + "." + cssEscape(classes[i]), cost: 2 + classCost(classes[i]) + i * 0.1 });
    }
    for (let i = 0; i < Math.min(classes.length, 3); i++) {
      for (let j = i + 1; j < Math.min(classes.length, 4); j++) {
        out.push({ sel: tagSel + "." + cssEscape(classes[i]) + "." + cssEscape(classes[j]), cost: 3 + classCost(classes[i]) + classCost(classes[j]) });
      }
    }
    if (!isCustom && !SEMANTIC.has(tag)) out.push({ sel: tagSel, cost: 8 });
    out.sort((a, b) => a.cost - b.cost);
    return out;
  }

  function stableClasses(el) {
    const raw = typeof el.className === "string" ? el.className : (el.getAttribute && el.getAttribute("class")) || "";
    const seen = new Set();
    const list = [];
    for (const c of raw.split(/\s+/)) {
      if (!c || seen.has(c) || !stableClass(c)) continue;
      seen.add(c);
      list.push(c);
    }
    // Prefer plain, descriptive names; keep original order otherwise.
    return list.sort((a, b) => classCost(a) - classCost(b));
  }

  // ---------- uniqueness ----------

  function scopeOf(el) {
    const root = el.getRootNode ? el.getRootNode() : el.ownerDocument;
    if (root && typeof root.querySelectorAll === "function") return root;
    return null;
  }

  function count(scope, sel, budget) {
    if (budget) budget.n++;
    try { return scope.querySelectorAll(sel); } catch (_) { return null; }
  }

  function isUnique(scope, sel, el, budget) {
    // Ancestor scoring and the fallback chain often ask about the same selector.
    // Keep only unique matches, and only for this synchronous pick.
    const cache = budget.unique ||= new Map();
    if (!cache.has(sel)) {
      const list = count(scope, sel, budget);
      cache.set(sel, list?.length === 1 ? list[0] : null);
    }
    return cache.get(sel) === el;
  }

  function nthOfType(el) {
    let i = 1;
    const tag = tagOf(el);
    for (let s = el.previousElementSibling; s; s = s.previousElementSibling) if (tagOf(s) === tag) i++;
    let only = i === 1;
    if (only) for (let s = el.nextElementSibling; s; s = s.nextElementSibling) if (tagOf(s) === tag) { only = false; break; }
    return only ? "" : ":nth-of-type(" + i + ")";
  }

  // Selector of el relative to its parent: best class/attr that singles it out among siblings.
  function stepFor(el) {
    const parent = el.parentElement;
    const tag = cssEscape(tagOf(el));
    if (!parent) return tag;
    const cands = ownCandidates(el);
    for (const c of cands) {
      if (c.cost >= 8) break;
      let n = 0;
      try {
        for (const s of parent.children) if (s.matches(c.sel) && ++n > 1) break;
      } catch (_) { continue; }
      if (n === 1) return c.sel;
    }
    return tag + nthOfType(el);
  }

  /**
   * selector(el) → {selector, altSelectors}
   * selector matches exactly el within its root (document or shadow root) whenever possible.
   */
  function selector(el, opts) {
    opts = opts || {};
    const budget = { n: 0, max: opts.maxQueries || 120 };
    try {
      if (!el || el.nodeType !== 1) return { selector: "", altSelectors: [] };
      const tag = tagOf(el);
      if (tag === "html") return { selector: "html", altSelectors: [] };
      if (tag === "body") return { selector: "body", altSelectors: [] };
      if (tag === "head") return { selector: "head", altSelectors: [] };
      const scope = scopeOf(el);
      if (!scope) return { selector: cssEscape(tag), altSelectors: [] };

      const found = [];
      const add = (sel, cost) => { if (!found.some((f) => f.sel === sel)) found.push({ sel, cost }); };

      // 1. One simple selector on the element itself.
      const own = ownCandidates(el);
      for (const c of own) {
        if (found.length >= 4 || budget.n > 30) break;
        if (isUnique(scope, c.sel, el, budget)) add(c.sel, c.cost);
      }

      // 2. anchor (ancestor with a unique selector) + descendant simple selector.
      if (found.length < 2) {
        let depth = 0;
        for (let a = el.parentElement; a && depth < 6 && budget.n < budget.max; a = a.parentElement, depth++) {
          const at = tagOf(a);
          if (at === "body" || at === "html") break;
          const aCands = ownCandidates(a).filter((c) => c.cost < 8).slice(0, 3);
          for (const ac of aCands) {
            if (!isUnique(scope, ac.sel, a, budget)) continue;
            for (const c of own.slice(0, 5)) {
              const sel = ac.sel + " " + c.sel;
              if (isUnique(scope, sel, el, budget)) add(sel, ac.cost + c.cost + depth * 0.5 + 1);
              if (found.length >= 3) break;
            }
            break;
          }
          if (found.length >= 2) break;
        }
      }

      // 3. Last resort: child chain from the nearest uniquely named ancestor, nth-of-type where needed.
      if (!found.length) {
        let anchor = null, anchorSel = "";
        for (let a = el.parentElement; a && budget.n < budget.max; a = a.parentElement) {
          const at = tagOf(a);
          if (at === "body" || at === "html") break;
          const ac = ownCandidates(a).filter((c) => c.cost < 5).slice(0, 2);
          const hit = ac.find((c) => isUnique(scope, c.sel, a, budget));
          if (hit) { anchor = a; anchorSel = hit.sel; break; }
        }
        const parts = [];
        const stop = anchor || null;
        for (let n = el; n && n !== stop; n = n.parentElement) {
          const t = tagOf(n);
          if (t === "html") break;
          if (t === "body") { parts.unshift("body"); break; }
          parts.unshift(stepFor(n));
        }
        if (anchorSel) parts.unshift(anchorSel);
        let best = parts.join(" > ");
        let cur = parts.slice();
        // Keep positional steps tied to their direct parent. A descendant query can
        // scan every nested list and pick a different row after an unrelated insertion.
        if (cur.length > 2 && !cur.some(step => step.includes(":nth-of-type(")) && isUnique(scope, cur.join(" "), el, budget)) {
          best = cur.join(" ");
          for (let i = cur.length - 2; i >= 1 && budget.n < budget.max; i--) {
            const trial = cur.slice(0, i).concat(cur.slice(i + 1));
            if (isUnique(scope, trial.join(" "), el, budget)) { cur = trial; best = trial.join(" "); }
          }
        }
        add(best, 50);
      }

      found.sort((a, b) => a.cost - b.cost || a.sel.length - b.sel.length);
      return { selector: found[0].sel, altSelectors: found.slice(1, 4).map((f) => f.sel) };
    } catch (_) {
      return { selector: cssEscape(tagOf(el) || "*"), altSelectors: [] };
    }
  }

  // ---------- generalisation ----------

  function tokensOf(el) {
    const tag = tagOf(el);
    const set = new Map();
    for (const c of ownCandidates(el)) {
      if (c.sel.startsWith("#")) continue;
      set.set(c.sel.startsWith(cssEscape(tag)) ? c.sel.slice(cssEscape(tag).length) || "" : c.sel, c.cost);
    }
    return set;
  }

  /**
   * commonSelector(els) → selector matching every element in els and not many more, or a comma list.
   */
  function commonSelector(els, opts) {
    opts = opts || {};
    try {
      els = (els || []).filter((e) => e && e.nodeType === 1);
      if (!els.length) return "";
      if (els.length === 1) return selector(els[0]).selector;
      const scope = scopeOf(els[0]);
      if (!scope) return "";
      const budget = { n: 0, max: 80 };
      const tags = new Set(els.map(tagOf));
      const tag = tags.size === 1 ? cssEscape(tagOf(els[0])) : "";
      const limit = Math.max(els.length * 8, 40);   // same kind: siblings of the picked ones are welcome

      // Tokens shared by every element.
      let shared = tokensOf(els[0]);
      for (let i = 1; i < els.length; i++) {
        const t = tokensOf(els[i]);
        for (const k of Array.from(shared.keys())) if (!t.has(k)) shared.delete(k);
      }
      const toks = Array.from(shared.entries()).filter(([k]) => k !== "").sort((a, b) => a[1] - b[1]).slice(0, 6);

      const cands = [];
      if (tag) cands.push({ sel: tag, cost: tag.indexOf("-") > 0 ? 2 : 9 });
      for (const [k, c] of toks) cands.push({ sel: (/^[\[.]/.test(k) ? tag : "") + k, cost: c });
      for (let i = 0; i < toks.length; i++) for (let j = i + 1; j < toks.length; j++) {
        cands.push({ sel: (/^[\[.]/.test(toks[i][0]) ? tag : "") + toks[i][0] + toks[j][0].replace(/^[a-z][a-z0-9-]*/i, ""), cost: toks[i][1] + toks[j][1] });
      }

      const matchesAll = (list) => list && els.every((e) => Array.prototype.indexOf.call(list, e) >= 0);
      let best = null;
      const consider = (sel, cost) => {
        const list = count(scope, sel, budget);
        if (!matchesAll(list)) return;
        const extra = list.length - els.length;
        const score = extra * 4 + cost;
        if (list.length <= limit && (!best || score < best.score)) best = { sel, score, n: list.length };
      };
      for (const c of cands) { if (budget.n > budget.max) break; consider(c.sel, c.cost); }

      // Scope by the closest common ancestor with a unique selector.
      if (!best || best.n > els.length) {
        let anc = els[0].parentElement;
        while (anc && !els.every((e) => anc.contains(e))) anc = anc.parentElement;
        for (let depth = 0; anc && depth < 6 && budget.n < budget.max; anc = anc.parentElement, depth++) {
          const at = tagOf(anc);
          if (at === "html") break;
          const asel = at === "body" ? "body" : selector(anc, { maxQueries: 20 }).selector;
          if (!asel || /nth-of-type/.test(asel)) continue;
          for (const c of cands.slice(0, 6)) consider(asel + " " + c.sel, c.cost + 1 + depth * 0.5);
          if (best && best.n === els.length) break;
        }
      }
      if (best) return best.sel;
      return els.map((e) => selector(e).selector).join(", ");
    } catch (_) {
      return "";
    }
  }

  /**
   * selectorFor(els) → {selector, altSelectors} for one or several picked elements.
   * With several elements, altSelectors[0] is the "same kind" generalisation.
   */
  function selectorFor(els) {
    if (!Array.isArray(els)) return selector(els);
    if (els.length <= 1) return selector(els[0]);
    const one = els.map((e) => selector(e).selector);
    const common = commonSelector(els);
    return { selector: one.join(", "), altSelectors: common ? [common] : [] };
  }

  NS.cssEscape = cssEscape;
  NS.looksHashed = looksHashed;
  NS.stableClass = stableClass;
  NS.stableClasses = stableClasses;
  NS.stableId = stableId;
  NS.selector = selector;
  NS.commonSelector = commonSelector;
  NS.selectorFor = selectorFor;
})();
