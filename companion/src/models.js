// Probe CLIs outside the synchronous state/ledger path. Never expose credentials or raw CLI output.
import { resolveCommand } from './commands.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from './files.js';
import { home } from './paths.js';

const title = s => s.replace(/^gpt-/i, 'GPT ').replace(/-/g, ' ').replace(/\b[a-z]/g, c => c.toUpperCase());
const validEffort = value => /^[a-z][\w-]{0,30}$/i.test(value || '');
const levels = ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const cached = file => { try { return readJson(file, {}); } catch { return {}; } };

export function codexModels(dir) {
  let toml = '';
  try { toml = fs.readFileSync(path.join(dir, 'config.toml'), 'utf8').split(/^\s*\[/m)[0]; } catch {}
  const field = key => new RegExp('^' + key + '\\s*=\\s*["\\x27]([^"\\x27]+)', 'm').exec(toml)?.[1];
  const preferred = field('model');
  const models = cached(path.join(dir, 'models_cache.json')).models;
  const list = (Array.isArray(models) ? models : []).filter(m => m?.slug && m.visibility === 'list');
  if (!list.length) list.push({ slug: preferred || null });
  return list.map(m => {
    const efforts = (m.supported_reasoning_levels || []).map(e => e.effort).filter(validEffort);
    const fast = m.additional_speed_tiers?.includes('fast') || false;
    return { agent: 'codex', provider: 'Codex', id: m.slug ? 'codex:' + m.slug : 'codex',
      model: m.slug, label: m.slug ? title(m.slug) : 'Codex default', efforts,
      effort: efforts.includes(field('model_reasoning_effort')) ? field('model_reasoning_effort') : m.default_reasoning_level,
      fast, defaultFast: fast && field('service_tier') === 'fast', preferred: m.slug === preferred };
  });
}

// The manifest contains product metadata only. Never read T3's settings or provider credentials.
export function claudeModels(help, agent, manifest = cached(process.env.MAFW_MODEL_MANIFEST || path.join(os.homedir(), '.t3/userdata/model-manifest.json')).manifest?.providers?.claudeAgent) {
  const block = help.match(/--model <model>([\s\S]*?)(?=\n\s+-|$)/)?.[1] || '';
  const aliases = [...block.matchAll(/['"]([\w.-]+)['"]/g)].map(m => m[1]);
  const options = help.match(/--effort [^(]+\(([^)]+)\)/)?.[1]?.split(/,\s*/) || [];
  const current = (Array.isArray(manifest?.models) ? manifest.models : []).filter(m => m.status === 'current');
  for (const m of current) {
    if (!m.slug || aliases.some(a => m.aliases?.includes(a) || a === m.slug)) continue;
    aliases.push(m.aliases?.[0] || m.slug);
  }
  const ids = [...new Set([agent.model, ...aliases].filter(Boolean))];
  if (!ids.length) return [{agent:'claude', provider:'Claude Code', id:'claude', model:null, label:'Claude default', efforts:[]}];
  return ids.map(model => {
    const record = Array.isArray(manifest?.models) && manifest.models.find(m => m.slug === model || (m.status === 'current' && m.aliases?.includes(model)));
    const descriptors = manifest?.profiles?.[record?.profile]?.capabilities?.optionDescriptors || [];
    const effort = descriptors.find(d => d.id === 'effort');
    const efforts = record && !effort ? [] : options.filter(e => validEffort(e) && (!effort || effort.options?.some(o => o.id === e)));
    if (effort?.promptInjectedValues?.includes('ultrathink')) efforts.push('ultrathink');
    const fast = descriptors.some(d => d.id === 'fastMode') && help.includes('--settings');
    return { agent: 'claude', provider: 'Claude Code', id: 'claude:' + model, label: title(model), model, efforts, fast,
      fullId: record?.slug,
      effort: efforts.includes(agent.effort) ? agent.effort : efforts[0] };
  });
}

export function agyModels(stdout) {
  const result = new Map();
  for (const line of stdout.split('\n')) {
    const match = /^([\w./:@+-]+)\s*\t\s*(.+)$/.exec(line.trim());
    if (!match) continue;
    const [, id, name] = match;
    // Parenthesized names can identify distinct models, e.g. Orchestrator (Neon).
    const effort = levels.find(e => id.endsWith("-" + e));
    const model = effort ? id.slice(0, -effort.length - 1) : id;
    if (!result.has(model)) result.set(model, { agent: 'agy', provider: 'Antigravity', id: 'agy:' + model,
      label: effort ? name.replace(/ \(\w+\)$/, '') : name, model, efforts: [] });
    const row = result.get(model);
    if (effort && !row.efforts.includes(effort)) row.efforts.push(effort);
    row.efforts.sort((a, b) => levels.indexOf(a) - levels.indexOf(b));
    row.effort = row.efforts.includes('medium') ? 'medium' : row.efforts[0];
  }
  return [...result.values()];
}

// OpenCode prints a provider/model line followed by a multiline JSON document per model.
// Select individual public fields. The rest can include provider headers and options.
export function openCodeModels(stdout) {
  const rows = [];
  for (const [, id, json] of stdout.matchAll(/^([\w.-]+\/[\w.:/@+-]+)\r?\n(\{[\s\S]*?^\})/gm)) {
    let model;
    try { model = JSON.parse(json); } catch { continue; }
    if (model.status === 'deprecated' || model.capabilities?.input?.text === false) continue;
    const efforts = Object.keys(model.variants || {}).filter(e => /^[a-z][\w-]{0,20}$/i.test(e) && !model.variants[e]?.disabled);
    const label = String(model.name || model.id || id).slice(0,80);
    rows.push({agent:'opencode', provider:'OpenCode', id:'opencode:'+id, model:id, label, note:id.split('/')[0],
      vision:model.capabilities?.input?.image === true, efforts, effort:efforts.includes('medium') ? 'medium' : efforts[0]});
  }
  return rows;
}

// No project config, plugins, shell, local tool calls or permission prompts. Keep XDG_DATA_HOME
// for the CLI's own login. The daemon writes the validated response itself.
export function openCodeEnv(dir) {
  const config = {permission:{'*':'deny'}, share:'disabled', agent:{mafw:{
    mode:'primary', permission:{'*':'deny'}, tools:{'*':false}, steps:1,
  }}};
  return { XDG_CONFIG_HOME:path.join(dir,'.empty-config'), OPENCODE_CONFIG_CONTENT:JSON.stringify(config),
    OPENCODE_DISABLE_PROJECT_CONFIG:'1', OPENCODE_DISABLE_CLAUDE_CODE:'1', OPENCODE_DISABLE_AUTOUPDATE:'1',
    OPENCODE_DISABLE_EXTERNAL_SKILLS:'1', OPENCODE_CONFIG:undefined, OPENCODE_CONFIG_DIR:undefined,
    OPENCODE_PERMISSION:undefined, MAFW_TOKEN:undefined };
}

const run = (command, args, extra) => new Promise(resolve => {
  ({ command, args } = resolveCommand(command, args));
  execFile(command, args, { windowsHide: true, timeout: 12000, maxBuffer: 32*1024*1024, ...extra }, (error, stdout, stderr) =>
    resolve({ ok: !error, missing: error?.code === 'ENOENT', text: stdout + '\n' + stderr })).stdin?.end();
});

export const providers = [
  { agent: 'claude', name: 'Claude Code', source: 'claude --help and current models from T3 Code when available',
    install: 'npm install -g @anthropic-ai/claude-code', login: 'claude auth login' },
  { agent: 'codex', name: 'Codex', source: 'Codex model cache and config.toml',
    install: 'npm install -g @openai/codex', login: 'codex login' },
  { agent: 'agy', name: 'Antigravity', source: 'agy models',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', login: 'agy login' },
  { agent: 'opencode', name: 'OpenCode', source: 'opencode models --pure --verbose · model variants',
    install: 'npm install -g opencode-ai', login: 'opencode auth login' },
];

export const unsupportedAgents = () => [
  ['Gemini CLI', ['gemini'], 'Use Gemini through Antigravity. Standalone tool restrictions are unverified.'],
  ['Cursor / Grok Build', ['cursor-agent','agent','grok-build','grok'], 'The editor is separate. Headless tool permissions are unverified.'],
  ['Kiro', ['kiro-cli','kiro'], 'No verified unattended tool policy.'],
  ['Pi', ['pi'], 'Extension and tool isolation need verification.'],
  ['Muse Code', ['muse-code','musecode','muse'], 'No verified tool-free draft mode.'],
  ['fx', ['fx'], 'No verified headless draft mode.'],
  ['Qwen', ['qwen'], 'Shell and file restrictions need verification.'],
  ['Aider', ['aider'], 'Git and shell isolation need verification.'],
  ['Goose', ['goose'], 'Extension and tool isolation need verification.'],
  ['Amp', ['amp'], 'Unattended command permissions need verification.'],
  ['Cline', ['cline'], 'Unattended command permissions need verification.'],
  ['Copilot', ['copilot'], 'No verified project and tool isolation.'],
  ['Droid', ['droid'], 'No verified draft-only permission policy.'],
  ['Crush', ['crush'], 'No verified tool-free draft mode.'],
].map(([name, commands, reason]) => ({name, reason, cli:commands.map(executable).find(Boolean) || null}));

function executable(command) {
  if (process.platform === 'win32') {
    const resolved = resolveCommand(command, []);
    if (path.isAbsolute(resolved.command) && fs.existsSync(resolved.command)) return resolved.args[0] || resolved.command;
    return null;
  }
  const dirs = command.includes('/') ? [''] : (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const file = path.resolve(dir, command);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.realpathSync(file);
    } catch {}
  }
  return null;
}

let catalog = [];
let lastFile;
const statuses = new Map();
export const discovered = () => catalog;
export const discoveryStatus = agent => statuses.get(agent);
export const providerInfo = agents => providers.map(p => {
  const cli = executable(agents[p.agent].command);
  const status = statuses.get(p.agent) || (cli ? 'Installed' : 'Not found');
  const fix = status === 'Not found' ? p.install : status === 'Signed in' ? null : p.login;
  return { agent: p.agent, name: p.name, source: p.source, cli, status, fix };
});

export async function discover(agents, probe = run, dir = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), only) {
  const file = path.join(home(), 'model-catalog.json');
  const lists = cached(file);
  const flatten = () => providers.flatMap(({ agent }) => Array.isArray(lists[agent]) ? lists[agent] : []);
  if (lastFile !== file) {
    lastFile = file;
    statuses.clear();
    catalog = flatten();
  }
  await Promise.all(providers.filter(p => !only || p.agent === only).map(async ({ agent }) => {
    const command = agents[agent].command;
    const extra = agent === 'opencode' ? { cwd:home(), env:{...process.env,...openCodeEnv(home())} } : undefined;
    const args = { opencode:['auth','list','--pure'], claude: ['auth', 'status'], codex: ['login', 'status'], agy: ['models'] };
    const [auth, help] = await Promise.all([probe(command, args[agent], extra), agent === 'claude' && probe(command, ['--help'])]);
    const signedOut = (agent === 'opencode' && /\b0 credentials?\b/i.test(auth.text)) || /not logged in|loggedIn"\s*:\s*false|sign in|please log in|unauthenticated/i.test(auth.text);
    const signedIn = auth.ok && !signedOut && (agent === 'agy' || (agent === 'opencode' && /\b[1-9]\d* credentials?\b/i.test(auth.text)) || /"loggedIn"\s*:\s*true|logged in/i.test(auth.text));
    let rows = [];
    if (signedIn) {
      if (agent === 'claude' && help.ok) rows = claudeModels(help.text, agents.claude);
      if (agent === 'codex') rows = codexModels(dir);
      if (agent === 'opencode') {
        const models = await probe(command, ['models','--pure','--verbose'], extra);
        if (models.ok) rows = openCodeModels(models.text);
      }
      if (agent === 'agy') rows = agyModels(auth.text);
    }
    const offline = !auth.missing && !signedOut && !rows.length;
    statuses.set(agent, auth.missing ? 'Not found' : signedOut ? 'Signed out' : offline ? 'Offline' : 'Signed in');
    if (!offline) lists[agent] = rows;
  }));
  catalog = flatten();
  writeJson(file, lists);
  return catalog;
}
