// Turn agent stream events (Claude stream-json, Codex jsonl) into one short human line.
import path from 'node:path';

function short(text, max = 48) {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function unquote(arg) {
  const m = /^(['"])(.*)\1$/s.exec(arg.trim());
  return m ? m[2] : arg.trim().split(/\s+--/)[0];
}

export function stepFromCommand(command) {
  const cmd = String(command);
  const mafw = /\bmafw(?:\.js)?\s+(page\s+(query|html|eval|screenshot)|preview|done)\b\s*((?:'[^']*'|"[^"]*"|[^\s;&|'"]+)?)/.exec(cmd);
  if (mafw) {
    const [, , pageCmd, arg] = mafw;
    if (mafw[1] === 'preview') return 'Checking it works';
    if (mafw[1] === 'done') return 'Finishing';
    if (pageCmd === 'query') return arg ? `Looking at ${short(unquote(arg))}` : 'Looking at the page';
    if (pageCmd === 'html') return arg && !arg.startsWith('--') ? `Reading ${short(unquote(arg))}` : 'Reading the page';
    if (pageCmd === 'eval') return 'Testing in the page';
    return 'Taking a screenshot';
  }
  if (/(>|\btee\s+(-a\s+)?)\s*['"]?(\.\/)?draft\//.test(cmd)) return 'Writing the change';
  if (/^\s*(cat|head|tail|sed -n|less|jq|ls|grep|rg|find)\b/.test(cmd.replace(/^.*?-lc\s+['"]?/, ''))) return 'Reading files';
  return 'Running a command';
}

function stepFromFile(verb, file) {
  const f = String(file || '');
  if (/(^|\/)draft\//.test(f)) return verb === 'Reading' ? 'Reading the current change' : 'Writing the change';
  if (/\.png$/.test(f)) return 'Looking at the screenshot';
  if (/context\.json$/.test(f)) return 'Reading the context';
  return `${verb} ${short(path.basename(f), 32)}`;
}

function stepFromTool(name, input = {}) {
  switch (name) {
    case 'Bash':
      return stepFromCommand(input.command || '');
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return stepFromFile('Writing', input.file_path);
    case 'Read':
      return stepFromFile('Reading', input.file_path);
    case 'Grep':
    case 'Glob':
    case 'LS':
      return 'Searching files';
    case 'WebFetch':
    case 'WebSearch':
      return 'Searching the web';
    case 'TodoWrite':
      return 'Planning';
    default:
      return 'Working';
  }
}

/**
 * Read one parsed stream event. Returns { step?, text?, final?, error? }:
 * step = new status line, text = something the agent said, final = its last message.
 */
export function readEvent(ev) {
  if (!ev || typeof ev !== 'object') return {};
  // Claude Code stream-json
  if (ev.type === 'system' && ev.subtype === 'thinking_tokens') return { step: 'Thinking' };
  if (ev.type === 'system' && ev.subtype === 'init') return { step: 'Starting' };
  if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
    const out = {};
    for (const block of ev.message.content) {
      if (block.type === 'tool_use') out.step = stepFromTool(block.name, block.input);
      else if (block.type === 'thinking' && !out.step) out.step = 'Thinking';
      else if (block.type === 'text' && block.text?.trim()) out.text = block.text.trim();
    }
    return out;
  }
  if (ev.type === 'result') {
    return ev.is_error ? { error: short(ev.result || ev.subtype || 'Agent error', 300) } : { final: ev.result || '' };
  }
  // Codex exec --json
  if ((ev.type === 'item.started' || ev.type === 'item.completed') && ev.item) {
    const item = ev.item;
    if (item.type === 'command_execution' && ev.type === 'item.started') return { step: stepFromCommand(item.command || '') };
    if (item.type === 'file_change') return { step: 'Writing the change' };
    if (item.type === 'reasoning' && ev.type === 'item.started') return { step: 'Thinking' };
    if (item.type === 'web_search') return { step: 'Searching the web' };
    if (item.type === 'agent_message' && ev.type === 'item.completed') return { text: item.text, final: item.text };
    return {};
  }
  if (ev.type === 'turn.failed') return { error: short(ev.error?.message || 'Agent failed', 300) };
  if (ev.type === 'error') return { error: short(ev.message || 'Agent error', 300) };
  return {};
}
