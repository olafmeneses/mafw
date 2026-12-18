// Agent adapters: how to start each agent CLI, and process-group control.
import { resolveCommand } from './commands.js';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { openCodeEnv } from './models.js';
import { REPO_DIR, home } from './paths.js';

// What an agent may do. A job's prompt carries text from web pages, so treat the agent as untrusted:
// it gets its job dir, the `mafw` commands (with a token good only for this job) and nothing else.
//
// Claude: "dontAsk" denies every tool call that no rule allows (nobody answers prompts in -p mode).
// Bash rules match each part of a compound command, so `mafw preview && mafw done "x"` runs but
// `mafw page query a; cat ~/.ssh/id_ed25519`, `$(…)`, redirects and pipes do not.
export const CLAUDE_ALLOWED_TOOLS = ['Bash(mafw:*)', 'Read(./**)', 'Write(./draft/**)', 'Edit(./draft/**)'];

// Codex: an inline permissions profile. Writes only to the job dir (and temp dirs, as :workspace allows);
// network through Codex's proxy, which lets only 127.0.0.1 through (any port: rules ignore ports);
// reads anywhere except MAFW's home (other jobs, the master token) and the usual secrets.
const CODEX_DENY = ['~/.ssh', '~/.gnupg', '~/.aws', '~/.config', '~/.mozilla', '~/.netrc', '~/.docker', '~/.kube',
  '~/.npmrc', '~/.local/share/keyrings', '~/.codex/auth.json', '~/.codex/sessions', '~/.claude', '~/.claude.json'];
const CODEX_DENY_MAC = ['~/Library/Application Support', '~/Library/Keychains', '~/Library/Cookies'];

export function codexSandboxArgs(jobDir, platform = process.platform) {
  const deny = [home(), ...CODEX_DENY, ...(platform === 'darwin' ? CODEX_DENY_MAC : [])];
  const fsRules = [...deny.map((p) => `${JSON.stringify(p)}="deny"`), `${JSON.stringify(jobDir)}="write"`];
  return [
    '-c', 'default_permissions="mafw"',
    '-c', 'permissions.mafw.extends=":workspace"',
    '-c', `permissions.mafw.filesystem={${fsRules.join(',')}}`,
    '-c', 'permissions.mafw.network.enabled=true',
    '-c', 'permissions.mafw.network.domains={"127.0.0.1"="allow"}',
    '-c', 'features.network_proxy=true',
    '-c', 'approval_policy="never"',
  ];
}

// Only CLI metadata can identify the conversation. Never accept an ID in generated text.
export function streamSession(agent, ev) {
  let id;
  if (agent === 'claude' && ev.type === 'system' && ev.subtype === 'init') id = ev.session_id;
  if (agent === 'codex' && ev.type === 'thread.started') id = ev.thread_id;
  if (agent === 'opencode') id = ev.sessionID;
  if (agent === 'agy') id = ev.conversation_id || ev.conversationId || ev.session_id || ev.result?.conversation_id;
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) ? id : null;
}

/**
 * { command, args } for the configured agent. The prompt always goes on stdin
 * (no argv size limit, not visible in `ps`); custom agents may also take it as {prompt}.
 */
// Without this, Sonnet writes files with shell heredocs (rejected), then reads the rejection as "do not
// work around the permission setting" and stops.
const CLAUDE_SYSTEM = 'You run unattended inside MAFW; nobody can answer questions or approve anything. ' +
  'Write and edit files only with the Write and Edit tools (allowed for draft/). The shell accepts plain ' +
  '`mafw ...` commands only: heredocs, redirects, pipes, cat and echo are rejected. Using the Write tool is ' +
  'the intended way to create files here, not a workaround. Never stop to ask: finish the job or explain in one line why it cannot be done.';

