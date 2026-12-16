const KINDS = ['hidden', 'visible', 'exists', 'absent', 'text', 'style', 'js'];
const EXTRA_KEYS = {
  hidden: [],
  visible: [],
  absent: [],
  exists: ['min', 'max'],
  text: ['includes'],
  style: ['prop', 'min', 'max', 'equals'],
  js: ['message'],
};
const WORLDS = ['USER_SCRIPT', 'MAIN'];
const RUN_AT = ['document_start', 'document_end', 'document_idle'];
const MATCH_RE = /^(<all_urls>|(\*|https?|file|ftp|wss?):\/\/(\*|\*\.[^/*]+|[^/*]+)?\/.*)$/;

function assertionErrors(a, where) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return [`${where}: must be an object`];
  const kinds = Object.keys(a).filter((k) => KINDS.includes(k));
  if (kinds.length !== 1) return [`${where}: needs exactly one of ${KINDS.join('|')}, has ${kinds.length}`];
  const kind = kinds[0];
  const errors = [];
  if (typeof a[kind] !== 'string' || !a[kind].trim()) errors.push(`${where}.${kind}: must be a non-empty string`);
  for (const key of Object.keys(a)) {
    if (key !== kind && !EXTRA_KEYS[kind].includes(key)) errors.push(`${where}: unknown key "${key}" for ${kind}`);
  }
  for (const key of ['min', 'max']) {
    if (key in a && typeof a[key] !== 'number') errors.push(`${where}.${key}: must be a number`);
  }
  if (kind === 'text' && typeof a.includes !== 'string') errors.push(`${where}.includes: required string`);
  if (kind === 'style') {
    if (typeof a.prop !== 'string' || !a.prop) errors.push(`${where}.prop: required string`);
    if (!('min' in a || 'max' in a || 'equals' in a)) errors.push(`${where}: style needs min, max or equals`);
    if ('equals' in a && typeof a.equals !== 'string') errors.push(`${where}.equals: must be a string`);
  }
  if (kind === 'js' && 'message' in a && (typeof a.message !== 'string' || !a.message.trim() || a.message.length > 120)) {
    errors.push(`${where}.message: use 1 to 120 characters`);
  }
  if (kind === 'js' && !errors.length) {
    const err = scriptError(a.js);
    if (err) errors.push(`${where}.js: ${err}`);
  }
  return errors;
}

/** Errors in a check.json value; empty array = valid. */
export function checkErrors(check) {
  if (!check || typeof check !== 'object' || Array.isArray(check)) return ['check.json: must be an object'];
  const errors = [];
  for (const key of Object.keys(check)) {
    if (!['timeoutMs', 'when', 'assert'].includes(key)) errors.push(`check.json: unknown key "${key}"`);
  }
  if ('timeoutMs' in check && !(Number.isFinite(check.timeoutMs) && check.timeoutMs >= 200 && check.timeoutMs <= 60000)) {
    errors.push('check.json timeoutMs: must be a number between 200 and 60000');
  }
  if ('when' in check) {
    if (!Array.isArray(check.when)) errors.push('check.json when: must be an array');
    else check.when.forEach((a, i) => errors.push(...assertionErrors(a, `when[${i}]`)));
  }
  if (!Array.isArray(check.assert) || !check.assert.length) errors.push('check.json assert: must be a non-empty array');
  else check.assert.forEach((a, i) => errors.push(...assertionErrors(a, `assert[${i}]`)));
  return errors;
}

/** Syntax error message of a script body, or null if it parses. */
export function scriptError(source) {
  if (typeof source !== 'string') return 'must be a string';
  try {
    new Function(source);
    return null;
  } catch (err) {
    return `${err.name}: ${err.message}`;
  }
}

/**
 * The settings an agent (or the MCP) may set in change.json, merged over `base`.
 * Returns { meta, errors }.
 */
export function changeMeta(input, base) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const meta = {
    name: base.name,
    matches: base.matches,
    excludeMatches: base.excludeMatches || [],
    world: base.world || 'USER_SCRIPT',
    runAt: base.runAt || 'document_idle',
  };
  for (const key of Object.keys(meta)) if (src[key] !== undefined) meta[key] = src[key];
  const errors = [];
  if (typeof meta.name !== 'string' || !meta.name.trim()) errors.push('change.json name: required string');
  else meta.name = meta.name.trim().slice(0, 60);
  for (const key of ['matches', 'excludeMatches']) {
    const list = meta[key];
    if (!Array.isArray(list) || (key === 'matches' && !list.length)) errors.push(`change.json ${key}: must be a${key === 'matches' ? ' non-empty' : 'n'} array`);
    else for (const p of list) if (typeof p !== 'string' || !MATCH_RE.test(p)) errors.push(`change.json ${key}: "${p}" is not a Chrome match pattern`);
  }
  if (!WORLDS.includes(meta.world)) errors.push(`change.json world: must be ${WORLDS.join(' or ')}`);
  if (!RUN_AT.includes(meta.runAt)) errors.push(`change.json runAt: must be one of ${RUN_AT.join(', ')}`);
  return { meta, errors };
}
