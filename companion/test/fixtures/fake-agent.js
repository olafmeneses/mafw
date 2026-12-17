// Test agent: behaves like a tiny Claude Code run. FAKE_MODE picks the behaviour.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const mode = process.env.FAKE_MODE || 'done';
const say = (ev) => console.log(JSON.stringify(ev));
const tool = (name, input) => say({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
fs.writeFileSync('received-prompt.md', prompt);
if (process.argv[2]) fs.writeFileSync('called-provider.txt', process.argv[2]);
say({ type: 'system', subtype: 'init' });

if (mode === 'queries') {
  // No stream output while the CLI inspects the page.
  for (let i = 0; i < 4; i++) {
    await new Promise(resolve => setTimeout(resolve, 220));
    execFileSync('mafw', ['page', 'query', 'body'], { stdio: 'pipe' });
  }
}
if (mode === 'thinking') {
  for (let i = 0; i < 12; i++) {
    say({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50 * (i + 1) });
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
if (mode === 'sleep') await new Promise(() => setInterval(() => {}, 1000));
if (mode === 'probe') {
  // What can a hijacked agent do with its token? Record every answer for the test to check.
  const call = async (method, p, body) => {
    const res = await fetch(process.env.MAFW_URL + p, {
      method, headers: { authorization: `Bearer ${process.env.MAFW_TOKEN}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return res.status;
  };
  let cli;
  try {
    execFileSync('mafw', ['ls'], { encoding: 'utf8', stdio: 'pipe' });
    cli = 0;
  } catch (err) {
    cli = err.status;
  }
  fs.writeFileSync('probe.json', JSON.stringify({
    token: process.env.MAFW_TOKEN,
    changes: await call('GET', '/changes'),
    jobs: await call('GET', '/jobs'),
    tabs: await call('POST', '/rpc', { method: 'tabs', params: {} }),
    preview: await call('POST', '/rpc', { method: 'preview', params: { script: '', check: {} } }),
    otherTab: await call('POST', '/rpc', { method: 'query', params: { tabId: 999, selector: 'a' } }),
    ownTab: await call('POST', '/rpc', { method: 'query', params: { selector: 'a', url: 'https://bank.example/', changeId: 'x' } }),
    otherJob: await call('POST', '/jobs/20200101-000000-abcd/done', {}),
    cliLs: cli,
  }));
}
if (mode === 'nothing') process.exit(3);
if ((mode === 'denied' && !prompt.startsWith('A previous attempt')) || mode === 'denied-always') {
  // Like Claude after the shell rejected a heredoc: no draft, a denial in the result, clean exit.
  say({ type: 'result', subtype: 'success', is_error: false, result: 'The shell was denied.', permission_denials: [{ tool_name: 'Bash', tool_input: { command: "cat > draft/script.js <<'E'" } }] });
  process.exit(0);
}
if (mode === 'noop') process.exit(0);

tool('Write', { file_path: 'draft/script.js' });
const script = mode === 'repair' ? "mafw.css('.ad-new{display:none!important}');\n" : "mafw.css('.ad{display:none!important}');\n";
fs.writeFileSync('draft/script.js', mode === 'syntax' ? 'mafw.css(' : script);
fs.writeFileSync('draft/check.json', JSON.stringify({ assert: [{ hidden: mode === 'repair' ? '.ad-new' : '.ad' }] }));
if (mode !== 'repair') fs.writeFileSync('draft/change.json', JSON.stringify({ name: 'Hide ads' }));

if (mode === 'nodone') {
  try { execFileSync('mafw', ['preview','--visual']); } catch {}
}
if (mode === 'nodone' || mode === 'syntax') {
  say({ type: 'result', subtype: 'success', result: 'Hid the ad box.', total_cost_usd: 0.0123, usage: { input_tokens: 10, cache_read_input_tokens: 990, output_tokens: 50 } });
  process.exit(0);
}
tool('Bash', { command: 'mafw preview' });
try {
  console.error(execFileSync('mafw', ['preview', '--visual'], { encoding: 'utf8' }));
} catch (err) {
  console.error(err.stdout);
}
tool('Bash', { command: 'mafw done "Hid the ads"' });
execFileSync('mafw', ['done', 'Hid the ads'], { encoding: 'utf8' });
// `linger`: an agent that never exits after `done` (the companion kills it after doneGraceMs).
if (mode === 'linger') await new Promise(() => setInterval(() => {}, 1000));
// Like Claude: the final `result` event, the one with the cost, comes after `mafw done` has returned.
await new Promise((r) => setTimeout(r, 200));
say({ type: 'result', subtype: 'success', result: 'Hid the ads', total_cost_usd: 0.0456, usage: { input_tokens: 20, output_tokens: 30 } });
