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
  // A native messaging process can still be using the old executable after
  // the service stops. Replace its directory entry instead of truncating it.
  if (process.platform !== 'win32' && fs.existsSync(runtime)) {
    const staging = fs.mkdtempSync(path.join(target, '.runtime-'));
    try {
      const replacement = path.join(staging, 'node');
      fs.copyFileSync(process.execPath, replacement);
      fs.renameSync(replacement, runtime);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  const keepRuntime = process.platform !== 'win32' && fs.existsSync(runtime);
  fs.cpSync(REPO_DIR, target, {
    recursive: true, force: true,
    filter: (_src, dest) => !keepRuntime || dest !== runtime,
  });
}
const extension = path.join(target, 'extension');
const escape = text => text.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);
// The offline checklist is also available if automatic browser launch fails.
const guide = path.join(target, 'Finish setup.html');
fs.writeFileSync(guide, `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Finish MAFW setup</title>
<style>body{font:1.05rem/1.6 system-ui,sans-serif;max-width:42rem;margin:3rem auto;padding:0 1rem}code{overflow-wrap:anywhere}input{font:inherit;width:100%;box-sizing:border-box}</style>
<h1>Finish MAFW setup</h1>
<p>For live checks, open the <strong>guide</strong> script in this folder. You can also follow these steps manually.</p>
<p><strong>Upgrading?</strong> Keep the same browser profile. If you switched from source or changed folders, use <strong>Load unpacked</strong> below. Reload reads the old folder. Do not remove MAFW, which clears its pairing ID. If the folder stayed the same, click <strong>Reload</strong> and continue at step 3.</p>
<p>Use one Chrome or Brave profile. Disable MAFW in other profiles first.</p>
<ol>
<li>Open <code>chrome://extensions</code> (Chrome) or <code>brave://extensions</code> (Brave). Turn on <strong>Developer mode</strong>.</li>
<li>Click <strong>Load unpacked</strong> and select this folder:<br><input readonly aria-label="Installed extension folder" value="${escape(extension)}">${process.platform === 'darwin' ? ' Press <kbd>⌘⇧G</kbd> in the picker to paste the path.' : ''}</li>
<li>Open MAFW’s <strong>Details</strong> and turn on <strong>Allow user scripts</strong>.</li>
<li>Run the status script in the MAFW folder and look for <strong>Browser extension connected</strong>. Compare the build below with the version in Details. Refresh affected tabs.</li>
</ol>
<p>Background repairs are off by default. In the popup, choose <strong>⋯ → Repair mode</strong> to opt in. Ask and Auto can send page context and use quota before you review a fix.</p>
<p>Sign in to a supported coding CLI on this computer. Then try <strong>Alt+M</strong> on a public page, such as example.com. Your chosen provider can receive page context and use quota.</p>
<p>MAFW ${escape(VERSION)}${BUILD_ID ? ` · build ${escape(BUILD_ID)}` : ''}</p>`);
run('install');
console.log('\nMAFW installed. Finish setup when ready: ' + guide);
console.log('Extensions → Developer mode → Load unpacked → ' + extension);
console.log('Details → Allow user scripts. Use Reload only if the folder stayed the same.');
