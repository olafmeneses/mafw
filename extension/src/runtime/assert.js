// check.json assertion engine. Pure: the DOM is reached only through `env`, so it runs unchanged in
// pages (domEnv) and in unit tests (a fake env).
const ASSERTION_KINDS = ['hidden', 'visible', 'exists', 'absent', 'text', 'style', 'js'];

function assertionKind(a) {
  const kinds = a && typeof a === 'object' ? ASSERTION_KINDS.filter((k) => k in a) : [];
  return kinds.length === 1 ? kinds[0] : null;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 'es'}`;
const clip = (s, n = 80) => (s.length > n ? `${s.slice(0, n)}…` : s);

// Returns null when the assertion holds, else a short human detail.
async function evaluateAssertion(a, env) {
  const kind = assertionKind(a);
  if (!kind) return `needs exactly one of ${ASSERTION_KINDS.join(', ')}`;
  if (kind === 'js') {
    try {
      return (await env.js(a.js)) ? null : 'returned a falsy value';
    } catch (err) {
      return `threw ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`;
    }
  }
  let els;
  try {
    els = env.all(a[kind]);
  } catch {
    return `invalid selector ${a[kind]}`;
  }
  const n = els.length;
  switch (kind) {
    case 'hidden': {
      const shown = els.filter((el) => env.visible(el)).length;
      return shown ? `${plural(shown, 'visible match')}` : null;
    }
    case 'visible':
      if (!n) return 'no matches';
      return els.some((el) => env.visible(el)) ? null : `${plural(n, 'match')}, none visible`;
    case 'exists': {
      const min = a.min ?? 1;
      if (n < min) return `${plural(n, 'match')}, want at least ${min}`;
      if (a.max != null && n > a.max) return `${plural(n, 'match')}, want at most ${a.max}`;
      return null;
    }
    case 'absent':
      return n ? plural(n, 'match') : null;
    case 'text': {
      if (!n) return 'no matches';
      const text = (env.text(els[0]) ?? '').replace(/\s+/g, ' ').trim();
      if (a.includes == null) return text ? null : 'text is empty';
      return text.includes(a.includes) ? null : `text is "${clip(text)}"`;
    }
    case 'style': {
      if (!n) return 'no matches';
      if (!a.prop) return 'style needs prop';
      const value = String(env.style(els[0], a.prop)).trim();
      if (a.equals != null) return value === String(a.equals) ? null : `${a.prop} is "${clip(value)}"`;
      if (a.min == null && a.max == null) return 'style needs equals, min or max';
      const num = parseFloat(value);
      if (Number.isNaN(num)) return `${a.prop} is "${clip(value)}"`;
      if (a.min != null && num < a.min) return `${a.prop} is ${num}, want at least ${a.min}`;
      if (a.max != null && num > a.max) return `${a.prop} is ${num}, want at most ${a.max}`;
      return null;
    }
  }
}

// Returns the failures: [{index, assertion, detail}] (empty = all hold).
async function evaluateAssertions(list, env) {
  const failures = [];
  for (let index = 0; index < list.length; index++) {
    const detail = await evaluateAssertion(list[index], env);
    if (detail !== null) failures.push({ index, assertion: list[index], detail });
  }
  return failures;
}

// Connected, no display:none or opacity:0 up the chain, not visibility:hidden, non-empty box.
function isVisible(el, styleOf) {
  if (!el.isConnected) return false;
  const own = styleOf(el);
  if (own.visibility === 'hidden' || own.visibility === 'collapse') return false;
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const s = n === el ? own : styleOf(n);
    if (s.display === 'none' || Number(s.opacity) === 0) return false;
  }
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function domEnv(doc) {
  const view = doc.defaultView;
  const styleOf = (el) => view.getComputedStyle(el);
  return {
    all: (selector) => [...doc.querySelectorAll(selector)],
    visible: (el) => isVisible(el, styleOf),
    text: (el) => el.textContent,
    style: (el, prop) => styleOf(el).getPropertyValue(prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)),
    js: (body) => new Function(body)(),
  };
}
