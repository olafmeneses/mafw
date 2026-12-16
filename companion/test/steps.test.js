import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEvent, stepFromCommand } from '../src/steps.js';

const tool = (name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });

test('commands become plain phrases', () => {
  assert.equal(stepFromCommand("mafw page query 'ytd-rich-shelf-renderer[is-shorts]' --limit 3"), 'Looking at ytd-rich-shelf-renderer[is-shorts]');
  assert.equal(stepFromCommand('mafw page query .sidebar'), 'Looking at .sidebar');
  assert.equal(stepFromCommand('mafw page html'), 'Reading the page');
  assert.equal(stepFromCommand('mafw page html "#main" --max 5000'), 'Reading #main');
  assert.equal(stepFromCommand("mafw page eval 'return 1'"), 'Testing in the page');
  assert.equal(stepFromCommand('mafw page screenshot'), 'Taking a screenshot');
  assert.equal(stepFromCommand("cat > draft/script.js <<'EOF'\nx\nEOF\nmafw preview && mafw done 'ok'"), 'Checking it works');
  assert.equal(stepFromCommand('mafw done "Hid it"'), 'Finishing');
  assert.equal(stepFromCommand("cat > draft/check.json <<'EOF'\n{}\nEOF"), 'Writing the change');
  assert.equal(stepFromCommand("bash -lc 'cat context.json'"), 'Reading files');
  assert.equal(stepFromCommand('npm install'), 'Running a command');
});

test('claude stream-json events', () => {
  assert.deepEqual(readEvent({ type: 'system', subtype: 'init' }), { step: 'Starting' });
  assert.equal(readEvent(tool('Write', { file_path: '/x/jobs/1/draft/script.js' })).step, 'Writing the change');
  assert.equal(readEvent(tool('Read', { file_path: '/x/jobs/1/screenshot.png' })).step, 'Looking at the screenshot');
  assert.equal(readEvent(tool('Bash', { command: 'mafw preview' })).step, 'Checking it works');
  assert.equal(readEvent(tool('Mystery', {})).step, 'Working');
  assert.deepEqual(readEvent({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '…' }] } }), { step: 'Thinking' });
  assert.deepEqual(readEvent({ type: 'assistant', message: { content: [{ type: 'text', text: ' Done. ' }] } }), { text: 'Done.' });
  assert.deepEqual(readEvent({ type: 'result', result: 'Hid it' }), { final: 'Hid it' });
  assert.deepEqual(readEvent({ type: 'result', is_error: true, result: 'Credit balance too low' }), { error: 'Credit balance too low' });
});

test('codex jsonl events', () => {
  assert.equal(readEvent({ type: 'item.started', item: { type: 'command_execution', command: "bash -lc 'mafw page query main'" } }).step, 'Looking at main');
  assert.equal(readEvent({ type: 'item.completed', item: { type: 'file_change', changes: [] } }).step, 'Writing the change');
  assert.deepEqual(readEvent({ type: 'item.completed', item: { type: 'agent_message', text: 'Hid it' } }), { text: 'Hid it', final: 'Hid it' });
  assert.deepEqual(readEvent({ type: 'turn.failed', error: { message: 'quota' } }), { error: 'quota' });
  assert.deepEqual(readEvent({ type: 'thread.started' }), {});
});
