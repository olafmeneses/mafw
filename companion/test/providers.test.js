import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome, startTestDaemon, connectExt, passResult } from './helpers.js';
import { agentCommand } from '../src/agents.js';
import { loadConfig, modelSettings } from '../src/config.js';
import { discover, claudeModels, agyModels, openCodeModels } from '../src/models.js';

const dir = tempHome({agent:'opencode'});
process.env.MAFW_MODEL_MANIFEST = path.join(dir,'manifest.json');
fs.writeFileSync(process.env.MAFW_MODEL_MANIFEST,JSON.stringify({manifest:{providers:{claudeAgent:{
  models:['haiku','fable'].map(name=>({slug:'claude-'+name,aliases:[name],status:'current'}))
}}}}));
const binary = (name, body) => {
  const command = path.join(dir,name);
  fs.writeFileSync(command, '#!/usr/bin/env node\nconst args = process.argv.slice(2);\n'+body, {mode:0o700});
  return {command};
};
const agents = {
  claude:binary('claude', `console.log(args.includes('--help') ? "--model <model> 'opus' or 'sonnet'\\n  --effort <level> (low, high)" : '{"loggedIn":true}')`),
  codex:binary('codex', "console.log('Logged in using ChatGPT')"),
  agy:binary('agy', "console.log('gemini-test-high\\tTest (High)')"),
  opencode:binary('opencode', `
    const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
    if (!args.includes('--pure') || process.env.MAFW_TOKEN || config.permission['*'] !== 'deny' ||
        config.agent.mafw.tools['*'] !== false || process.env.OPENCODE_DISABLE_PROJECT_CONFIG !== '1') process.exit(1);
    if (args[0]==='auth') console.log('1 credential');
    if (args[0]==='models') {
      console.log('demo/vision');
      console.log(JSON.stringify({name:'Vision', variants:{low:{},high:{}}, headers:{key:'omit-me'}, capabilities:{input:{text:true,image:true}}},null,2));
    }
    if (args[0]==='run') {
      if (args.includes('--auto') || !args.includes('mafw') || !args.includes('high') || !args.includes('demo/vision')) process.exit(2);
      let prompt = '';
      process.stdin.on('data', chunk=>prompt+=chunk);
      process.stdin.on('end',()=>{
        if (!prompt.includes('Change the heading')) process.exit(3);
        const review = args.includes('--file');
        if (review && !require('node:fs').existsSync(args.at(-1))) process.exit(4);
        const response = review ? {verdict:'pass',reason:'Good spacing'} :
          {script:'mafw.css("h1{padding:10px}");',checkJson:'{"assert":[{"exists":"h1"}]}',changeJson:'{"name":"Heading space"}',summary:'More room'};
        console.log(JSON.stringify({type:'text',part:{text:JSON.stringify(response)}}));
        console.log(JSON.stringify({type:'step_finish',part:{tokens:{input:7,output:4},cost:.02}}));
      });
    }
  `),
};
fs.writeFileSync(path.join(dir,'config.json'), JSON.stringify({agent:'opencode',agents}));
process.env.MAFW_TEST_NO_PROBES = '1';

test('binary probes return connected models and redact provider metadata', async () => {
  const models = await discover(loadConfig().agents, undefined, dir);
  assert.deepEqual(new Set(models.map(m=>m.agent)), new Set(['claude','codex','agy','opencode']));
  assert.ok(models.some(m=>m.id === 'claude:haiku'));
  assert.ok(models.some(m=>m.id === 'claude:fable'));
  assert.deepEqual(models.find(m=>m.agent==='opencode').efforts,['low','high']);
  assert.ok(!fs.readFileSync(path.join(dir,'model-catalog.json'),'utf8').includes('omit-me'));
  assert.ok(modelSettings().unsupported.some(p=>p.name==='Kiro' && p.reason));
});

test('Claude capabilities come from supported flags and local profiles', () => {
  const manifest = {models:[{slug:'claude-opus-5',status:'current',aliases:['opus'],profile:'opus'}],
    profiles:{opus:{capabilities:{optionDescriptors:[{id:'fastMode'},{id:'effort',options:[{id:'high'}],promptInjectedValues:['ultrathink']}]}}}};
  const choice = claudeModels('--effort <level> (low, high)\n  --settings <json>',{},manifest).find(m=>m.model==='opus');
  assert.deepEqual(choice.efforts,['high','ultrathink']);
  const {args} = agentCommand(loadConfig(),{jobDir:dir,choice:{...choice,effort:'ultrathink'}});
  assert.equal(args.includes('--effort'),false);
  assert.ok(args.includes('{"fastMode":true}'));
});

test('OpenCode receives no tools or token, returns a draft and reviews the checked PNG', async () => {
  await discover(loadConfig().agents, undefined, dir);
  const daemon = await startTestDaemon();
  const ext = await connectExt(daemon.port, {onRpc:(_, params)=>passResult(params)});
  try {
    await ext.next('state');
    const ack = await ext.request({type:'pick',tabId:12,url:'https://demo.example/',prompt:'Change the heading',model:'opencode:demo/vision',effort:'high'});
    const {job} = await ext.next('job',m=>m.job.id===ack.jobId && ['done','failed'].includes(m.job.status));
    assert.equal(job.status,'done',job.error);
    assert.equal(job.visualChecked,true);
    assert.equal(job.summary,'More room');
    assert.deepEqual(job.tokens,{input:14,output:8});
    assert.equal(job.costUsd,.04);
  } finally { ext.close(); await daemon.close(); }
});


test('new provider ids appear without updating application code', () => {
  const agy = agyModels('vendor/next-high\tNext (High)\nvendor/next-low\tNext (Low)\norchestrator\tOrchestrator (Auto)\nmodel-x\tModel X');
  assert.deepEqual(agy.map(m=>m.model), ['vendor/next','orchestrator','model-x']);
  assert.deepEqual(agy[0].efforts, ['low','high']);
  const oc = openCodeModels('example/next-free\n{\n  "name":"New", "variants":{"deep":{}}\n}\n');
  assert.equal(oc[0].model,'example/next-free');
  assert.deepEqual(oc[0].efforts,['deep']);
  assert.deepEqual(claudeModels("--model <model> 'novel'",{},{}).map(m=>m.model),['novel']);
});
