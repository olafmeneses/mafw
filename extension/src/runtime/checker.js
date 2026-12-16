// Runs a change's check.json in the page. bg prepends prelude.js, assert.js,
// `const META = {changeId, version, check, previewId}` and `const SUPPRESSED` (a valid preview flag). Polls every 200 ms until every assertion holds
// or the timeout passes, reports once, then only listens (SPA navigation, late script errors).
(() => {
  const { changeId, version, check, previewId } = META;
  const timeoutMs = check.timeoutMs ?? 6000;
  const env = domEnv(document);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let run = 0;
  let running = false;
  let scriptError = null;

  if (SUPPRESSED) {
    // Preview switched the committed version off for this load: nothing ran, so nothing to check.
    send('skipped', performance.now(), location.href);
    return;
  }

  function send(status, t0, url, failures = []) {
    const result = {
      changeId, version, url, status, failures,
      ...(status === 'error' && { error: scriptError }),
      durationMs: Math.round(performance.now() - t0),
      at: new Date().toISOString(),
    };
    try {
      chrome.runtime.sendMessage({ type: 'mafw/checkResult', result, previewId });
    } catch {
      // Extension reloaded under this page: nobody to tell.
    }
  }

  async function start(url) {
    const id = ++run;
    const t0 = performance.now();
    running = true;
    try {
      await sleep(0); // let errors from scripts injected in the same batch surface first
      for (;;) {
        if (id !== run) return;
        if (scriptError) return send('error', t0, url);
        const late = performance.now() - t0 >= timeoutMs;
        if (check.when?.length && (await evaluateAssertions(check.when, env)).length) {
          if (late) return send('skipped', t0, url);
        } else {
          const failures = await evaluateAssertions(check.assert ?? [], env);
          if (id !== run) return;
          if (!failures.length) return send('pass', t0, url);
          if (late) return send('fail', t0, url, failures);
        }
        await sleep(200);
      }
    } finally {
      if (id === run) running = false;
    }
  }

  document.addEventListener('mafw:error', (e) => {
    if (e.detail?.changeId !== changeId || scriptError) return;
    scriptError = e.detail.message;
    if (!running && !previewId) send('error', performance.now(), location.href);
  });
  document.dispatchEvent(new CustomEvent('mafw:errors?', { detail: changeId }));

  if (!previewId) __mafwCore.onUrl(start, changeId);
  start(location.href);
})();
