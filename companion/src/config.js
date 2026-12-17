import fs from 'node:fs';
import crypto from 'node:crypto';
import { discovered, discoveryStatus, providerInfo, providers, unsupportedAgents } from './models.js';
import { configFile, tokenFile } from './paths.js';
import { readJson, writeJson, writeAtomic } from './files.js';

export const DEFAULT_PORT = 47771;

const DEFAULTS = {
  port: DEFAULT_PORT,
  agent: 'claude',
  agents: {
    claude: { command: 'claude', model: null, effort: 'low' },
    agy: { command: 'agy' },
    opencode: { command: 'opencode' },
    codex: { command: 'codex', model: null },
  },
  defaultRepair: 'ask',
  maxConcurrentJobs: 3,
  jobIdleTimeoutMs: 4 * 60 * 1000,
  jobTimeoutMs: 60 * 60 * 1000, // absolute ceiling, including retries and visual review
};

/** The agent settings a job runs with: its chosen model, else config.model, else config.agent's own. */
export function resolveModel(config, id, options = {}) {
  if (config.agent === 'fake') return { agent: 'fake', model: null, id: 'fake', label: 'Fake' };
  const model = config.models.find(m => m.id === (id || config.model));
  // A stale picker must never route the page contents to a different provider silently.
  if (!model && id) throw new Error('Model unavailable. Choose a connected model and try again.');
  if (!model) throw new Error('Sign in to a local provider in Manage models first');
  return { ...model, effort: model.efforts?.includes(options.effort) ? options.effort : model.effort,
    fast: !!model.fast && (options.fast ?? model.defaultFast) === true };
}

/** Keep the actual provider and model with the ID, in case a custom entry is replaced. */
export function pinRepairModel(config, choice) {
  return {
    id: choice.id, agent: choice.agent, model: choice.model || config.agents[choice.agent]?.model || null,
    label: choice.label, provider: choice.provider ?? null, effort: choice.effort ?? null, fast: !!choice.fast,
  };
}

export function resolveRepairModel(config, saved) {
  if (!saved?.id) throw new Error('Repairs are paused. Choose a repair model in History.');
  const unavailable = () => new Error(`${saved.label || saved.id} is unavailable. Reconnect it or choose another repair model in History.`);
  let choice;
  try { choice = resolveModel(config, saved.id, saved); }
  catch { throw unavailable(); }
  const pinned = pinRepairModel(config, choice);
  const status = discoveryStatus(choice.agent);
  if (pinned.id !== saved.id || pinned.agent !== saved.agent || pinned.model !== saved.model ||
      (status && status !== 'Signed in')) throw unavailable();
  return choice;
}

/** config.model when set; else the listed model matching config.agent's own settings; else config.agent itself. */
function withDefaultModel(config) {
  const own = config.agents[config.agent] || {};
  const candidates = config.models.filter(m => m.agent === config.agent);
  const match = candidates.find(m => m.model === own.model) || candidates.find(m => m.preferred) || candidates[0];
  if (!config.model || !config.models.some((m) => m.id === config.model)) {
    if (match) config.model = match.id;
    else if (own.command && !providers.some(p => p.agent === config.agent)) {
      config.models = [{ id: config.agent, label: config.agent, agent: config.agent, model: own.model ?? null }, ...config.models];
      config.model = config.agent;
    } else config.model = config.models[0]?.id;
  }
  return config;
}

/** Config is re-read when needed so edits to config.json apply without a restart (except port). */
export function loadConfig() {
  const raw = readJson(configFile(), {});
  if (Array.isArray(raw.models)) {
    raw.models = { hidden: [], custom: raw.models };
    writeJson(configFile(), raw);
  }
  const agents = { ...DEFAULTS.agents };
  for (const [name, a] of Object.entries(raw.agents || {})) agents[name] = { ...(agents[name] || {}), ...a };
  const { hidden = [], custom = [] } = raw.models || {};
  const all = new Map(discovered().map(m => [m.id, m]));
  for (const m of custom) {
    if (!m?.agent || !m.id || !agents[m.agent]) continue;
    const provider = providers.find(p => p.agent === m.agent)?.name || m.agent;
    all.set(m.id, { provider, label: m.model || m.id, ...all.get(m.id), ...m, custom: true });
  }
  const catalog = [...all.values()].sort((a, b) => providers.findIndex(p => p.agent === a.agent) - providers.findIndex(p => p.agent === b.agent));
  const models = catalog.filter(m => !hidden.includes(m.id));
  const config = { ...DEFAULTS, ...raw, agents, models, catalog, hidden };
  if (process.env.MAFW_AGENT) config.agent = process.env.MAFW_AGENT;
  return config.agent === 'fake' ? config : withDefaultModel(config);
}


export function modelSettings() {
  const config = loadConfig();
  const models = config.catalog.map(({ id, model, label, agent, efforts, fast, custom, fullId, vision }) => ({
    id, model, label, agent, efforts, fast, custom, fullId, vision, hidden: config.hidden.includes(id),
  }));
  return { providers: providerInfo(config.agents), unsupported:unsupportedAgents(), models, defaultId: config.model };
}

// Only data crosses the settings API. Commands, arguments and credentials stay local.
export function updateModels({ action, id, agent, model, hidden }) {
  const config = loadConfig();
  const raw = fs.existsSync(configFile()) ? readJson(configFile()) : {};
  const prefs = raw.models ||= {};
  prefs.custom ||= [];
  const exclude = new Set(prefs.hidden || []);
  if (action === 'add') {
    if (!providers.some(p => p.agent === agent)) throw new Error('Choose a provider.');
    if (typeof model !== 'string' || !/^[\w][\w.:/+@-]{0,127}$/.test(model)) throw new Error('Enter a model ID without spaces.');
    if (agent === 'opencode' && !model.includes('/')) throw new Error('Use provider/model for OpenCode.');
    id = agent + ':' + model;
    if (config.catalog.some(m => m.id === id || (m.agent === agent && m.model === model))) throw new Error('Already listed. Turn on its switch to show it.');
    prefs.custom.push({ agent, model, id, label: model });
    exclude.delete(id);
  } else {
    const entry = config.catalog.find(m => m.id === id);
    if (!entry) throw new Error('Refresh the model list and try again.');
    if (action === 'default') {
      raw.model = id;
      exclude.delete(id);
    } else if (action === 'visibility' && typeof hidden === 'boolean') {
      if (hidden) exclude.add(id);
      else exclude.delete(id);
    } else if (action === 'remove' && entry.custom) {
      prefs.custom = prefs.custom.filter(m => m.id !== id);
      exclude.delete(id);
    } else throw new Error('Unknown model action.');
    if ((exclude.has(id) || action === 'remove') && raw.model === id) delete raw.model;
  }
  prefs.hidden = [...exclude];
  writeJson(configFile(), raw);
}

export function ensureToken() {
  try {
    const token = fs.readFileSync(tokenFile(), 'utf8').trim();
    if (token) return token;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const token = crypto.randomBytes(32).toString('hex');
  writeAtomic(tokenFile(), token + '\n', 0o600);
  return token;
}

export function readToken() {
  if (process.env.MAFW_TOKEN) return process.env.MAFW_TOKEN;
  try {
    return fs.readFileSync(tokenFile(), 'utf8').trim();
  } catch {
    return null;
  }
}
