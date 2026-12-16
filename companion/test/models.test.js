import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome } from './helpers.js';
import { agyModels, discover } from '../src/models.js';
import { loadConfig, resolveModel } from '../src/config.js';
import { agentCommand } from '../src/agents.js';

test('local catalog filters sign-outs and hidden models, remembers offline results and validates options', async () => {
  const dir = tempHome({ agent: 'codex' });
  fs.writeFileSync(path.join(dir, 'config.toml'), 'model = "gpt-one"\nmodel_reasoning_effort = "high"');
  fs.writeFileSync(path.join(dir, 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'secret', visibility: 'hide' },
    { slug: 'gpt-one', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }], additional_speed_tiers: ['fast'] },
  ] }));
  const probe = (cmd, args) => ({ ok: true, text: cmd === 'codex' ? 'Logged in using ChatGPT'
    : cmd === 'agy' ? 'gemini-neon-high\tNeon (High)\ngemini-neon-low\tNeon (Low)'
    : args[0] === 'auth' ? '{"loggedIn": true}' : "--model <model> alias 'opus' or 'sonnet'\n  --effort <level> (low, high)" });
  process.env.MAFW_MODEL_MANIFEST = path.join(dir,'manifest.json');
  fs.writeFileSync(process.env.MAFW_MODEL_MANIFEST,JSON.stringify({manifest:{providers:{claudeAgent:{
    models:[{slug:'claude-new-7',aliases:['novel'],status:'current'}]
  }}}}));
  const { agents } = loadConfig();
  const models = await discover(agents, probe, dir);
  assert.deepEqual(models.map(m => m.id), ['claude:opus','claude:sonnet','claude:novel','codex:gpt-one','agy:gemini-neon']);
  assert.deepEqual(models.at(-1).efforts, ['low','high']);
  const config = loadConfig();
  const choice = resolveModel(config, config.model, { effort: 'unsupported', fast: true });
  assert.equal(choice.effort, 'high');
  const { args } = agentCommand(config, { choice, jobDir: dir });
  assert.ok(args.includes('service_tier="fast"'));
  assert.ok(args.includes('model_reasoning_effort="high"'));
  assert.deepEqual(await discover(agents, () => ({ ok: false, text: 'timeout' }), dir), JSON.parse(JSON.stringify(models)));
  assert.deepEqual(await discover(agents, () => ({ ok: false, text: 'Not logged in' }), dir), []);
});

test('legacy entries migrate additively, stay editable and keep other settings through refresh', async () => {
  const legacy = { id:'claude:private', agent:'claude', label:'Private', model:'private' };
  const dir = tempHome({ agent:'claude', models:[legacy], model:legacy.id, defaultRepair:'off' });
  process.env.MAFW_MODEL_MANIFEST = path.join(dir,'empty');
  const file = path.join(dir,'config.json');
  const { modelSettings, updateModels } = await import('../src/config.js');
  const config = loadConfig();
  const calls = [];
  const probe = (cmd, args) => {
    calls.push(cmd);
    if (cmd === 'codex') return { ok:false, text:'Not logged in' };
    if (cmd === 'opencode') return { ok:true, text:'0 credentials' };
    if (cmd === 'agy') return { ok:false, missing:true, text:'' };
    return { ok:true, text:args[0] === 'auth' ? '{"loggedIn":true}' : "--model <model> 'sonnet' or 'opus'" };
  };
  await discover(config.agents, probe, dir);
  assert.deepEqual(modelSettings().providers.map(p => p.status), ['Signed in','Signed out','Not found','Signed out']);
  assert.equal(modelSettings().providers[1].fix, 'codex login');
  assert.match(modelSettings().providers[2].fix, /install/);
  assert.equal(loadConfig().model, legacy.id);
  assert.equal(loadConfig().models.length, 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).models, { custom:[legacy], hidden:[] });
  updateModels({ action:'visibility', id:legacy.id, hidden:true });
  assert.equal(loadConfig().models.length, 2);
  assert.equal(loadConfig().model, 'claude:sonnet');
  updateModels({ action:'add', agent:'claude', model:'preview-2.5' });
  updateModels({ action:'default', id:'claude:preview-2.5' });
  calls.length = 0;
  await discover(config.agents, probe, dir, 'codex');
  assert.deepEqual(calls, ['codex']);
  assert.equal(loadConfig().model, 'claude:preview-2.5');
  assert.deepEqual(loadConfig().hidden, [legacy.id]);
  assert.equal(loadConfig().defaultRepair, 'off');
  assert.throws(() => updateModels({ action:'add', agent:'claude', model:'--flag' }), /model ID/);
  assert.throws(() => updateModels({ action:'add', agent:'claude', model:'opus' }), /Already/);
  updateModels({ action:'remove', id:'claude:preview-2.5' });
  updateModels({ action:'default', id:legacy.id });
  assert.equal(loadConfig().model, legacy.id);
  assert.deepEqual(loadConfig().hidden, []);
});

test('provider model families with distinct names are not collapsed into effort levels', () => {
  const models = agyModels('orchestrator-neon\tOrchestrator (Neon)\norchestrator\tOrchestrator (Carbon)\norchestrator-argon\tOrchestrator (Argon)');
  assert.deepEqual(models.map(m => m.model), ['orchestrator-neon', 'orchestrator', 'orchestrator-argon']);
  assert.ok(models.every(m => !m.efforts.length));
});
