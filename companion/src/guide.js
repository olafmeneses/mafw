// A short-lived setup window, separate from the companion's authenticated API.
// The browser only gets this session's random capability, never the MAFW token.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { api } from './client.js';
import { REPO_DIR, VERSION, BUILD_ID, home } from './paths.js';

const folder = path.join(REPO_DIR, 'extension');
const assets = new Map([
  ['/', ['text/html; charset=utf-8', 'companion/src/guide/index.html']],
  ['/style.css', ['text/css', 'companion/src/guide/style.css']],
  ['/app.js', ['text/javascript', 'companion/src/guide/app.js']],
  ['/wordmark.png', ['image/png', 'companion/src/guide/wordmark.png']],
  ['/inter.woff2', ['font/woff2', 'extension/assets/fonts/inter-latin-var.woff2']],
  ['/mono.woff2', ['font/woff2', 'extension/assets/fonts/geist-mono-latin-var.woff2']],
]);

function openLocal(target) {
  const cmd = process.platform === 'win32'
    ? target === folder ? ['explorer.exe', folder] : ['rundll32.exe', 'url.dll,FileProtocolHandler', target]
    : [process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', target];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 || (process.platform === 'win32' && code === 1 && target === folder)
      ? resolve() : reject(new Error('Could not open the system viewer')));
  });
}

export async function createGuide({ open = openLocal, request = api } = {}) {
  const key = crypto.randomBytes(32).toString('hex');
  let origin, timer;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'");
    const send = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if ('http://' + req.headers.host !== origin) return send(403, {});
    try {
      if (req.method === 'GET' && assets.has(req.url)) {
        const [type, name] = assets.get(req.url);
        const data = fs.readFileSync(path.join(REPO_DIR, name));
        res.writeHead(200, { 'Content-Type': type });
        return res.end(data);
      }
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-mafw-setup'] !== key)
        return send(403, {});
      if (req.url === '/folder') {
        await open(folder);
        return send(200, { ok: true });
      }
      if (!['/status', '/refresh', '/details'].includes(req.url)) return send(404, {});
      const status = await request('POST', '/setup' + req.url);
      if (req.url !== '/status') return send(200, { ok: status.ok === true });
      // Only fixed metadata and progress cross into the page.
      send(200, {
        version: VERSION, build: BUILD_ID, platform: process.platform, arch: process.arch, folder,
        current: status.version === VERSION && status.build === BUILD_ID,
        agents: status.agents, connected: status.connected, scripts: status.scripts, matching: status.matching,
      });
    } catch { send(503, { unavailable: true }); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  const close = () => { clearTimeout(timer); server.close(); server.closeAllConnections(); };
  timer = setTimeout(close, 30 * 60 * 1000);
  timer.unref();
  return { url: origin + '/#' + key, close };
}

// A second setup or uninstall should release the old wizard's bundled node.exe
// before Windows replaces it. The marker contains no session secret.
const marker = () => path.join(home(), 'guide-session');

export function stopGuide() {
  fs.rmSync(marker(), { force: true });
}

export function launchGuide() {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  const session = crypto.randomUUID();
  fs.writeFileSync(marker(), session, { mode: 0o600 });
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), session], {
    stdio: 'ignore', detached: true, windowsHide: true, cwd: REPO_DIR,
  });
  child.on('error', () => console.error('Open the guide script in the MAFW folder to try again.'));
  child.unref();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const guide = await createGuide();
  const checkSession = () => {
    try {
      if (fs.readFileSync(marker(), 'utf8') === process.argv[2]) return;
    } catch { /* uninstalled */ }
    guide.close();
    process.exit(0);
  };
  checkSession();
  fs.watchFile(marker(), { interval: 300, persistent: false }, checkSession);
  try { await openLocal(guide.url); }
  catch {
    guide.close();
    await openLocal(path.join(REPO_DIR, 'Finish setup.html')).catch(() => {});
  }
}
