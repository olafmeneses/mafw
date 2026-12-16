// The `mafw` page helpers. Concatenated (as source) in front of every registered script, so it runs
// many times per world; the core is created once per world and shared through a global symbol:
// one MutationObserver, one URL watcher and one error listener per document, however many changes.
const __mafwCore = globalThis[Symbol.for('mafw.core')] ||= (() => {
  const doc = document;
  const styles = new Map();   // changeId -> {el, texts:Set}
  const watchers = new Set(); // {changeId, selector, fn, seen:WeakSet}
  const waiters = new Set();  // {selector, done}
  const urlListeners = new Set();
  const errors = new Map();   // changeId -> [message]
  let observer = null;
  let flushQueued = false;
  let lastHref = location.href;

  const describe = (err) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

  function report(changeId, err) {
    const message = describe(err);
    if (!errors.has(changeId)) errors.set(changeId, []);
    errors.get(changeId).push(message);
    doc.dispatchEvent(new CustomEvent('mafw:error', { detail: { changeId, message } }));
  }

  // The checker asks for errors that happened before it started listening (it may run in another world).
  doc.addEventListener('mafw:errors?', (e) => {
    for (const message of errors.get(e.detail) ?? []) {
      doc.dispatchEvent(new CustomEvent('mafw:error', { detail: { changeId: e.detail, message } }));
    }
  });

  // Errors that escape the helpers (e.g. a rejected .then chain) are attributed by the script's
  // sourceURL, mafw/<changeId>.js, which bg appends to every change script.
  const attribute = (err, file) => {
    const m = /\bmafw\/([a-z0-9.-]+)\.js\b/.exec(`${file ?? ''} ${err?.stack ?? ''}`);
    if (m) report(m[1], err);
  };
  addEventListener('error', (e) => attribute(e.error ?? e.message, e.filename));
  addEventListener('unhandledrejection', (e) => attribute(e.reason));

  function call(changeId, fn, arg) {
    try {
      const r = fn(arg);
      if (r && typeof r.then === 'function') r.then(null, (err) => report(changeId, err));
    } catch (err) {
      report(changeId, err);
    }
  }

  function scan(w) {
    for (const el of doc.querySelectorAll(w.selector)) {
      if (w.seen.has(el)) continue;
      w.seen.add(el);
      call(w.changeId, w.fn, el);
    }
  }

  function flush() {
    flushQueued = false;
    for (const s of styles.values()) if (!s.el.isConnected) (doc.head ?? doc.documentElement).append(s.el);
    for (const w of watchers) scan(w);
    for (const r of waiters) {
      const el = doc.querySelector(r.selector);
      if (el) r.done(el);
    }
    if (!watchers.size && !waiters.size && !styles.size) {
      observer?.disconnect();
      observer = null;
    }
  }

  function observe() {
    if (observer) return;
    observer = new MutationObserver(() => {
      if (!flushQueued) { flushQueued = true; queueMicrotask(flush); }
    });
    observer.observe(doc, { childList: true, subtree: true });
  }

  function urlChanged() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    for (const l of urlListeners) call(l.changeId, l.fn, lastHref);
  }
  // The Navigation API fires across worlds; patching history would only see this world's calls.
  if (globalThis.navigation) navigation.addEventListener('currententrychange', urlChanged);
  else {
    for (const name of ['pushState', 'replaceState']) {
      const orig = history[name];
      history[name] = function (...args) { const r = orig.apply(this, args); urlChanged(); return r; };
    }
  }
  addEventListener('popstate', urlChanged);
  addEventListener('hashchange', urlChanged);

  let policy;
  function parseHtml(html) {
    const t = doc.createElement('template');
    try {
      t.innerHTML = html;
    } catch {
      // Trusted Types enforced (MAIN world): our own policy if the page allows it, else the
      // Sanitizer API with an empty config (keeps attributes, drops only script-capable markup).
      try {
        policy ??= trustedTypes.createPolicy('mafw', { createHTML: (s) => s });
        t.innerHTML = policy.createHTML(html);
      } catch {
        t.setHTML(html, { sanitizer: {} });
      }
    }
    return t.content;
  }

  function forChange(changeId) {
    return Object.freeze({
      css(text) {
        let s = styles.get(changeId);
        if (!s) {
          const el = doc.createElement('style');
          el.dataset.mafwCss = changeId;
          styles.set(changeId, s = { el, texts: new Set() });
        }
        if (!s.texts.has(text)) {
          s.texts.add(text);
          s.el.textContent = [...s.texts].join('\n');
        }
        if (!s.el.isConnected) (doc.head ?? doc.documentElement).append(s.el);
        observe();
        return s.el;
      },
      each(selector, fn) {
        doc.querySelector(selector); // throws on an invalid selector, here where it is attributable
        const w = { changeId, selector, fn, seen: new WeakSet() };
        watchers.add(w);
        scan(w);
        observe();
      },
      ready(selector, ms = 10000) {
        const found = doc.querySelector(selector);
        if (found) return Promise.resolve(found);
        return new Promise((resolve) => {
          const r = {
            selector,
            done(el) { waiters.delete(r); clearTimeout(timer); resolve(el); },
          };
          const timer = setTimeout(() => r.done(null), ms);
          waiters.add(r);
          observe();
        });
      },
      onUrl(fn) {
        urlListeners.add({ changeId, fn });
        call(changeId, fn, location.href);
      },
      el(html) {
        const frag = parseHtml(String(html).trim());
        return frag.childNodes.length === 1 && frag.firstElementChild ? frag.firstElementChild : frag;
      },
      mark(el, name) {
        el.setAttribute('data-mafw', name);
        return el;
      },
    });
  }

  // Take back what a change did through the helpers (its <style>, its watchers and URL listeners),
  // so another version can run without a reload (undo, a fix that waits for approval).
  function remove(changeId) {
    const s = styles.get(changeId);
    if (s) { s.el.remove(); styles.delete(changeId); }
    for (const w of [...watchers]) if (w.changeId === changeId) watchers.delete(w);
    for (const l of [...urlListeners]) if (l.changeId === changeId) urlListeners.delete(l);
    errors.delete(changeId);
  }

  // Keep the exact style node (and its cascade position) when a draft becomes a saved change.
  function adopt(from, to) {
    const s = styles.get(from);
    if (!s || from === to) return;
    styles.delete(from);
    s.el.dataset.mafwCss = to;
    styles.set(to, s);
  }

  return { forChange, call, report, remove, adopt, onUrl: (fn, changeId = '') => urlListeners.add({ changeId, fn }) };
})();
