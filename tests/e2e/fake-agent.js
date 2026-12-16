#!/usr/bin/env node
// Deterministic stand-in for a coding agent (`agent: "fake"` in config.json, or env MAFW_AGENT=fake).
// Runs in the job dir (cwd) with env MAFW_JOB, MAFW_URL, MAFW_TOKEN, like `claude -p` would.
//
// It prints stream-json lines shaped like `claude -p --output-format stream-json --verbose`
// (system/init, assistant messages with text + tool_use blocks, user messages with tool_result,
// a final result line), so the companion's step mapping is exercised. It talks to the companion over
// the HTTP API (the same calls the `mafw` CLI makes): POST /rpc with X-Mafw-Job, POST /jobs/:id/preview,
// POST /jobs/:id/done.
//
// Decisions, by keywords in the prompt (create/edit jobs):
//   "fail"            check that can never pass ({absent: "body"})
//   "add button"      mafw.each(sel) appends <button data-mafw="fake-btn">
//   "red"             color: red on the picked element
//   "hide" (default)  display: none on the picked element
//   "slow"            waits 3 s before writing (to watch the progress pill / cancel)
//   "crash"           exits 1 without writing anything
// Repair jobs: reads the marker comment the fake agent left in draft/script.js (old selector + element
// text), asks the live page for the element that now carries that text (RPC eval), swaps selectors.
//
// Env knobs: FAKE_AGENT_DELAY_MS (pause between steps, default 150), FAKE_AGENT_LOG (append a trace).

import fs from 'node:fs';
import path from 'node:path';

const JOB = process.env.MAFW_JOB;
const BASE = (process.env.MAFW_URL || 'http://127.0.0.1:47771').replace(/\/$/, '');
const TOKEN = process.env.MAFW_TOKEN || readTokenFallback();
const DELAY = Number(process.env.FAKE_AGENT_DELAY_MS ?? 150);
const cwd = process.cwd();
const sessionId = `fake-${Date.now().toString(36)}`;
let toolN = 0;

function readTokenFallback() {
  try {
    const home = process.env.MAFW_HOME || path.join(process.env.HOME || '', '.mafw');
    return fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
  } catch { return ''; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function emit(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
function trace(...a) {
  if (process.env.FAKE_AGENT_LOG) fs.appendFileSync(process.env.FAKE_AGENT_LOG, `[${JOB}] ${a.join(' ')}\n`);
}
function say(text) {
  emit({ type: 'assistant', session_id: sessionId, message: { id: `msg_${toolN}`, type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text }] } });
}
// One tool call: emits the tool_use, runs fn, emits the tool_result.
async function tool(name, input, fn) {
  const id = `toolu_fake_${++toolN}`;
  emit({ type: 'assistant', session_id: sessionId, message: { id: `msg_${toolN}`, type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'tool_use', id, name, input }] } });
  let out, isError = false;
  try { out = await fn(); } catch (e) { out = String(e?.message || e); isError = true; }
  emit({ type: 'user', session_id: sessionId, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: typeof out === 'string' ? out : JSON.stringify(out), is_error: isError }] } });
  if (isError) throw new Error(out);
  await sleep(DELAY);
  return out;
}

