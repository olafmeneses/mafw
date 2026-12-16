// `mafw mcp`: a small stdio MCP server (newline-delimited JSON-RPC) over the companion HTTP API.
import readline from 'node:readline';
import { api } from './client.js';
import { VERSION } from './paths.js';
import { formatChanges, formatQuery, formatResult, formatValue } from './format.js';

const tab = { tabId: { type: 'number', description: 'Browser tab id (list_tabs). Default: the active tab.' } };
const changeFields = {
  name: { type: 'string', description: 'Short label, 2-4 words' },
  matches: { type: 'array', items: { type: 'string' }, description: 'Chrome match patterns; default: the url origin' },
  world: { type: 'string', enum: ['USER_SCRIPT', 'MAIN'] },
  runAt: { type: 'string', enum: ['document_start', 'document_end', 'document_idle'] },
  script: { type: 'string', description: 'script.js: plain JS using the mafw helpers (css, each, ready, onUrl, el, mark)' },
  check: { type: 'object', description: 'check.json: { timeoutMs?, when?, assert: [ {hidden|visible|exists|absent|text|style|js: …} ] }' },
};

const TOOLS = [
  { name: 'list_changes', description: 'List MAFW changes with their status.', inputSchema: { type: 'object', properties: { site: { type: 'string' } } } },
  { name: 'get_change', description: 'One change: settings, script and check.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'list_tabs', description: 'Open browser tabs.', inputSchema: { type: 'object', properties: { site: { type: 'string' } } } },
  {
    name: 'page_query', description: 'Elements matching a CSS selector in a tab: text, visibility, box, html.',
    inputSchema: { type: 'object', properties: { selector: { type: 'string' }, limit: { type: 'number' }, html: { type: 'boolean' }, ...tab }, required: ['selector'] },
  },
  { name: 'page_html', description: 'Cleaned HTML of a tab or one element.', inputSchema: { type: 'object', properties: { selector: { type: 'string' }, max: { type: 'number' }, ...tab } } },
  { name: 'page_eval', description: 'Run a function body in the page, return its JSON value.', inputSchema: { type: 'object', properties: { code: { type: 'string' }, ...tab }, required: ['code'] } },
  { name: 'page_screenshot', description: 'Screenshot of the visible part of a tab.', inputSchema: { type: 'object', properties: { ...tab } } },
  {
    name: 'preview_change', description: 'Inject a script into a tab and run its check, without saving.',
    inputSchema: { type: 'object', properties: { script: changeFields.script, check: changeFields.check, world: changeFields.world, ...tab }, required: ['script', 'check'] },
  },
  {
    name: 'save_change', description: 'Create (no id) or update (id) a change. Previews it first and saves only if the check passes.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, url: { type: 'string', description: 'Page URL (needed for a new change)' }, prompt: { type: 'string' }, ...changeFields, ...tab },
      required: ['script', 'check'],
    },
  },
];

async function findTab(args) {
  const tabs = await api('POST', '/rpc', { method: 'tabs', params: {} });
  const found = args.tabId !== undefined ? tabs.find((t) => t.tabId === args.tabId) : tabs.find((t) => t.active) || tabs[0];
  if (!found) throw new Error(args.tabId !== undefined ? `No tab ${args.tabId}` : 'No open tab');
  return found;
}

async function activeTab(args) {
  return args.tabId !== undefined ? args.tabId : (await findTab(args)).tabId;
}

const rpc = (method, params) => api('POST', '/rpc', { method, params });
const text = (t) => ({ content: [{ type: 'text', text: t }] });

const HANDLERS = {
  async list_changes({ site }) {
    const changes = await api('GET', '/changes');
    return text(formatChanges(site ? changes.filter((c) => c.site === site) : changes));
  },
  async get_change({ id }) {
    const c = await api('GET', `/changes/${encodeURIComponent(id)}`);
    return text([
      `${c.name} (${c.id}) v${c.version}, ${c.status}, repair ${c.repair}${c.enabled ? '' : ', disabled'}`,
      `matches: ${c.matches.join(' ')}; world ${c.world}; runAt ${c.runAt}`,
      `asked: ${c.prompt}`,
      `script.js:\n${c.script}`,
      `check.json:\n${JSON.stringify(c.check, null, 2)}`,
      c.lastResult ? `last check: ${formatResult(c.lastResult)}` : 'last check: none',
    ].join('\n'));
  },
  async list_tabs({ site }) {
    const tabs = await rpc('tabs', site ? { site } : {});
    return text(tabs.map((t) => `${t.tabId}${t.active ? ' (active)' : ''}  ${t.title}  ${t.url}`).join('\n') || 'No tabs');
  },
  async page_query(args) {
    const r = await rpc('query', { tabId: await activeTab(args), selector: args.selector, limit: args.limit ?? 20, html: args.html ?? true });
    return text(formatQuery(args.selector, r));
  },
  async page_html(args) {
    return text(formatValue(await rpc('html', { tabId: await activeTab(args), selector: args.selector || 'body', max: args.max ?? 30000 }), Infinity));
  },
  async page_eval(args) {
    return text(formatValue(await rpc('eval', { tabId: await activeTab(args), code: args.code })));
  },
  async page_screenshot(args) {
    const { dataUrl } = await rpc('screenshot', { tabId: await activeTab(args) });
    const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
    return { content: [{ type: 'image', data, mimeType }] };
  },
  async preview_change(args) {
    const r = await rpc('preview', {
      tabId: await activeTab(args), script: args.script, check: args.check, world: args.world || 'USER_SCRIPT', changeId: 'draft--mcp',
    });
    return text(formatResult(r));
  },
  async save_change(args) {
    const tab = await findTab(args);
    const r = await api('POST', '/changes', { ...args, tabId: tab.tabId, url: args.url || tab.url });
    return r.ok ? text(`Saved ${r.changeId} v${r.version}. ${formatResult(r.result)}`) : { ...text(`Not saved, the check does not pass:\n${formatResult(r.result)}`), isError: true };
  },
};

async function handle(msg) {
  switch (msg.method) {
    case 'initialize':
      return { protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mafw', version: VERSION } };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: TOOLS };
    case 'tools/call': {
      const fn = HANDLERS[msg.params?.name];
      if (!fn) throw Object.assign(new Error(`Unknown tool ${msg.params?.name}`), { code: -32602 });
      try {
        return await fn(msg.params.arguments || {});
      } catch (err) {
        return { ...text(err.message), isError: true };
      }
    }
    default:
      throw Object.assign(new Error(`Method not found: ${msg.method}`), { code: -32601 });
  }
}

export function serveMcp(input = process.stdin, output = process.stdout) {
  const write = (obj) => output.write(JSON.stringify(obj) + '\n');
  const rl = readline.createInterface({ input });
  rl.on('line', async (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    if (msg.id === undefined || msg.id === null) return; // notification
    try {
      write({ jsonrpc: '2.0', id: msg.id, result: await handle(msg) });
    } catch (err) {
      write({ jsonrpc: '2.0', id: msg.id, error: { code: err.code || -32603, message: err.message } });
    }
  });
  return new Promise((resolve) => rl.on('close', () => resolve(0)));
}
