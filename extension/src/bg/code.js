// Builds the code strings injected into pages from the files in src/runtime (one source of truth,
// fetched once per worker).
const FILES = ['prelude', 'assert', 'checker', 'inspect'];
let runtime;

export function loadRuntime() {
  runtime ??= Promise.all(FILES.map((f) => fetch(chrome.runtime.getURL(`src/runtime/${f}.js`)).then((r) => r.text())))
    .then((texts) => {
      const rt = Object.fromEntries(FILES.map((f, i) => [f, texts[i]]));
      rt.hash = hash(texts.join('\n'));
      return rt;
    });
  return runtime;
}

// FNV-1a, enough to notice that a registration changed.
export function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `${s.length.toString(36)}${(h >>> 0).toString(36)}`;
}

// Preview reloads the tab with the committed version of a change switched off: bg writes
// sessionStorage 'mafw:suppress' = {changeId, until, sig} where sig is this change's suppress token, a
// random value only bg and the registered code know (rotated after every preview, so a page that read
// it from sessionStorage cannot reuse it). The test is a strict-mode expression that hands the token to
// no function the page could have replaced (MAIN world): only === compares it.
export function suppressCheck(changeId, token) {
  return `(() => { 'use strict'; try {
  const v = JSON.parse(sessionStorage.getItem('mafw:suppress'));
  return !!v && v.changeId === ${JSON.stringify(changeId)} && v.sig === ${JSON.stringify(token)} && Date.now() < v.until;
} catch { return false; } })()`;
}

// The change's script inside the prelude and an async wrapper: a throw or rejection is reported as a
// mafw:error event instead of breaking the page. With `suppressToken` it honours preview's flag.
export function changeCode(rt, changeId, script, { suppressToken = null } = {}) {
  const id = JSON.stringify(changeId);
  return `${suppressToken ? `if (!${suppressCheck(changeId, suppressToken)}) ` : ''}(() => {
${rt.prelude}
const mafw = __mafwCore.forChange(${id});
__mafwCore.call(${id}, async () => {
${script}
});
})();
//# sourceURL=mafw/${changeId}.js`;
}

// SUPPRESSED (a valid preview flag) makes the checker report "skipped" instead of checking.
export function checkerCode(rt, { changeId, version, check, previewId = null, suppressToken = null }) {
  const meta = JSON.stringify({ changeId, version, check, previewId });
  return `(() => {
${rt.prelude}
${rt.assert}
const META = ${meta};
const SUPPRESSED = ${!previewId && suppressToken ? suppressCheck(changeId, suppressToken) : 'false'};
${rt.checker}
})();
//# sourceURL=mafw-check/${changeId}.js`;
}

// A script whose only effect is mafw.css("…") calls can be taken back in place (the style goes); anything
// else may have changed the DOM, and only a reload undoes that.
export function cssOnly(script) {
  if (typeof script !== 'string') return false;
  const lit = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\`(?:[^\`\\$]|\\.)*\`)`;
  const rest = script
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(new RegExp(String.raw`mafw\.css\(\s*${lit}(?:\s*\+\s*${lit})*\s*\)\s*;?`, 'g'), '');
  return rest.trim() === '';
}

// Evaluates to true once the changes' helper effects are gone from this world (or none ran here), false
// when the page's runtime is too old to know how (then the caller reloads).
export function takeBackCode(ids) {
  return `(() => {
  const core = globalThis[Symbol.for('mafw.core')];
  if (!core) return true;
  if (typeof core.remove !== 'function') return false;
  for (const id of ${JSON.stringify(ids)}) core.remove(id);
  return true;
})();`;
}

// Runs `expr` (an expression using the inspect helpers) and evaluates to a JSON string
// {ok: value} or {error: message}, so failures survive userScripts.execute.
export function inspectCode(rt, expr) {
  return `(async () => {
${rt.assert}
${rt.inspect}
try {
  return JSON.stringify({ ok: toJsonSafe(await (${expr})) });
} catch (err) {
  return JSON.stringify({ error: err instanceof Error ? \`\${err.name}: \${err.message}\` : String(err) });
}
})();
//# sourceURL=mafw-rpc.js`;
}
