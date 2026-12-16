// HTTP client for the CLI and the MCP server.
import { loadConfig, readToken } from './config.js';

export function companionUrl() {
  return process.env.MAFW_URL || `http://127.0.0.1:${loadConfig().port}`;
}

export class NotRunning extends Error {
  constructor() {
    super('The companion is not running. Start it: mafw start');
  }
}

/** Call the companion API. Throws Error(message from the companion) on non-2xx. */
export async function api(method, path, body) {
  const headers = { authorization: `Bearer ${readToken()}` };
  if (process.env.MAFW_JOB) headers['x-mafw-job'] = process.env.MAFW_JOB;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(companionUrl() + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new NotRunning();
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export async function health() {
  try {
    const res = await fetch(companionUrl() + '/health');
    return await res.json();
  } catch {
    return null;
  }
}
