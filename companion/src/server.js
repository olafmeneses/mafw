// HTTP API for the CLI and the MCP server. Bearer token on everything but /health.
// Two kinds of token: the master token (~/.mafw/token: CLI, MCP, everything) and a job token, minted per
// agent run and revoked when it ends, good only for that job's own tab and its preview/done.
import crypto from 'node:crypto';
import { BUILD_ID, VERSION } from './paths.js';
import { discoveryStatus, providers } from './models.js';
import { loadConfig } from './config.js';
import { HttpError } from './errors.js';
import * as store from './store.js';

const RPC_METHODS = ['query', 'html', 'eval', 'screenshot', 'preview', 'reload', 'tabs'];
const JOB_RPC_METHODS = ['query', 'html', 'eval', 'screenshot'];
const MAX_BODY = 8 * 1024 * 1024;

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

/** { master: true } | { job } | null */
function authorize(engine, req) {
  const header = String(req.headers.authorization || '');
  const given = Buffer.from(header);
  const want = Buffer.from(`Bearer ${engine.token}`);
  if (given.length === want.length && crypto.timingSafeEqual(given, want)) return { master: true };
  const m = /^Bearer ([0-9a-f]{64})$/.exec(header);
  const job = m ? engine.jobs.jobForToken(m[1]) : null;
  return job ? { job } : null;
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError('Request too large', 413);
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError('Body is not JSON');
  }
}

function needChange(id) {
  const c = store.getChange(id);
  if (!c) throw new HttpError(`No change ${id}`, 404);
  return c;
}

function needJob(jobs, id) {
  const job = jobs.get(id);
  if (!job) throw new HttpError(`No job ${id}`, 404);
  return job;
}

/** What a job token may do: its own tab (no other tab, no tab list), its own preview and done. */
async function jobRoute(engine, req, method, parts, job) {
  const [a, id, action] = parts;
  const given = req.headers['x-mafw-job'];
  if (given && given !== job.id) throw new HttpError('This token belongs to another job', 403);
  if (method !== 'POST') throw new HttpError('Not allowed with a job token', 403);
  const body = await readBody(req);
  // A continuation reuses the job directory and ID, but never the old process's authority.
  if (authorize(engine, req)?.job !== job) throw new HttpError('Job token expired', 403);
  if (a === 'rpc' && !id) {
    if (!JOB_RPC_METHODS.includes(body.method)) throw new HttpError(`Not allowed inside a job: ${body.method}`, 403);
    return engine.rpc(body.method, body.params || {}, job.id);
  }
  if (a === 'jobs' && id === job.id) {
    if (action === 'preview') return engine.jobs.preview(id, body.visual === true);
    if (action === 'done') return engine.jobs.finish(id, typeof body.summary === 'string' ? body.summary : '');
  }
  throw new HttpError('Not allowed with a job token', 403);
}

async function route(engine, req, method, parts) {
  const [a, id, action] = parts;
  // Master-only. Job tokens take a separate route and cannot drive setup.
  if (a === 'setup' && method === 'POST' && parts.length === 2) {
    if (id === 'refresh') {
      await engine.refreshModels();
      return { ok: true };
    }
    if (id === 'details') return engine.hub.rpc('setupDetails', {});
    if (id === 'status') {
      const connected = engine.hub.connected;
      const browser = connected ? await engine.hub.rpc('setupStatus', {}).catch(() => null) : null;
      const models = loadConfig().models;
      const agents = providers.filter(p => discoveryStatus(p.agent) === 'Signed in' &&
        models.some(m => m.agent === p.agent)).map(p => p.name);
      return { version: VERSION, build: BUILD_ID, agents, connected,
        scripts: browser?.scripts === true, matching: browser?.version === VERSION &&
          browser?.display === (BUILD_ID ? VERSION + ' (' + BUILD_ID + ')' : VERSION) };
    }
  }
  if (a === 'changes') {
    if (!id && method === 'GET') return engine.listChanges();
    if (!id && method === 'POST') return engine.saveChange(await readBody(req));
    if (id && !action && method === 'GET') return engine.changeView(needChange(id));
    if (id && !action && method === 'PATCH') {
      needChange(id);
      store.patchChange(id, await readBody(req));
      engine.scheduleState();
      return engine.changeView(store.getChange(id));
    }
    if (id && !action && method === 'DELETE') {
      needChange(id);
      engine.deleteChange(id);
      return { ok: true };
    }
  }
  if (a === 'jobs') {
    if (!id && method === 'GET') return engine.jobs.list();
    if (id && !action && method === 'GET') return engine.jobs.public(needJob(engine.jobs, id));
    if (id && action === 'cancel' && method === 'POST') return engine.jobs.public(engine.jobs.cancel(id));
    if (id && action === 'preview' && method === 'POST') return engine.jobs.preview(id, (await readBody(req)).visual === true);
    if (id && action === 'done' && method === 'POST') {
      const { summary } = await readBody(req);
      return engine.jobs.finish(id, typeof summary === 'string' ? summary : '');
    }
  }
  if (a === 'rpc' && !id && method === 'POST') {
    const body = await readBody(req);
    if (!RPC_METHODS.includes(body.method)) throw new HttpError(`Unknown RPC method ${body.method}`);
    return engine.rpc(body.method, body.params || {}, req.headers['x-mafw-job'] || null);
  }
  throw new HttpError('Not found', 404);
}

export async function handleHttp(engine, req, res) {
  let url;
  let parts;
  try {
    url = new URL(req.url, 'http://127.0.0.1');
    parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return send(res, 400, { error: 'Bad URL' }); // a throw here would be an unhandled rejection: the daemon would exit
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    return send(res, 200, { ok: true, version: VERSION, buildId: BUILD_ID, extConnected: engine.hub.connected });
  }
  const auth = authorize(engine, req);
  if (!auth) return send(res, 401, { error: 'Missing or wrong token' });
  try {
    send(res, 200, await (auth.job ? jobRoute(engine, req, req.method, parts, auth.job) : route(engine, req, req.method, parts)));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : /^No (change|version) /.test(err.message) ? 404 : 400;
    send(res, status, { error: err.message });
  }
}
