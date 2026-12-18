import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFiles } from '../src/attachments.js';

const file = {name:'../../draft/script.js',type:'text/javascript',data:'AAE='};
test('attachment names never control directories or overwrite other files', () => {
  const decoded = decodeFiles([file, file, {...file, name:'a.???'}]);
  assert.deepEqual(decoded.map(f => f.info.path), ['attachments/1.js','attachments/2.js','attachments/3.bin']);
  assert.deepEqual(decoded[0].bytes, Buffer.from([0,1]));
});
test('refuse invalid data and enforce both batch limits before writing', () => {
  for (const bad of [null, {}, [null], [file, {...file,data:'!'}], Array(9).fill(file),
    [{...file,data:Buffer.alloc(8*1024*1024).toString('base64')}, file]]) {
    assert.throws(() => decodeFiles(bad), /attach/i);
  }
});

test('OpenCode receives job attachments only on the draft request', async () => {
  const { agentCommand } = await import('../src/agents.js');
  const config = {agent:'opencode', agents:{opencode:{model:'demo/vision'}}};
  const files = decodeFiles([file]).map(f => f.info);
  const draft = agentCommand(config, {jobDir:'/job', files});
  assert.ok(draft.args.includes(path.join('/job', 'attachments/1.js')));
  const review = agentCommand(config, {jobDir:'/job', files, review:true});
  assert.ok(!review.args.includes(path.join('/job', 'attachments/1.js')));
});
