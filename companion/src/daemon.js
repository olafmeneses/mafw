import { Recorder, voiceInstalled } from './voice.js';
// The daemon: extension messages, change status, state broadcasts, and the HTTP/WS server.
import fs from 'node:fs';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { ensureToken, loadConfig, modelSettings, pinRepairModel, resolveModel, resolveRepairModel, updateModels } from './config.js';
import { discover, providers } from './models.js';
import { home } from './paths.js';
import { ExtensionHub } from './ext.js';
import { previewBytes, JobManager, RUNNING } from './jobs.js';
import { EXTENSION_ORIGIN } from './native.js';
import { HttpError } from './errors.js';
import * as ledger from './ledger.js';
import { siteFromUrl, siteFromMatch, originPattern } from './ids.js';
import { changeMeta, checkErrors, scriptError } from './validate.js';
import { handleHttp } from './server.js';
import * as store from './store.js';

const STATE_DEBOUNCE_MS = 50;

export class Engine {
  constructor({ port, token }) {
    this.port = port;
    this.token = token;
    this.hub = new ExtensionHub({ token, port });
    this.recorder = new Recorder(this.hub);
    this.results = new Map(); // changeId → last check result (current version only)
    // Agents get MAFW_TOKEN = their own job token (jobs.js), never this one.
    this.jobs = new JobManager({ hub: this.hub, results: this.results, env: { MAFW_URL: `http://127.0.0.1:${port}` } });
    this.jobs.load();
    const config = loadConfig();
    if (process.env.MAFW_TEST_NO_PROBES !== '1' && providers.some(p => p.agent === config.agent)) {
      const refresh = () => this.refreshModels().catch(err => console.warn('Model discovery:', err.message));
      refresh();
      this.discoveryTimer = setInterval(refresh, 300000);
    }
    this.stateTimer = null;
    this.jobs.on('job', (job) => {
      // Publish a committed version before an immediate Undo/Delete can coalesce it away.
      if (job.status === 'done' && job.version) this.flushState();
      else this.scheduleState();
      this.hub.broadcast({ type: 'job', job });
    });
    this.hub.on('connect', (conn) => this.hub.send(conn, this.state()));
    this.hub.on('message', (msg, conn) => this.onMessage(msg, conn));
  }

  async refreshModels(agent) {
    if (agent && !providers.some(p => p.agent === agent)) throw new Error('Unknown provider.');
    // Serialize writes to the offline catalog when manual refresh overlaps a timer.
    this.discovery = (this.discovery || Promise.resolve()).catch(() => {}).then(() => discover(loadConfig().agents, undefined, undefined, agent));
    await this.discovery;
    this.flushState();
  }

  // ---- state ----

  changeStatus(change) {
    if (!change.enabled) return 'off';
    const job = this.jobs.activeFor(change.id);
    if (job?.kind === 'repair') return job.status === 'awaiting_approval' ? 'review' : 'fixing';
    const r = this.results.get(change.id);
    if (r?.version === change.version) return r.status === 'pass' ? 'ok' : 'broken';
    return 'unknown';
  }

  changeView({ change, script, check }, config = loadConfig()) {
    const r = this.results.get(change.id);
    return {
      ...change, script, check, status: this.changeStatus(change), repairIssue: this.repairIssue(change, config),
      lastResult: r?.version === change.version ? r : null, versions: [...store.versions(change.id), change.version],
    };
  }

  listChanges(config = loadConfig()) {
    const spent = ledger.byChange();
    return store.listChanges().map((c) => ({ ...this.changeView(c, config), costUsd: spent[c.change.id] ?? null }));
  }

  state() {
    const config = loadConfig();
    const models = config.agent === 'fake' ? [] : config.models.map(({ id, label, note = null, provider, efforts, effort, fast, defaultFast }) => ({ id, label, note, provider, efforts, effort, fast, defaultFast }));
    return {
      type: 'state', changes: this.listChanges(config), jobs: this.jobs.list(),
      config: { agent: config.agent, defaultRepair: config.defaultRepair, model: config.model, models },
      costs: ledger.totals(),
    };
  }

  scheduleState() {
    this.stateTimer ||= setTimeout(() => this.flushState(), STATE_DEBOUNCE_MS);
  }

  flushState() {
    clearTimeout(this.stateTimer);
    this.stateTimer = null;
    if (this.hub.connected) this.hub.broadcast(this.state());
  }

  // ---- extension messages ----

  async onMessage(msg, conn) {
    const ack = (fields) => msg.reqId !== undefined && this.hub.send(conn, { type: 'ack', reqId: msg.reqId, ...fields });
    try {
      const out = await this.handle(msg, conn);
      ack({ ok: true, ...out });
    } catch (err) {
      ack({ ok: false, error: err.message });
    }
  }

