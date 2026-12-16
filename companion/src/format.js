// Compact, readable output for agents and people (never giant JSON dumps).

function oneLine(text, max) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function box(rect) {
  if (!rect) return '';
  return `${Math.round(rect.width)}×${Math.round(rect.height)} at ${Math.round(rect.x)},${Math.round(rect.y)}`;
}

/** RPC `query` result → { matches, count }. The extension answers { count, items }. */
export function queryMatches(result) {
  const matches = Array.isArray(result) ? result : result?.items || result?.matches || [];
  return { matches, count: Array.isArray(result) ? result.length : result?.count ?? matches.length };
}

export function formatQuery(selector, result) {
  const { matches, count } = queryMatches(result);
  if (!count) return `0 matches for ${selector}`;
  const head = `${count} match${count === 1 ? '' : 'es'} for ${selector}${matches.length < count ? ` (showing ${matches.length})` : ''}`;
  const blocks = matches.map((m, i) => {
    const lines = [`[${i + 1}] <${m.tag}> ${m.visible ? 'visible' : 'hidden'}${m.rect ? ' ' + box(m.rect) : ''}`];
    if (m.selector) lines.push(`    selector: ${m.selector}`);
    if (m.text) lines.push(`    text: ${oneLine(m.text, 200)}`);
    if (m.html) lines.push(`    html: ${m.html}`);
    return lines.join('\n');
  });
  return [head, ...blocks].join('\n');
}

/** A check result as PASS / FAIL lines. */
export function formatResult(result) {
  if (!result || !result.status) return 'No result';
  const ms = result.durationMs != null ? ` (${result.durationMs} ms)` : '';
  if (result.status === 'pass') return `PASS${ms}`;
  if (result.status === 'skipped') return `SKIPPED${ms}: the "when" preconditions never held on this page`;
  const lines = [`${result.status.toUpperCase()}${ms}`];
  if (result.error) lines.push(`script error: ${result.error}`);
  for (const f of result.failures || []) lines.push(`- assert[${f.index}] ${JSON.stringify(f.assertion)}: ${f.detail}`);
  return lines.join('\n');
}

/** Any JSON value, pretty but bounded. */
export function formatValue(value, max = 20000) {
  if (value === undefined) return 'undefined';
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return text.length > max ? text.slice(0, max) + `\n…(${text.length - max} more chars)` : text;
}

const DOT = { ok: 'ok', broken: 'BROKEN', fixing: 'fixing', review: 'review', off: 'off', unknown: '-' };

export function formatChanges(changes) {
  if (!changes.length) return 'No changes yet.';
  const width = Math.max(...changes.map((c) => c.id.length));
  return changes.map((c) => `${(DOT[c.status] || c.status).padEnd(7)} ${c.id.padEnd(width)}  v${c.version}  ${c.repair.padEnd(4)}  ${c.name}`).join('\n');
}

export function formatJob(job) {
  const what = job.status === 'failed' ? job.error : job.summary || job.step || '';
  return `${job.id}  ${job.kind.padEnd(6)} ${job.status.padEnd(17)} ${job.changeId || '(new)'}  ${oneLine(what, 80)}`;
}
