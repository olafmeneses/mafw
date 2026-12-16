// Chrome match patterns (https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns).
const cache = new Map();

function compile(pattern) {
  if (pattern === '<all_urls>') return /^(https?|wss?|ftp|file):\/\//;
  const m = /^(\*|https?|wss?|ftp|file|urn):\/\/(\*|\*\.[^/*]+|[^/*]*)(\/.*)$/.exec(pattern);
  if (!m) return null;
  const [, scheme, host, path] = m;
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const schemeRe = scheme === '*' ? 'https?' : esc(scheme);
  let hostRe;
  if (host === '*') hostRe = '[^/]*';
  else {
    const [name, port] = host.split(':');
    const nameRe = name.startsWith('*.') ? `([^/:]*\\.)?${esc(name.slice(2))}` : esc(name);
    hostRe = `${nameRe}${port ? (port === '*' ? '(:\\d+)?' : `:${port}`) : '(:\\d+)?'}`;
  }
  const pathRe = path.split('*').map(esc).join('.*');
  return new RegExp(`^${schemeRe}://${hostRe}${pathRe}$`);
}

export function matchesPattern(pattern, url) {
  if (!cache.has(pattern)) cache.set(pattern, compile(pattern));
  return cache.get(pattern)?.test(url) ?? false;
}

export function changeMatchesUrl(change, url) {
  if (!url) return false;
  const bare = url.split('#')[0];
  return (change.matches ?? []).some((p) => matchesPattern(p, bare))
    && !(change.excludeMatches ?? []).some((p) => matchesPattern(p, bare));
}