  async handle(msg, conn) {
    switch (msg.type) {
      case 'models': {
        if (msg.action === 'refresh') await this.refreshModels(msg.agent);
        else if (msg.action === 'list') await this.discovery;
        else { updateModels(msg); this.flushState(); }
        return modelSettings();
      }
      case 'voiceStatus': return { installed: voiceInstalled(loadConfig().voice) };
      case 'voice': return this.recorder.handle(msg, conn);
      case 'pick': {
        if (typeof msg.prompt !== 'string' || !msg.prompt.trim()) throw new Error('Say what should happen');
        if (typeof msg.url !== 'string') throw new Error('Missing url');
        const job = this.jobs.create({
          kind: msg.changeId ? 'edit' : 'create', changeId: msg.changeId || null, tabId: msg.tabId, url: msg.url, title: msg.title,
          prompt: msg.prompt.trim(), files: msg.files, elements: msg.elements || [], page: msg.page || null, screenshot: msg.screenshot, connId: conn.id,
          effort: msg.effort, fast: msg.fast,
          model: typeof msg.model === 'string' ? msg.model : null,
        });
        return { jobId: job.id };
      }
      case 'history': {
        const current = store.getChange(msg.changeId);
        if (!current) throw new Error('Change no longer exists.');
        return { history:this.jobs.history(current.change) };
      }
      case 'checkResult':
        this.onCheckResult(msg.result, msg.tabId, conn);
        return {};
      case 'setChange':
        store.patchChange(msg.changeId, msg.patch || {});
        this.scheduleState();
        return { changeId: msg.changeId };
      case 'setRepairModel': {
        if (typeof msg.model !== 'string' || !msg.model) throw new Error('Choose a connected model.');
        if (this.jobs.activeFor(msg.changeId)) throw new Error('Finish or dismiss the active job before changing its repair model.');
        const config = loadConfig();
        const repairModel = pinRepairModel(config, resolveModel(config, msg.model));
        resolveRepairModel(config, repairModel);
        store.patchChange(msg.changeId, {}, { repairModel });
        this.scheduleState();
        return { changeId: msg.changeId };
      }
      case 'deleteChange':
        this.deleteChange(msg.changeId);
        return { changeId: msg.changeId };
      case 'revert':
        this.refuseWhileRunning(msg.changeId, 'revert');
        store.revertChange(msg.changeId, msg.version);
        this.scheduleState();
        return { changeId: msg.changeId };
      case 'approve':
      case 'reject':
      case 'undo':
        this.jobs[msg.type](msg.jobId);
        this.scheduleState();
        return { jobId: msg.jobId };
      case 'previewImage': {
        const job = this.jobs.get(msg.jobId);
        if (!job || job.tabId !== msg.tabId || job.status !== 'done') throw new Error('No preview for this tab');
        return { image: 'data:image/png;base64,' + this.jobs.image(job).toString('base64') };
      }
      case 'resumeJob': {
        const job = await this.jobs.resume(msg.jobId, { tabId: msg.tabId, url: msg.url, connId: conn.id });
        return { jobId: job.id };
      }
      case 'cancelJob':
        this.jobs.cancel(msg.jobId);
        return { jobId: msg.jobId };
      case 'repairNow': {
        const current = store.getChange(msg.changeId);
        if (!current) throw new Error(`No change ${msg.changeId}`);
        const last = this.results.get(msg.changeId);
        const job = this.jobs.create({ kind: 'repair', changeId: msg.changeId, tabId: msg.tabId, url: last?.url, failure: last || null, connId: conn.id });
        return { jobId: job.id };
      }
      default:
        throw new Error(`Unknown message type ${msg.type}`);
    }
  }

  repairIssue(change, config = loadConfig()) {
    try { resolveRepairModel(config, change.repairModel); return null; }
    catch (err) { return err.message; }
  }

  onCheckResult(result, tabId, conn) {
    const current = result && store.getChange(result.changeId);
    if (!current || result.version !== current.change.version || result.status === 'skipped') return;
    const before = this.changeStatus(current.change);
    this.results.set(current.change.id, result);
    const { change } = current;
    const failing = result.status === 'fail' || result.status === 'error';
    if (failing && change.enabled && ['ask', 'auto'].includes(change.repair) && !this.jobs.activeFor(change.id) && this.jobs.repairAllowed(change.id, change.version)) {
      const config = loadConfig();
      if (!this.repairIssue(change, config)) {
        this.jobs.create({ kind: 'repair', changeId: change.id, tabId, url: result.url, failure: result, connId: conn.id }, config);
      }
    }
    if (this.changeStatus(change) !== before) this.scheduleState();
  }

  /** Deleting, reverting or saving under a running job would race its commit: ask to cancel first. */
  refuseWhileRunning(changeId, what) {
    const job = changeId ? this.jobs.activeFor(changeId) : null;
    if (job && RUNNING.includes(job.status)) {
      throw new HttpError(`The agent is working on this change; cancel its job first, then ${what}`, 409);
    }
  }

