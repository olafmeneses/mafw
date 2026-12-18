// Manual check with the real agent (costs tokens): node tests/e2e/real-agent.mjs [claude|codex]
// Runs real jobs on real sites and a real repair on the fixture site, prints timings and results.
import { startHarness, agentFlow, waitFor, sleep } from './harness.js';

const agent = process.argv[2] || 'claude';
if (!['codex', 'claude'].includes(agent)) throw new Error('Choose codex or claude');
// The isolated harness disables discovery. Pin only the requested CLI and use its default model.
const h = await startHarness({ agent, defaultRepair: 'auto', extraConfig: {
  models: { custom: [{ id: agent, label: agent, agent, model: null }] },
} });
const out = [];
async function run(name, url, selector, prompt, verify) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return { job: {} };
  try { return await run1(name, url, selector, prompt, verify); } catch (e) { process.exitCode = 1; console.log(JSON.stringify({ name, crashed: e.message.slice(0, 500) })); return { job: {} }; }
}
async function run1(name, url, selector, prompt, verify) {
  const page = await h.open(url, { waitUntil: 'domcontentloaded' }); await page.waitForSelector(selector, { timeout: 15000 }).catch(() => {});
  const t0 = Date.now();
  const steps = new Set();
  const job = await agentFlow(h, page, selector, prompt, {
    timeout: 240000,
    onRunning: async (j) => { for (let i = 0; i < 2400; i++) { const x = (await h.jobs()).find((y) => y.id === j.id); if (!x || ['done','failed','cancelled'].includes(x.status)) break; if (x.step) steps.add(x.step); await sleep(100); } },
  });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  let ok = null;
  if (job.status === 'done') { await page.reload({ waitUntil: 'load' }); await sleep(1500); ok = await page.evaluate(verify).catch((e) => 'verify error ' + e.message); }
  out.push({ name, status: job.status, secs, verifiedAfterReload: ok, summary: job.summary, error: job.error, steps: [...steps] });
  console.log(JSON.stringify(out.at(-1)));
  return { page, job };
}

try {
  await run('HN hide scores', 'https://news.ycombinator.com/', '.subline .score', 'Hide the entire score and the entire comments link for every story, including the text, using display:none.',
    () => document.querySelectorAll('.titleline').length > 0 &&
      [...document.querySelectorAll('.subline .score, .subline a')].filter(e => /^\s*\d+\s+(?:points?|comments?)\s*$/i.test(e.textContent)).every(e => !e.checkVisibility()));
  await run('HN add link', 'https://news.ycombinator.com/', '.titleline > a', 'add a small grey "comments" link right after every story title that opens its comments page',
    () => [...document.querySelectorAll('.titleline a')].filter(a => a.textContent.trim().toLowerCase() === 'comments' && a.href.includes('item?id=')).length >= 10);
  await run('Wikipedia reading', 'https://en.wikipedia.org/wiki/Typewriter', '#mw-content-text p:not(.mw-empty-elt)', 'make the article text a serif font at 19px with more line height',
    () => getComputedStyle(document.querySelector('#mw-content-text p:not(.mw-empty-elt)')).fontSize === '19px');
  // Real repair: create on fixture v1, then simulate a redesign.
  const { job } = await run('Fixture hide promo', h.fixture.url('/'), '#promo-banner', 'Hide the promo banner with CSS targeting #promo-banner. Check that the selected banner exists and is hidden.', () => document.querySelector('#promo-banner')?.checkVisibility() === false);
  if (job.status === 'done') {
    h.fixture.setVersion(2);
    const page = await h.open(h.fixture.url('/'));
    const t0 = Date.now();
    const rep = await waitFor(async () => (await h.jobs()).find((j) => j.changeId === job.changeId && j.kind === 'repair' && ['done','failed','awaiting_approval'].includes(j.status)), { timeout: 240000, interval: 500, message: 'repair' }).catch((e) => ({ status: 'timeout ' + e.message }));
    await page.reload({ waitUntil: 'load' }); await sleep(1500);
    const st = (await h.change(job.changeId)).status;
    const verifiedAfterReload = await page.evaluate(() => document.querySelector('#top-offer')?.checkVisibility() === false);
    out.push({ verifiedAfterReload, name: 'Fixture repair after redesign', status: rep.status, secs: ((Date.now() - t0) / 1000).toFixed(1), changeStatus: st, summary: rep.summary, error: rep.error });
    console.log(JSON.stringify(out.at(-1)));
  }
} finally {
  if (!out.length || out.some(r => r.status !== 'done' || r.verifiedAfterReload !== true)) process.exitCode = 1;
  if (!process.env.MAFW_E2E_KEEP) await h.close(); else process.exit(process.exitCode || 0);
}
