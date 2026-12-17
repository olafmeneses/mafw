import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { BUILD_ID, REPO_DIR, VERSION } from '../companion/src/paths.js';

if (process.argv.length > 2) {
  if (process.argv.length === 3 && process.argv[2] === '--version') {
    console.log(`MAFW ${VERSION}${BUILD_ID ? ` build ${BUILD_ID}` : ''}`);
    process.exit(0);
  }
  throw new Error('Usage: run MAFW Setup with no arguments, or use --version');
}

const base = process.platform === 'win32' ? process.env.LOCALAPPDATA
  : path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Application Support' : '.local/share');
const target = path.join(base, 'MAFW');
const runtime = path.join(target, path.basename(process.execPath));
const cli = path.join(target, 'companion/bin/mafw.js');
const run = cmd => execFileSync(runtime, [cli, cmd], { stdio: 'inherit' });

if (REPO_DIR !== target) {
  const marker = path.join(target, 'installed-by-mafw');
  if (fs.existsSync(target) && !fs.existsSync(marker)) throw new Error('Destination already exists: ' + target);
  if (fs.existsSync(cli) && fs.existsSync(runtime)) {
    run('uninstall');
    if (process.platform === 'win32') await new Promise(resolve => setTimeout(resolve, 2700));
  }
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(marker, 'MAFW\n');
  fs.cpSync(REPO_DIR, target, { recursive: true, force: true });
}
run('install');
const extension = path.join(target, 'extension');
const escape = text => text.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);
// A local handoff the user can open when ready. Do not start a browser or change its settings.
const guide = path.join(target, 'Finish setup.html');
fs.writeFileSync(guide, `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Finish MAFW setup</title>
<style>body{font:1.05rem/1.6 system-ui,sans-serif;max-width:42rem;margin:3rem auto;padding:0 1rem}code{overflow-wrap:anywhere}input{font:inherit;width:100%;box-sizing:border-box}</style>
<h1>Finish MAFW setup</h1>
<p>The companion is installed. Already using MAFW? Click <strong>Reload</strong> on its extensions-page card in your chosen profile. Do not add a second copy.</p>
<p>For a first install, add the extension to one Chrome or Brave profile:</p>
<ol>
<li>Open <code>chrome://extensions</code> (Chrome) or <code>brave://extensions</code> (Brave). Turn on <strong>Developer mode</strong>.</li>
<li>Click <strong>Load unpacked</strong> and select this folder:<br><input readonly aria-label="Installed extension folder" value="${escape(extension)}">${process.platform === 'darwin' ? ' Press <kbd>⌘⇧G</kbd> in the picker to paste the path.' : ''}</li>
<li>Open MAFW’s <strong>Details</strong> and turn on <strong>Allow user scripts</strong>.</li>
</ol>
<p>Sign in to a supported coding CLI on this computer. Then try <strong>Alt+M</strong> on a public page, such as example.com. Your chosen provider can receive page context and use quota.</p>
<p>MAFW ${escape(VERSION)}${BUILD_ID ? ` · build ${escape(BUILD_ID)}` : ''}</p>`);
console.log('\nMAFW installed. Finish setup when ready: ' + guide);
console.log('Extensions → Developer mode → Load unpacked → ' + extension);
console.log('Details → Allow user scripts. If already loaded, click Reload instead.');
