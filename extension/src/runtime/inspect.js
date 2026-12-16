// Page inspection for the RPC methods query/html/eval. Runs in the USER_SCRIPT world after assert.js.
// cleanHtml only touches nodeType/nodeName/attributes/childNodes/data/shadowRoot, so tests can feed it
// plain objects.
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'BASE']);
const VOID_TAGS = new Set(['AREA', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT', 'SOURCE', 'TRACK', 'WBR']);
const KEEP_ATTRS = new Set(['id', 'class', 'role', 'href', 'src', 'type', 'name', 'placeholder', 'alt',
  'title', 'for', 'hidden', 'disabled', 'data-testid']);
const TEXT_MAX = 200;

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const shorten = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

function cleanAttr(name, value) {
  if (KEEP_ATTRS.has(name) || name.startsWith('aria-')) {
    if (name === 'href' || name === 'src') return value.startsWith('data:') ? 'data:…' : shorten(value, 100);
    return shorten(value, name === 'class' ? 120 : 200);
  }
  if (name.startsWith('data-')) return shorten(value, 40);
  return null;
}

function cleanHtml(root, max = 30000) {
  let out = '';
  const full = () => out.length >= max;
  const walk = (node) => {
    if (full()) return;
    if (node.nodeType === 3) {
      const text = node.data.replace(/\s+/g, ' ');
      if (text.trim()) out += escapeText(shorten(text, TEXT_MAX));
      return;
    }
    if (node.nodeType === 11) { node.childNodes.forEach(walk); return; }
    if (node.nodeType !== 1) return; // comments, processing instructions
    const tag = node.nodeName.toUpperCase();
    if (DROP_TAGS.has(tag)) return;
    const name = node.nodeName.toLowerCase();
    out += `<${name}`;
    for (const { name: attr, value } of node.attributes) {
      const v = cleanAttr(attr, value);
      if (v !== null) out += v === '' ? ` ${attr}` : ` ${attr}="${escapeAttr(v)}"`;
    }
    out += '>';
    if (VOID_TAGS.has(tag)) return;
    if (tag !== 'SVG') {
      if (node.shadowRoot) { out += '<shadow-root>'; walk(node.shadowRoot); out += '</shadow-root>'; }
      node.childNodes.forEach(walk);
    }
    out += `</${name}>`;
  };
  walk(root);
  return out.length > max ? `${out.slice(0, max)}\n<!-- truncated -->` : out;
}

// A short selector that finds this element again: nearest id, then tag:nth-of-type steps.
function cssPath(el) {
  const steps = [];
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    if (n.id && /^[A-Za-z][\w-]*$/.test(n.id)) { steps.unshift(`#${n.id}`); break; }
    const tag = n.nodeName.toLowerCase();
    if (tag === 'html' || tag === 'body') { steps.unshift(tag); break; }
    const same = [...(n.parentElement?.children ?? [])].filter((c) => c.nodeName === n.nodeName);
    steps.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
  }
  return steps.join(' > ');
}

function queryElements(selector, limit = 20, html = true) {
  const env = domEnv(document);
  const all = document.querySelectorAll(selector);
  const items = [...all].slice(0, limit).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      selector: cssPath(el),
      tag: el.nodeName.toLowerCase(),
      text: shorten((el.textContent ?? '').replace(/\s+/g, ' ').trim(), 200),
      visible: env.visible(el),
      rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
      ...(html && { html: cleanHtml(el, 2000) }),
    };
  });
  return { count: all.length, items };
}

// Make any value JSON-safe: elements become short labels, cycles and functions become strings.
function toJsonSafe(value, seen = new WeakSet(), depth = 0) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
    if (typeof value === 'bigint' || typeof value === 'symbol') return String(value);
    if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
    return value;
  }
  if (typeof Node !== 'undefined' && value instanceof Node) {
    return value.nodeType === 1 ? `<${cssPath(value)}>` : `[${value.nodeName}]`;
  }
  if (seen.has(value)) return '[Circular]';
  if (depth > 8) return '[…]';
  seen.add(value);
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) value = Object.fromEntries(value);
  else if (!Array.isArray(value) && Symbol.iterator in value) {
    value = [...value];
  }
  if (Array.isArray(value)) return value.map((v) => toJsonSafe(v, seen, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = toJsonSafe(v, seen, depth + 1);
  return out;
}
