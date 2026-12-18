// The `mafw` command.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, companionUrl, health, NotRunning } from './client.js';
import { loadConfig } from './config.js';
import { BUILD_ID, REPO_DIR, home, jobDir, jobsDir } from './paths.js';
import { listDirs, readJson } from './files.js';
import { formatChanges, formatJob, formatQuery, formatResult, formatValue } from './format.js';
import { readEvent } from './steps.js';

const HELP = `mafw: your coding agent changes any website

  mafw start                 run the companion in the foreground
  mafw guide                 reopen guided setup in your browser
  mafw status                is it running, is the browser connected
  mafw install | uninstall   manage the companion at sign-in and native host
  mafw install-native        let the browser extension get the companion's key
  mafw setup-voice           offline CPU dictation (~770 MiB)
  mafw setup-voice --accurate  Whisper on NVIDIA (~5.4 GiB disk, 4.3 GiB VRAM)
  mafw ls                    changes and recent jobs
  mafw logs <jobId>          what an agent did
  mafw mcp                   MCP server on stdio

Inside a job (agents):
  mafw page query <selector> [--limit n] [--no-html]
  mafw page html [selector] [--max n]
  mafw page eval '<function body>'      ("-" reads it from stdin)
  mafw page screenshot
  mafw preview [--visual]
  mafw done "<one-line summary>"
Outside a job, page commands take --tab <id>.`;

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--visual') flags.visual = true;
    else if (a.startsWith('--no-')) flags[a.slice(5)] = false;
    else if (a.startsWith('--')) flags[a.slice(2)] = argv[++i];
    else pos.push(a);
  }
  return { pos, flags };
}

function needJob() {
  if (!process.env.MAFW_JOB) throw new Error('Not inside a MAFW job (MAFW_JOB is not set)');
  return process.env.MAFW_JOB;
}