async function api(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, 'x-mafw-job': JOB || '' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${text.slice(0, 300)}`);
  return data;
}
const rpc = (method, params = {}) => api('POST', '/rpc', { method, params });

function readJson(f) { try { return JSON.parse(fs.readFileSync(path.join(cwd, f), 'utf8')); } catch { return null; } }
function readText(f) { try { return fs.readFileSync(path.join(cwd, f), 'utf8'); } catch { return null; } }
function writeDraft(name, content) {
  fs.mkdirSync(path.join(cwd, 'draft'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'draft', name), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
}

// Find the first `elements` array anywhere in context.json (the exact nesting is the companion's choice).
function findKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return undefined;
  if (key in obj && obj[key] != null) return obj[key];
  for (const v of Object.values(obj)) { const r = findKey(v, key, depth + 1); if (r !== undefined) return r; }
  return undefined;
}

function originOf(url) { try { return new URL(url).origin; } catch { return null; } }
const q = (s) => JSON.stringify(s);

// --- page-side helper (evaluated via RPC eval as a function body): find an element by its text -------
const FIND_BY_TEXT = (text) => `
  const want = ${JSON.stringify(text)};
  const all = [...document.body.querySelectorAll('*')].filter((el) => !el.closest('[data-mafw]') && (el.textContent || '').trim().includes(want));
  // innermost element that contains the text
  const el = all.filter((e) => !all.some((o) => o !== e && e.contains(o)))[0];
  if (!el) return null;
  const hashed = (c) => /^(css|sc|jsx|emotion)-[a-z0-9]+$/i.test(c) || /[0-9]{3,}/.test(c);
  let sel = null;
  if (el.id) sel = '#' + CSS.escape(el.id);
  else {
    const cls = [...el.classList].filter((c) => !hashed(c));
    sel = el.tagName.toLowerCase() + cls.map((c) => '.' + CSS.escape(c)).join('');
  }
  return { selector: sel, count: document.querySelectorAll(sel).length, tag: el.tagName.toLowerCase() };
`;

function buildCreate(prompt, sel, label, text) {
  const p = prompt.toLowerCase();
  const marker = `/* mafw-fake: ${JSON.stringify({ selector: sel, text: (text || '').trim().slice(0, 60) })} */\n`;
  if (/\bfail/.test(p)) {
    return {
      name: 'Never passes',
      script: marker + `mafw.css(${q(`${sel}{outline:2px solid orange!important}`)});\n`,
      check: { timeoutMs: 1500, assert: [{ absent: 'body' }] },
      summary: 'Wrote a check that cannot pass',
    };
  }
  if (/add (a )?button/.test(p)) {
    return {
      name: `Button on ${label}`,
      script: marker + `mafw.each(${q(sel)}, (el) => {\n  if (el.querySelector('[data-mafw="fake-btn"]')) return;\n  const b = mafw.el('<button type="button">MAFW</button>');\n  mafw.mark(b, 'fake-btn');\n  el.append(b);\n});\n`,
      check: { assert: [{ visible: '[data-mafw="fake-btn"]' }] },
      summary: `Added a button to ${label}`,
    };
  }
  if (/\bred\b/.test(p)) {
    return {
      name: `Red ${label}`,
      script: marker + `mafw.css(${q(`${sel}{color:rgb(255, 0, 0)!important}`)});\n`,
      check: { assert: [{ exists: sel, min: 1 }, { style: sel, prop: 'color', equals: 'rgb(255, 0, 0)' }] },
      summary: `Made ${label} red`,
    };
  }
  return {
    name: `Hide ${label}`,
    script: marker + `mafw.css(${q(`${sel}{display:none!important}`)});\n`,
    check: { assert: [{ exists: sel, min: 1 }, { hidden: sel }] },
    summary: `Hid ${label}`,
  };
}

async function main() {
  const job = readJson('job.json') || {};
  const ctx = readJson('context.json') || {};
  const promptMd = readText('prompt.md') || '';
  const kind = job.kind || ctx.kind || (/repair/i.test(promptMd.slice(0, 400)) ? 'repair' : 'create');
  const userPrompt = String(job.prompt ?? ctx.prompt ?? findKey(ctx, 'prompt') ?? '');
  const url = job.url || ctx.url || findKey(ctx, 'url') || '';
  trace('start', kind, JSON.stringify(userPrompt), url);

  emit({ type: 'system', subtype: 'init', session_id: sessionId, cwd, model: 'fake', tools: ['Bash', 'Read', 'Write'], permissionMode: 'bypassPermissions' });
  if (/\bcrash\b/i.test(userPrompt)) { say('Crashing on purpose.'); process.exit(1); }

  await tool('Read', { file_path: path.join(cwd, 'context.json') }, async () => JSON.stringify(ctx).slice(0, 500));

  let summary;
  if (kind === 'repair') {
    const oldScript = readText('draft/script.js') || '';
    const oldCheck = readJson('draft/check.json') || { assert: [] };
    const m = /\/\* mafw-fake: (\{.*?\}) \*\//.exec(oldScript);
    let oldSel, text;
    if (m) ({ selector: oldSel, text } = JSON.parse(m[1]));
    else {
      // Not one of ours (e.g. an instant hide): the selector is the first thing before "{" in mafw.css(...).
      const cm = /mafw\.css\((["'`])(.+?)\{/.exec(oldScript);
      oldSel = cm && cm[2].trim();
    }
    say(`The check fails, looking for what ${oldSel} became.`);
    const found = text
      ? await tool('Bash', { command: `mafw page eval '<find element by text ${q(text)}>'` }, () => rpc('eval', { code: FIND_BY_TEXT(text) }))
      : null;
    const newSel = found && (found.result?.selector || found.selector);
    if (!oldSel || !newSel) {
      say('Could not find the element on the page any more.');
      emit({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: sessionId, result: 'element not found' });
      process.exit(2);
    }
    await tool('Bash', { command: `mafw page query ${q(newSel)} --no-html` }, () => rpc('query', { selector: newSel, html: false, limit: 5 }));
    const swap = (s) => s.split(oldSel).join(newSel);
    const script = swap(oldScript);
    const check = JSON.parse(swap(JSON.stringify(oldCheck)));
    await tool('Write', { file_path: 'draft/script.js', content: script }, async () => { writeDraft('script.js', script); return 'ok'; });
    await tool('Write', { file_path: 'draft/check.json', content: JSON.stringify(check) }, async () => { writeDraft('check.json', check); return 'ok'; });
    summary = `Moved from ${oldSel} to ${newSel}`;
  } else {
    const elements = findKey(ctx, 'elements') || [];
    const el = elements[0] || {};
    const sel = el.selector || 'body';
    const label = el.label || el.tag || 'element';
    say(`Picked ${label} (${sel}). Checking it on the page.`);
    await tool('Bash', { command: `mafw page query ${q(sel)} --no-html` }, () => rpc('query', { selector: sel, html: false, limit: 5 }));
    if (/\bslow\b/i.test(userPrompt)) await sleep(3000);
    const plan = buildCreate(userPrompt, sel, label, el.text);
    const existing = readJson('draft/change.json') || {};
    const origin = originOf(url) || originOf(findKey(ctx, 'page')?.url);
    const changeJson = { ...existing, name: existing.name || plan.name, matches: existing.matches || [`${origin}/*`], world: 'USER_SCRIPT', runAt: 'document_idle' };
    await tool('Write', { file_path: 'draft/script.js', content: plan.script }, async () => { writeDraft('script.js', plan.script); return 'ok'; });
    await tool('Write', { file_path: 'draft/check.json', content: JSON.stringify(plan.check) }, async () => { writeDraft('check.json', plan.check); return 'ok'; });
    await tool('Write', { file_path: 'draft/change.json', content: JSON.stringify(changeJson) }, async () => { writeDraft('change.json', changeJson); return 'ok'; });
    summary = plan.summary;
  }

  let result;
  try {
    result = await tool('Bash', { command: 'mafw preview --visual' }, () => api('POST', `/jobs/${JOB}/preview`, { visual:true }));
  } catch (e) { throw new Error('Preview failed: ' + e.message); }
  const status = result?.status || result?.result?.status;
  trace('preview', status);
  if (status !== 'pass') say(`Preview did not pass (${status}); stopping here.`);
  await tool('Bash', { command: `mafw done ${q(summary)}` }, () => api('POST', `/jobs/${JOB}/done`, { summary }));
  // Like Claude: the closing `result` event, the one with the cost, comes a moment after `mafw done`.
  await sleep(Number(process.env.FAKE_AGENT_RESULT_DELAY_MS ?? 400));
  emit({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: summary, num_turns: toolN, duration_ms: 0, total_cost_usd: 0.0123 });
  trace('end', summary);
}

main().catch((e) => {
  trace('error', e.stack || e);
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: sessionId, result: String(e.message || e) });
  process.exit(1);
});