export function agentCommand(config, { jobDir, promptFile, prompt, files = [], choice = null, review = false, sessionId = null }) {
  const name = choice?.agent || config.agent;
  const a = choice && config.agents[name]
    ? { ...config.agents[name], ...(choice.model ? { model: choice.model } : {}), ...(choice.effort ? { effort: choice.effort } : {}) }
    : config.agents[name];
  if (name === 'fake') return { command: process.execPath, args: [path.join(REPO_DIR, 'tests/e2e/fake-agent.js')] };
  if (!a) throw new Error(`Unknown agent "${name}" (config.json "agents")`);
  if (name === 'claude') {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk',
      '--allowedTools', ...CLAUDE_ALLOWED_TOOLS,
      // Speed: no user MCP servers, CLAUDE.md, skills, plugins or hooks, and only the
      // tools a job uses (cuts the context per turn from ~65k to ~13k tokens).
      '--strict-mcp-config', '--safe-mode', '--no-chrome', '--tools', 'Bash,Read,Write,Edit',
      '--append-system-prompt', CLAUDE_SYSTEM];
    if (sessionId) args.push('--resume', sessionId);
    if (a.model) args.push('--model', a.model);
    if (a.effort && a.effort !== 'ultrathink' && (!choice?.efforts || choice.efforts.includes(a.effort))) args.push('--effort', a.effort);
    if (choice?.fast) args.push('--settings', JSON.stringify({fastMode:true}));
    return { command: a.command || 'claude', args };
  }
  if (name === 'opencode') {
    if (!a.model?.includes('/')) throw new Error('Choose an OpenCode provider/model.');
    const args = ['run','--pure','--format','json','--agent','mafw','--dir',jobDir,'--model',a.model];
    if (sessionId) args.push('--session', sessionId);
    if (a.effort) args.push('--variant',a.effort);
    if (review) args.push('--file',path.join(jobDir,'preview.png'));
    else for (const file of files) {
      if (/^attachments\/[1-8]\.[a-z0-9]{1,10}$/.test(file.path)) args.push('--file', path.join(jobDir, file.path));
    }
    return {command:a.command, args, env:openCodeEnv(jobDir)};
  }
  if (name === 'agy') {
    // The CLI's sandbox cannot run mafw unattended. Request data, then validate it like every draft.
    const fields = review ? ['verdict','reason'] : ['script', 'checkJson', 'changeJson', 'summary'];
    const schema = { type: 'object', required: fields, properties: Object.fromEntries(fields.map(k => [k, { type: 'string' }])) };
    const args = ['--mode', 'plan', '--sandbox', '--disable-slash-commands', '--output-format', 'stream-json',
      '--json-schema', JSON.stringify(schema), '--model', a.model];
    if (sessionId) args.push('--conversation', sessionId);
    if (a.effort) args.push('--effort', a.effort);
    args.push('-p', review ? 'Read review.md and inspect preview.png in this directory. Return your verdict as JSON. No commands or file changes.' : 'Read prompt.md and only the user attachments it lists in this directory. Answer using the requested JSON schema. Do not execute commands or change files.');
    return { command: a.command, args };
  }
  if (name === 'codex') {
    // No --sandbox flag: it (or sandbox_mode in config.toml) would take precedence over the profile.
    const args = ['exec', '--json', ...codexSandboxArgs(jobDir), '--skip-git-repo-check', '-C', jobDir];
    if (a.model) args.push('-m', a.model);
    if (a.effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(a.effort));
    if (choice?.fast || choice?.defaultFast) args.push('-c', 'service_tier="' + (choice.fast ? 'fast' : 'default') + '"');
    if (sessionId) args.push('resume', sessionId);
    args.push('-');
    return { command: a.command || 'codex', args };
  }
  if (!a.command) throw new Error(`Agent "${name}" needs a "command" in config.json`);
  const fill = (s) => String(s).replaceAll('{jobDir}', jobDir).replaceAll('{promptFile}', promptFile).replaceAll('{prompt}', prompt);
  return { command: a.command, args: (a.args || []).map(fill) };
}

/**
 * Spawn in its own process group. onLine(line) for each stdout line, onErr(line) for stderr.
 * Returns { done: Promise<{code, signal, spawnError}>, kill(), stop() }.
 */
export function runAgent({ command, args, stdin, cwd, env, onLine, onErr }) {
  ({ command, args } = resolveCommand(command, args));
  const windows = process.platform === 'win32';
  if (windows) {
    for (const key of Object.keys(env)) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key];
  }
  const child = spawn(command, args, { cwd, env, windowsHide: true, detached: !windows, stdio: ['pipe', 'pipe', 'pipe'] });
  let killTimer = null;
  const done = new Promise((resolve) => {
    let spawnError = null;
    child.on('error', (err) => {
      spawnError = err.code === 'ENOENT' ? `Agent command not found: ${command}` : err.message;
      resolve({ code: null, signal: null, spawnError });
    });
    child.on('close', (code, signal) => {
      if (killTimer) {
        clearTimeout(killTimer);
        signalGroup('SIGKILL'); // whatever of the group outlived the SIGTERM
      }
      resolve({ code, signal, spawnError });
    });
  });
  readline.createInterface({ input: child.stdout }).on('line', onLine);
  readline.createInterface({ input: child.stderr }).on('line', onErr);
  child.stdin.on('error', () => {});
  child.stdin.end(stdin);

  function signalGroup(sig) {
    try {
      if (windows) {
        if (child.exitCode === null && child.signalCode === null)
          execFileSync(path.join(process.env.SystemRoot, 'System32/taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      } else process.kill(-child.pid, sig);
    } catch {
      if (windows) child.kill();
    }
  }
  // The timer is not unref'd: a daemon that is shutting down must stay up until the SIGKILL is sent.
  function kill() {
    if (!child.pid || killTimer || child.exitCode !== null || child.signalCode !== null) return;
    signalGroup('SIGTERM');
    killTimer = setTimeout(() => signalGroup('SIGKILL'), 2000);
  }
  /** kill(), resolved once the agent has exited (at most ~2 s). */
  async function stop() {
    kill();
    await done;
  }
  return { done, kill, stop };
}