async function rpc(method, params, flags) {
  if (flags.tab !== undefined) params.tabId = Number(flags.tab);
  return api('POST', '/rpc', { method, params });
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function page(sub, pos, flags, out) {
  switch (sub) {
    case 'query': {
      const selector = pos[0];
      if (!selector) throw new Error('Usage: mafw page query <selector> [--limit n] [--no-html]');
      const params = { selector, limit: Number(flags.limit) || 20, html: flags.html !== false };
      out(formatQuery(selector, await rpc('query', params, flags)));
      return 0;
    }
    case 'html': {
      const params = { selector: pos[0] || 'body', max: Number(flags.max) || 30000 };
      out(formatValue(await rpc('html', params, flags), Infinity));
      return 0;
    }
    case 'eval': {
      const code = pos[0] === '-' ? await readStdin() : pos[0];
      if (!code) throw new Error("Usage: mafw page eval '<function body>'");
      out(formatValue(await rpc('eval', { code }, flags)));
      return 0;
    }
    case 'screenshot': {
      const { dataUrl } = await rpc('screenshot', {}, flags);
      const dir = process.env.MAFW_JOB ? jobDir(process.env.MAFW_JOB) : os.tmpdir();
      const n = fs.readdirSync(dir).filter((f) => /^shot-\d+\.png$/.test(f)).length + 1;
      const file = path.join(dir, `shot-${n}.png`);
      fs.writeFileSync(file, Buffer.from(dataUrl.replace(/^data:image\/\w+;base64,/, ''), 'base64'));
      out(file);
      return 0;
    }
    default:
      throw new Error('Usage: mafw page query|html|eval|screenshot');
  }
}

async function status(out) {
  const h = await health();
  if (!h?.ok) {
    out(BUILD_ID ? 'Not running. Rerun MAFW Setup to start the installed companion.'
      : 'Not running. Start it: npm start in the MAFW folder');
    return 1;
  }
  const [changes, jobs] = await Promise.all([api('GET', '/changes'), api('GET', '/jobs')]);
  const active = jobs.filter((j) => !['done', 'failed', 'cancelled'].includes(j.status));
  const broken = changes.filter((c) => c.status === 'broken').length;
  const build = h.buildId ? `, build ${h.buildId}` : '';
  out(`Running on ${companionUrl()} (v${h.version}${build}, home ${home()})`);
  if (BUILD_ID && BUILD_ID !== h.buildId)
    out(`This copy is build ${BUILD_ID}; the running companion is a different build. Rerun MAFW Setup to update it.`);
  out(h.extConnected ? 'Browser extension connected' : 'Browser extension not connected');
  if (!h.extConnected && (!BUILD_ID || BUILD_ID === h.buildId)) {
    out('In the same browser profile, use Load unpacked if you changed folders. Reload only reads the previous folder.');
    out('Extension folder: ' + path.join(REPO_DIR, 'extension'));
  }
  out(`${changes.length} change${changes.length === 1 ? '' : 's'}${broken ? `, ${broken} broken` : ''}; ${active.length} job${active.length === 1 ? '' : 's'} active`);
  return 0;
}

async function ls(out) {
  let changes;
  let jobs = [];
  try {
    [changes, jobs] = await Promise.all([api('GET', '/changes'), api('GET', '/jobs')]);
  } catch (err) {
    if (!(err instanceof NotRunning)) throw err;
    const { listChanges } = await import('./store.js');
    changes = listChanges().map(({ change }) => ({ ...change, status: 'unknown' }));
    out('(companion not running: status unknown)');
  }
  out(formatChanges(changes));
  if (jobs.length) out('\nJobs\n' + jobs.slice(0, 10).map(formatJob).join('\n'));
  return 0;
}

function findJobId(prefix) {
  const ids = listDirs(jobsDir()).filter((id) => id.startsWith(prefix));
  if (ids.length !== 1) throw new Error(ids.length ? `Ambiguous job id ${prefix}` : `No job ${prefix}`);
  return ids[0];
}

function logs(prefix, out) {
  const id = findJobId(prefix || '');
  const job = readJson(path.join(jobDir(id), 'job.json'));
  out(formatJob(job));
  if (job.prompt) out(`asked: ${job.prompt}`);
  let lastStep = null;
  const logFile = path.join(jobDir(id), 'log.jsonl');
  const lines = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean) : [];
  for (const line of lines) {
    const ev = JSON.parse(line);
    if (ev.stderr) {
      out(`  ! ${ev.stderr}`);
      continue;
    }
    const r = readEvent(ev);
    if (r.step && r.step !== lastStep) out(`- ${(lastStep = r.step)}`);
    if (r.text) out(`  "${r.text.replace(/\s+/g, ' ').slice(0, 300)}"`);
    if (r.error) out(`  ! ${r.error}`);
    if (ev.text && !ev.type) out(`  ${ev.text}`);
  }
  if (job.result) out(`last check: ${formatResult(job.result).split('\n').join('\n  ')}`);
  if (job.error) out(`error: ${job.error}`);
  return 0;
}

async function installNative(out, { quiet = false } = {}) {
  const { installNative: install } = await import('./native.js');
  const written = install();
  if (!written.length) {
    out('No Chrome, Chromium, Brave, Edge or Vivaldi profile found. Start your browser once, then run mafw install-native.');
    return 1;
  }
  if (!quiet) for (const w of written) out(`${w.changed ? 'Wrote' : 'Up to date'} ${w.file}`);
  else for (const w of written) if (w.changed) out(`Native messaging host: wrote ${w.file}`);
  return 0;
}

// Commands an agent may run inside a job; the rest (install, start, logs of other jobs…) are not its business.
const JOB_COMMANDS = new Set(['page', 'preview', 'done', 'help', '--help', undefined]);

function service() {
  if (process.platform === 'darwin') return import('./launchd.js');
  if (process.platform === 'win32') return import('./windows.js');
  return import('./systemd.js');
}