  deleteChange(id) {
    this.refuseWhileRunning(id, 'delete');
    const job = this.jobs.activeFor(id); // a fix waiting for approval goes with the change
    if (job) this.jobs.cancel(job.id);
    store.deleteChange(id);
    this.results.delete(id);
    this.scheduleState();
  }

  // ---- used by the HTTP API ----

  /**
   * An RPC for the CLI/MCP. Inside a job it is pinned to the job's tab, URL and change: a caller cannot
   * point it at another tab (the extension also refuses if that tab has moved to another site).
   */
  async rpc(method, params, jobId) {
    const job = jobId ? this.jobs.get(jobId) : null;
    if (jobId && !job) throw new HttpError(`No job ${jobId}`, 404);
    if (!job) return this.hub.rpc(method, params);
    if (params.tabId != null && params.tabId !== job.tabId) throw new HttpError('A job can only use its own tab', 403);
    const full = { ...params, tabId: job.tabId, jobId: job.id, url: job.url, changeId: job.changeId };
    return this.jobs.rpc(job, method, full);
  }

  /** MCP save_change: validate, preview in a tab, commit only if the check passes. */
  async saveChange(body) {
    const current = body.id ? store.getChange(body.id) : null;
    if (body.id && !current) throw new HttpError(`No change ${body.id}`, 404);
    this.refuseWhileRunning(body.id, 'save');
    const base = current?.change || { name: body.name, matches: body.url ? [originPattern(body.url)] : undefined };
    const { meta, errors } = changeMeta(body, base);
    const syntax = scriptError(body.script);
    if (syntax) errors.push(`script: ${syntax}`);
    errors.push(...checkErrors(body.check));
    if (errors.length) throw new HttpError(errors.join('; '));
    const { image, ...result } = await this.hub.rpc('preview', {
      visual: true,
      tabId: body.tabId ?? null, url: body.url || null, changeId: current?.change.id || 'draft--mcp',
      script: body.script, check: body.check,
      matches: meta.matches, excludeMatches: meta.excludeMatches, runAt: meta.runAt, world: meta.world,
    });
    if (result?.status !== 'pass') return { ok: false, result };
    previewBytes(image);
    if (current) {
      this.refuseWhileRunning(body.id, 'save');
      const latest = store.getChange(body.id);
      if (latest?.change.version !== current.change.version || latest.change.createdAt !== current.change.createdAt) {
        throw new HttpError('The saved change changed during preview. Preview it again before saving.', 409);
      }
    }
    const change = current
      ? store.commitChange(current.change.id, { meta, script: body.script, check: body.check })
      : store.createChange({
        site: body.url ? siteFromUrl(body.url) : siteFromMatch(meta.matches[0]), meta, script: body.script, check: body.check,
        prompt: body.prompt || meta.name, source: 'agent', repair: loadConfig().defaultRepair,
      });
    this.results.set(change.id, { ...result, changeId: change.id, version: change.version });
    this.scheduleState();
    return { ok: true, changeId: change.id, version: change.version, result };
  }

  /** Stops agents (SIGTERM, SIGKILL after 2 s) before resolving, so none outlive the daemon. */
  async close() {
    clearTimeout(this.stateTimer);
    clearInterval(this.discoveryTimer);
    const stopped = this.recorder.close();
    this.hub.close();
    await Promise.all([stopped, this.jobs.shutdown()]);
  }
}

/** Start the daemon. Resolves with { engine, server, port, close() }. */
export async function startDaemon({ port = loadConfig().port } = {}) {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  fs.chmodSync(home(), 0o700); // token, jobs with page HTML, screenshots and prompts
  const token = ensureToken();
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  const engine = new Engine({ port: actualPort, token });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

  server.on('request', (req, res) => handleHttp(engine, req, res));
  server.on('upgrade', (req, socket, head) => {
    let pathname = null;
    try {
      ({ pathname } = new URL(req.url, 'http://x'));
    } catch {
      /* answered 404 below; a throw here would crash the daemon */
    }
    // The Origin check only turns web pages away early (a browser cannot fake it); any local process can,
    // so what really guards the socket is the handshake in ext.js.
    const fromExtension = req.headers.origin === EXTENSION_ORIGIN;
    if (pathname !== '/ext' || !fromExtension) {
      socket.end(`HTTP/1.1 ${pathname !== '/ext' ? '404 Not Found' : '403 Forbidden'}\r\nConnection: close\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => engine.hub.attach(ws));
  });

  return {
    engine,
    server,
    port: actualPort,
    close: async () => {
      const stopped = engine.close();
      wss.close();
      server.closeAllConnections();
      await Promise.all([stopped, new Promise((resolve) => server.close(() => resolve()))]);
    },
  };
}
