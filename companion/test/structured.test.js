import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, startTestDaemon, connectExt, passResult } from './helpers.js';

test('Antigravity returns a structured draft with usage, the companion previews and commits it', async () => {
  process.env.MAFW_TEST_NO_PROBES = '1';
  const dir = tempHome();
  const command = path.join(dir, 'agy');
  const model = { agent:'agy', id:'agy:gemini-4-neon', label:'Neon', model:'gemini-4-neon', efforts:['high'] };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ agent:'agy', models:{custom:[model]}, agents:{ agy:{command} } }));
  const draft = { script:'mafw.css("body{color:red}");', checkJson:JSON.stringify({assert:[{style:'body',prop:'color',equals:'rgb(255, 0, 0)'}]}),
    changeJson:JSON.stringify({name:'Red text'}), summary:'Made the text red' };
  const event = { event:'result', result:{ status:'SUCCESS', usage:{ input_tokens:40, output_tokens:10 }, structured_output:draft } };
  fs.writeFileSync(command, `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (process.env.MAFW_TOKEN || !argv.includes('--sandbox') || !argv.includes('plan') || !argv.includes('high')) process.exit(1);
const event = ${JSON.stringify(event)};
if (argv.includes('--json-schema') && argv[argv.indexOf('--json-schema')+1].includes('verdict')) {
  if (!require('node:fs').existsSync('preview.png')) process.exit(2);
  event.result.structured_output = {verdict:'pass',reason:'Good contrast and spacing'};
}
console.log(JSON.stringify(event));
`, {mode:0o700});
  const daemon = await startTestDaemon();
  const ext = await connectExt(daemon.port, { onRpc: (method, params) => passResult(params) });
  try {
    await ext.next('state');
    const ack = await ext.request({type:'pick', tabId:9, url:'https://demo.example/', prompt:'Make the text red', elements:[], model:model.id, effort:'high'});
    const { job } = await ext.next('job', m => m.job.id === ack.jobId && ['done','failed'].includes(m.job.status));
    assert.equal(job.status, 'done', job.error);
    assert.deepEqual(ext.rpcs.map(r => r.method), ['preview']);
    assert.equal(ext.rpcs[0].params.script, draft.script);
    assert.equal(job.costUsd, null);
    assert.deepEqual(job.tokens, {input:80, output:20});
    assert.equal(job.summary, draft.summary);
    const state = await ext.next('state', s => s.costs.runs === 1);
    assert.equal(state.costs.unpricedToday, 1);
    assert.equal(state.costs.unpricedWeek, 1);
  } finally { ext.close(); await daemon.close(); }
});
