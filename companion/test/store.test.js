import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome } from './helpers.js';
import { siteFromUrl, siteFromMatch, slugify, uniqueChangeId, originPattern, urlFromPattern, newJobId } from '../src/ids.js';
import * as store from '../src/store.js';

const home = tempHome();
const meta = { name: 'Hide Shorts', matches: ['https://www.youtube.com/*'], excludeMatches: [], world: 'USER_SCRIPT', runAt: 'document_idle' };
const check = { assert: [{ hidden: 'ytd-rich-shelf-renderer[is-shorts]' }] };

test('ids: site, slug, unique id, patterns', () => {
  assert.equal(siteFromUrl('https://www.youtube.com/watch?v=1'), 'youtube.com');
  assert.equal(siteFromUrl('http://127.0.0.1:8080/x'), '127.0.0.1');
  assert.equal(siteFromUrl('http://my_app.local:3000/'), 'my-app.local');
  assert.match(`${siteFromUrl('http://[::1]:8080/')}--x`, /^[a-z0-9.-]+--[a-z0-9-]+$/);
  assert.equal(siteFromMatch('https://*.github.com/*'), 'github.com');
  assert.equal(slugify('  Hide the Shorts shelf!! '), 'hide-the-shorts-shelf');
  assert.equal(slugify('Ünïcödé — café'), 'unicode-cafe');
  assert.equal(slugify('!!!'), 'change');
  assert.ok(slugify('a'.repeat(100)).length <= 40);
  const taken = new Set(['x.com--hide', 'x.com--hide-2']);
  assert.equal(uniqueChangeId('x.com', 'Hide', (id) => taken.has(id)), 'x.com--hide-3');
  const long = uniqueChangeId('x.com', 'b'.repeat(60), (id) => id === `x.com--${'b'.repeat(40)}`);
  assert.equal(long, `x.com--${'b'.repeat(38)}-2`);
  assert.equal(originPattern('http://127.0.0.1:4567/page'), 'http://127.0.0.1/*');
  assert.equal(urlFromPattern('*://www.x.com/*'), 'https://www.x.com/');
  assert.match(newJobId(new Date('2026-12-12T22:50:01Z')), /^20261212-225001-[0-9a-f]{4}$/);
});

test('create, commit, history, revert, patch, delete', () => {
  const c1 = store.createChange({ site: 'youtube.com', meta, script: 'mafw.css("a{}")', check, prompt: 'hide shorts', source: 'agent', repair: 'ask' });
  assert.equal(c1.id, 'youtube.com--hide-shorts');
  assert.equal(c1.version, 1);
  assert.equal(c1.enabled, true);
  const c1b = store.createChange({ site: 'youtube.com', meta, script: '', check, prompt: 'again', source: 'agent', repair: 'ask' });
  assert.equal(c1b.id, 'youtube.com--hide-shorts-2');

  const c2 = store.commitChange(c1.id, { meta: { ...meta, name: 'Hide Shorts shelf' }, script: 'v2()', check });
  assert.equal(c2.version, 2);
  assert.equal(c2.createdAt, c1.createdAt);
  assert.deepEqual(store.versions(c1.id), [1]);
  assert.equal(store.getVersion(c1.id, 1).script, 'mafw.css("a{}")');
  assert.equal(store.getChange(c1.id).script, 'v2()');

  const c3 = store.revertChange(c1.id, 1);
  assert.equal(c3.version, 3);
  assert.equal(c3.name, 'Hide Shorts');
  assert.equal(store.getChange(c1.id).script, 'mafw.css("a{}")');
  assert.deepEqual(store.versions(c1.id), [1, 2]);
  assert.throws(() => store.revertChange(c1.id, 9), /No version 9/);

  const p = store.patchChange(c1.id, { enabled: false, repair: 'auto' });
  assert.equal(p.version, 3, 'settings do not bump the version');
  assert.equal(p.enabled, false);
  assert.throws(() => store.patchChange(c1.id, { repair: 'sometimes' }), /repair must be/);

  assert.deepEqual(store.listChanges().map((c) => c.change.id), [c1.id, c1b.id]);
  store.deleteChange(c1b.id);
  assert.equal(store.getChange(c1b.id), null);
  assert.equal(store.getChange('../../etc'), null, 'ids are validated before touching the disk');

  const files = fs.readdirSync(path.join(home, 'changes', c1.id));
  assert.deepEqual(files.sort(), ['change.json', 'check.json', 'history', 'script.js'], 'no temp files left');
});

test('model choice: picked id, else config.model, else the configured agent', async () => {
  const { resolveModel } = await import('../src/config.js');
  const models = [{ id: 'claude:haiku', agent: 'claude', model: 'haiku' }, { id: 'claude:sonnet', agent: 'claude', model: 'sonnet' }];
  const config = { agent: 'claude', model: 'claude:sonnet', models, agents: { claude: { model: 'sonnet' } } };
  assert.equal(resolveModel(config, 'claude:haiku').model, 'haiku');
  assert.equal(resolveModel(config).model, 'sonnet');
  assert.throws(() => resolveModel(config, 'nope'), /Model unavailable/);
  assert.equal(resolveModel({ ...config, agent: 'fake' }, 'claude:haiku').agent, 'fake');
});
