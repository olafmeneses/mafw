import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import readline from 'node:readline';
import { tempHome, startTestDaemon, connectExt, passResult } from './helpers.js';
import { CLI_PATH } from '../src/paths.js';

const run = promisify(execFile);
tempHome();
let daemon;
let ext;
let env;

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const matches = [
  { selector: 'div.ad', tag: 'div', text: 'Buy   now', visible: true, rect: { x: 0, y: 10, width: 300, height: 100 }, html: '<div class="ad">Buy now</div>' },
  { selector: 'aside > div.ad', tag: 'div', text: '', visible: false, rect: { x: 0, y: 0, width: 0, height: 0 }, html: '<div class="ad"></div>' },
];

before(async () => {
  daemon = await startTestDaemon();
  env = { ...process.env, MAFW_URL: `http://127.0.0.1:${daemon.port}` };
  delete env.MAFW_JOB;
  ext = await connectExt(daemon.port, {
    onRpc(method, params) {
      if (method === 'query') return { count: 5, items: matches };
      if (method === 'html') return `<main>${params.selector}</main>`;
      if (method === 'eval') return { n: 1, tabId: params.tabId };
      if (method === 'screenshot') return { dataUrl: PNG };
      if (method === 'tabs') return [{ tabId: 4, url: 'https://news.example/', title: 'News', active: true }];
      if (method === 'preview') return passResult(params);
      throw new Error(`unexpected ${method}`);
    },
  });
  await ext.next('state');
});
after(async () => {
  ext.close();
  await daemon.close();
});

const mafw = (...args) => run(process.execPath, [CLI_PATH, ...args], { env }).then((r) => r.stdout.trimEnd());

test('page commands print compact blocks, not JSON dumps', async () => {
  assert.equal(await mafw('page', 'query', 'div.ad', '--tab', '4'), [
    '5 matches for div.ad (showing 2)',
    '[1] <div> visible 300×100 at 0,10',
    '    selector: div.ad',
    '    text: Buy now',
    '    html: <div class="ad">Buy now</div>',
    '[2] <div> hidden 0×0 at 0,0',
    '    selector: aside > div.ad',
    '    html: <div class="ad"></div>',
  ].join('\n'));
  const q = ext.rpcs.find((r) => r.method === 'query');
  assert.deepEqual(q.params, { selector: 'div.ad', limit: 20, html: true, tabId: 4 });
  assert.equal(await mafw('page', 'html', '#main', '--tab', '4'), '<main>#main</main>');
  assert.equal(await mafw('page', 'eval', 'return 1', '--tab', '4'), '{\n  "n": 1,\n  "tabId": 4\n}');
  assert.match(await mafw('page', 'screenshot', '--tab', '4'), /shot-\d+\.png$/);
});

test('status, ls, unknown command; inside a job only page/preview/done', async () => {
  assert.match(await mafw('status'), /Running on .*\nBrowser extension connected\n0 changes; 0 jobs active/);
  assert.equal(await mafw('ls'), 'No changes yet.');
  await assert.rejects(mafw('pair'), (err) => err.code === 2);
  const inJob = await run(process.execPath, [CLI_PATH, 'ls'], { env: { ...env, MAFW_JOB: 'x' } }).catch((e) => e);
  assert.equal(inJob.code, 2);
  assert.match(inJob.stdout, /not available inside a job/);
  await assert.rejects(mafw('preview'), /Not inside a MAFW job/);
  await assert.rejects(mafw('bogus'), (err) => err.code === 2);
  const down = await run(process.execPath, [CLI_PATH, 'status'], { env: { ...env, MAFW_URL: 'http://127.0.0.1:9' } }).catch((e) => e);
  assert.equal(down.code, 1);
  assert.match(down.stdout, /Not running/);
});

test('mcp: initialize, list tools, call them', async () => {
  const child = spawn(process.execPath, [CLI_PATH, 'mcp'], { env });
  const lines = readline.createInterface({ input: child.stdout });
  const replies = new Map();
  lines.on('line', (l) => {
    const m = JSON.parse(l);
    replies.get(m.id)?.(m);
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve) => {
    replies.set(++id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'mafw');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const tools = (await call('tools/list', {})).result.tools.map((t) => t.name).sort();
    assert.deepEqual(tools, ['get_change', 'list_changes', 'list_tabs', 'page_eval', 'page_html', 'page_query', 'page_screenshot', 'preview_change', 'save_change']);
    const q = await call('tools/call', { name: 'page_query', arguments: { selector: 'div.ad' } });
    assert.match(q.result.content[0].text, /^5 matches for div\.ad/);
    assert.equal(ext.rpcs.at(-1).params.tabId, 4, 'defaults to the active tab');
    const shot = await call('tools/call', { name: 'page_screenshot', arguments: {} });
    assert.deepEqual(shot.result.content[0], { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
    const saved = await call('tools/call', {
      name: 'save_change',
      arguments: { name: 'Hide ads', script: "mafw.css('.ad{display:none!important}')", check: { assert: [{ hidden: '.ad' }] } },
    });
    assert.match(saved.result.content[0].text, /^Saved news\.example--hide-ads v1\. PASS/);
    const bad = await call('tools/call', { name: 'save_change', arguments: { name: 'X', script: 'x(', check: { assert: [{ hidden: '.ad' }] } } });
    assert.equal(bad.result.isError, true);
    assert.match(bad.result.content[0].text, /SyntaxError/);
    assert.match((await call('tools/call', { name: 'list_changes', arguments: {} })).result.content[0].text, /news\.example--hide-ads/);
    assert.equal((await call('nope', {})).error.code, -32601);
  } finally {
    child.kill();
  }
});

test('systemd unit runs `mafw start` with a PATH that outlives this shell', async () => {
  const { unitText } = await import('../src/systemd.js');
  const unit = unitText();
  assert.match(unit, new RegExp(`ExecStart=".+node" "${CLI_PATH}" start`));
  assert.match(unit, /Environment="MAFW_HOME=.+"/);
  assert.doesNotMatch(unit, /fnm_multishells/);
});
