// What each agent run cost and what it was asked: ~/.mafw/ledger.jsonl, one line per finished job.
// Job dirs are pruned; this file is not, so totals and a change's conversation survive.
import fs from 'node:fs';
import path from 'node:path';
import { home } from './paths.js';

const file = () => path.join(home(), 'ledger.jsonl');
let cache = null;

function load() {
  if (cache) return cache;
  cache = [];
  try {
    for (const line of fs.readFileSync(file(), 'utf8').split('\n')) {
      if (!line) continue;
      try { cache.push(JSON.parse(line)); } catch { /* a torn last line */ }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return cache;
}

export function record(entry) {
  load().push(entry);
  fs.appendFileSync(file(), JSON.stringify(entry) + '\n', { mode: 0o600 });
}

/** { today, week, total } in USD (only runs that reported a cost) and the run counts. */
export function totals(now = new Date()) {
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const week = new Date(day); week.setDate(week.getDate() - 6);
  const out = { today: 0, week: 0, total: 0, runs: 0, runsToday: 0, unpriced: 0, unpricedToday: 0, runsWeek: 0, unpricedWeek: 0 };
  for (const e of load()) {
    const usd = e.usd || 0;
    const at = new Date(e.at);
    if (e.usd == null) {
      out.unpriced++;
      if (at >= day) out.unpricedToday++;
      if (at >= week) out.unpricedWeek++;
    }
    out.total += usd; out.runs++;
    if (at >= week) { out.week += usd; out.runsWeek++; }
    if (at >= day) { out.today += usd; out.runsToday++; }
  }
  for (const k of ['today', 'week', 'total']) out[k] = Math.round(out[k] * 10000) / 10000;
  return out;
}

/** USD spent per change id. */
export function byChange() {
  const out = {};
  for (const e of load()) if (e.changeId && e.usd != null) out[e.changeId] = Math.round(((out[e.changeId] || 0) + e.usd) * 10000) / 10000;
  return out;
}

/** The user's earlier requests on a change that ended done, oldest first (for follow-up turns). */
export function conversation(changeId, limit = 8) {
  return load().filter((e) => e.changeId === changeId && e.status === 'done' && e.kind !== 'repair' && e.prompt)
    .slice(-limit).map((e) => ({ prompt: e.prompt, summary: e.summary }));
}

export function resetCache() { cache = null; }

// Versions and prompts survive pruning the job folders. Restrict results to this
// generation of the change, since deleting and recreating it can reuse the slug.
export function history(change) {
  return load().filter(e => e.changeId === change.id && e.status === 'done' && e.at >= change.createdAt);
}