async function start(out) {
  const { startDaemon } = await import('./daemon.js');
  let daemon;
  try {
    daemon = await startDaemon();
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    const h = await health();
    throw new Error(h?.ok ? `Already running on ${companionUrl()}` : `Port ${loadConfig().port} is in use by something else`);
  }
  out(`MAFW companion on http://127.0.0.1:${daemon.port} (home ${home()}, agent ${loadConfig().agent})`);
  out(`Load unpacked in chrome://extensions or brave://extensions: ${path.join(REPO_DIR, 'extension')}`);
  out('Enable Allow user scripts in Details, then press Alt+M on a website.');
  try {
    await installNative(out, { quiet: true }); // idempotent; picks up browsers installed since
  } catch (err) {
    out(`Could not install the native messaging host: ${err.message}`);
  }
  const stop = async () => {
    await daemon.close();
    process.exit(0);
  };
  if (process.platform === 'win32' && process.env.MAFW_WINDOWS_SERVICE === '1')
    (await import('./windows.js')).watchService(stop);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return new Promise(() => {});
}

/** Run the CLI; returns the exit code. */
export async function main(argv, out = (s) => console.log(s)) {
  const { pos, flags } = parseArgs(argv);
  const [cmd, ...rest] = pos;
  if (process.env.MAFW_JOB && !JOB_COMMANDS.has(cmd)) {
    out(`mafw ${cmd} is not available inside a job`);
    return 2;
  }
  switch (cmd) {
    case 'start':
      return start(out);
    case 'guide':
      (await import('./guide.js')).launchGuide();
      return 0;
    case 'status':
      return status(out);
    case 'setup-voice': {
      const { setupVoice, USAGE } = await import('./setup-voice.js');
      if (argv.length > 2) throw new Error(USAGE);
      await setupVoice(argv[1], out);
      return 0;
    }
    case 'install': {
      const code = await installNative(out);
      if (code) return code;
      await (await service()).install(out);
      out('Load unpacked from ' + path.join(REPO_DIR, 'extension'));
      out('Enable Allow user scripts, then press Alt+M on a website.');
      if (process.env.MAFW_NO_GUIDE !== '1' && process.env.MAFW_TEST_NO_PROBES !== '1') {
        (await import('./guide.js')).launchGuide();
        out('Opening guided setup. To reopen it, run the guide script or use mafw guide from source.');
      }
      return 0;
    }
    case 'uninstall': {
      (await import('./guide.js')).stopGuide();
      await (await service()).uninstall(out);
      const { uninstallNative } = await import('./native.js');
      for (const file of uninstallNative()) out(`Removed ${file}`);
      return 0;
    }
    case 'install-native':
      return installNative(out);
    case 'ls':
      return ls(out);
    case 'logs':
      return logs(rest[0], out);
    case 'page':
      return page(rest[0], rest.slice(1), flags, out);
    case 'preview': {
      const result = await api('POST', `/jobs/${needJob()}/preview`, { visual: !!flags.visual });
      out(formatResult(result));
      if (result.image) out('Open and inspect ' + result.image + ' before running mafw done.');
      if (result.status !== 'pass') out('Fix draft/ and run mafw preview --visual again.');
      return result.status === 'pass' ? 0 : 1;
    }
    case 'done': {
      const r = await api('POST', `/jobs/${needJob()}/done`, { summary: rest.join(' ') });
      if (!r.ok) {
        out(`Not done, the check does not pass:\n${formatResult(r.result)}`);
        return 1;
      }
      out(r.status === 'awaiting_approval' ? 'Done. The fix waits for the user to approve it.' : `Done. Saved ${r.changeId} v${r.version}.`);
      return 0;
    }
    case 'mcp': {
      const { serveMcp } = await import('./mcp.js');
      return serveMcp();
    }
    case undefined:
    case 'help':
    case '--help':
      out(HELP);
      return 0;
    default:
      out(`Unknown command ${cmd}\n\n${HELP}`);
      return 2;
  }
}
