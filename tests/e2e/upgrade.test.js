import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { CHROME, EXT_DIR, startCompanion, enableUserScripts, waitFor } from './harness.js';
import { EXTENSION_ID } from '../../companion/src/native.js';

test('Load unpacked from a different folder preserves the profile and reconnects', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-upgrade-'));
  let browser, comp;
  t.after(async () => {
    await browser?.close();
    await comp?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const id = 'example.com--legacy';
  const dir = path.join(root, 'changes', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'change.json'), JSON.stringify({
    id, site: 'example.com', name: 'Legacy', version: 3, enabled: true, repair: 'ask',
    matches: ['https://example.com/*'], excludeMatches: [], world: 'USER_SCRIPT', runAt: 'document_idle',
  }));
  fs.writeFileSync(path.join(dir, 'script.js'), 'mafw.css("h1 {color:purple}");');
  const profile = path.join(root, 'profile');
  comp = await startCompanion({ home: root, nativeDir: path.join(profile, 'NativeMessagingHosts') });
  browser = await puppeteer.launch({ executablePath: CHROME, pipe: true, enableExtensions: true, userDataDir: profile });
  const old = path.join(root, 'old');
  fs.mkdirSync(old);
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json')));
  // Minimal pre-pairing extension for CI. Also exercise a real 0.1.0 checkout when available.
  fs.writeFileSync(path.join(old, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'MAFW', version: '0.1.0', key: manifest.key,
    permissions: ['storage'], background: { service_worker: 'legacy.js' },
  }));
  fs.writeFileSync(path.join(old, 'legacy.js'), 'chrome.runtime.onInstalled.addListener(() => {});');
  const legacy = await browser.installExtension(process.env.MAFW_LEGACY_EXTENSION || old);
  assert.equal(legacy.id, EXTENSION_ID);
  const worker = async () => (await browser.waitForTarget(t => t.type() === 'service_worker' &&
    t.url().startsWith('chrome-extension://' + EXTENSION_ID + '/'), { timeout: 5000 })).worker();
  await (await worker()).evaluate(() => chrome.storage.local.set({ upgradeMarker: 'same profile' }));
  assert.equal((await comp.health()).extConnected, false);
  const next = await browser.installExtension(EXT_DIR);
  assert.equal(next.id, EXTENSION_ID);
  // The companion can send saved changes before a person reaches the Details switch.
  await waitFor(async () => (await worker()).evaluate(async () =>
    (await chrome.storage.local.get('state')).state?.changes?.some(c => c.id === 'example.com--legacy')),
    { message: 'saved changes received before granting user scripts' });
  await enableUserScripts(browser, EXTENSION_ID);
  await waitFor(async () => (await comp.health()).extConnected, { message: 'new extension paired' });
  const result = await (await worker()).evaluate(async () => ({
    version: chrome.runtime.getManifest().version, ...await chrome.storage.local.get(['upgradeMarker', 'profileId']),
  }));
  await waitFor(async () => (await worker()).evaluate(async () =>
    (await chrome.userScripts.getScripts()).some(s => s.js.some(file => file.code?.includes('color:purple')))),
    { message: 'saved change restored' });
  const change = await comp.api('GET', '/changes/' + id);
  assert.equal((change.change || change).version, 3);
  assert.equal((change.change || change).repair, 'off');
  assert.equal(result.version, manifest.version);
  assert.equal(result.upgradeMarker, 'same profile');
  assert.match(result.profileId, /^[a-f0-9]{64}$/);
  assert.equal(fs.readFileSync(path.join(root, 'browser-profile'), 'utf8').trim(), result.profileId);
});
