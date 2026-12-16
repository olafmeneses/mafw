import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startHarness, overlayText, waitFor, sleep } from './harness.js';

let h, page, interpreter;
const control = name => page.waitForSelector('::-p-aria(' + name + ')', { timeout: 3500 });
const input = () => control('What should happen?');
async function dragBar(name, x, y) {
  const el = await control(name);
  const pos = await el.evaluate(el => {
    const r = el.getRootNode().querySelector('.grip').getBoundingClientRect();
    return {x:r.x+r.width/2, y:r.y+r.height/2};
  });
  await page.mouse.move(pos.x,pos.y);
  await page.mouse.down();
  await page.mouse.move(x,y,{steps:10});
  await page.mouse.up();
}
before(async () => {
  const mock = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-test-speech-'));
  const recorder = process.env.MAFW_RECORDER;
  const previous = process.env.MAFW_WHISPER_PYTHON;
  try {
    interpreter = path.join(mock, 'python');
    fs.symlinkSync(path.resolve(import.meta.dirname, '../fixtures/speech.js'), interpreter);
    process.env.MAFW_WHISPER_PYTHON = interpreter;
    process.env.MAFW_RECORDER = path.join(mock, 'record');
    fs.writeFileSync(process.env.MAFW_RECORDER, '#!/usr/bin/env node\nsetInterval(()=>process.stdout.write(Buffer.alloc(3200,12)),100)', {mode:0o700});
    h = await startHarness();
  } finally {
    if (recorder == null) delete process.env.MAFW_RECORDER;
    else process.env.MAFW_RECORDER = recorder;
    if (previous == null) delete process.env.MAFW_WHISPER_PYTHON;
    else process.env.MAFW_WHISPER_PYTHON = previous;
    process.on('exit', () => fs.rmSync(mock, {recursive:true, force:true}));
  }
  page = await h.open(h.fixture.url('/'));
});
after(() => h?.close());

test('popup gives a new user the optional voice command and drops it after setup', async () => {
  const popup = await h.control();
  const copy = '[aria-label="Copy npm run mafw -- setup-voice"]';
  fs.unlinkSync(interpreter);
  try {
    await popup.reload();
    await popup.waitForSelector(copy, { timeout: 8000 });
    assert.match(await popup.evaluate(() => document.body.innerText), /Optional offline voice · CPU · ~770 MiB/);
  } finally {
    fs.symlinkSync(path.resolve(import.meta.dirname, '../fixtures/speech.js'), interpreter);
  }
  await popup.reload();
  await popup.waitForSelector('body.ready');
  assert.equal((await h.send('mafw/voiceStatus')).installed, true);
  assert.equal(await popup.$(copy), null);
});

test('one coachmark, no key rows, and dragging the draft to an edge and back preserves it', async () => {
  await h.openPicker(page);
  const el = await input();
  const inspect = () => el.evaluate(el => {
    const root = el.getRootNode();
    return {coach:!root.querySelector('.coach').hidden, hints:!!root.querySelector('.hints,kbd,.drop,.flip,.hide')};
  });
  await waitFor(async () => (await inspect()).coach, {message:'intro'});
  assert.equal((await inspect()).hints,false);
  await page.keyboard.type('Keep this draft');
  await dragBar('What should happen?', 3, 240);
  await sleep(520);
  const ball = await control('Open composer');
  const box = await ball.boundingBox();
  assert.ok(box.width <= 64 && box.x < 20);
  const {w,h:height} = await page.evaluate(()=>({w:innerWidth,h:innerHeight}));
  await page.mouse.move(box.x+30,box.y+30);
  await page.mouse.down();
  await page.mouse.move(w/2,height/2,{steps:12});
  await sleep(230);
  await page.mouse.up();
  await sleep(480);
  assert.equal(await (await input()).evaluate(el=>el.value),'Keep this draft');
  await page.keyboard.press('Escape');
  await h.openPicker(page);
  await input();
  assert.equal((await inspect()).coach,false);
  await page.keyboard.press('Escape');
});

test('hover, selection and badge follow the target away from the viewport origin', async () => {
  await page.evaluate(() => {
    const target = document.createElement('div');
    target.id = 'geometry-target';
    target.style = 'position:fixed;left:160px;top:172px;width:160px;height:60px;z-index:50000;background:white';
    document.body.append(target);
  });
  try {
    await h.openPicker(page);
    const el = await input();
    const rect = selector => el.evaluate((input, selector) => {
      const r = input.getRootNode().querySelector(selector)?.getBoundingClientRect();
      return r && [r.x, r.y, r.width, r.height];
    }, selector);
    await page.mouse.move(205, 200);
    await waitFor(async () => (await rect('.hl'))?.[2] > 0, {message:'hover frame'});
    assert.deepEqual(await rect('.hl'), [160, 172, 160, 60]);
    await h.pickElement(page, '#geometry-target');
    assert.deepEqual(await rect('.mark'), [160, 172, 160, 60]);
    assert.deepEqual(await rect('.mark i'), [150, 162, 20, 20]);
    assert.equal((await rect('.lbl'))[2], 0, 'selected frames do not repeat a label under their parent arrow');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  } finally { await page.evaluate(() => document.querySelector('#geometry-target').remove()); }
});

test('a linked image with empty alt uses the surrounding card headline', async () => {
  await page.evaluate(() => {
    const card = document.createElement('article');
    card.id = 'linked-card';
    card.style = 'position:fixed;left:160px;top:172px;z-index:50000;background:white';
    card.innerHTML = '<a href="#"><img alt="" width="140" height="70"></a><h3>Grocery prices fall</h3>';
    document.body.append(card);
  });
  try {
    await h.openPicker(page);
    await h.pickElement(page, '#linked-card img');
    await control('Remove Grocery prices fall');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  } finally { await page.evaluate(() => document.querySelector('#linked-card').remove()); }
});

test('type on open, wrap long prompts, attach with Ctrl and clear without losing the text', async () => {
  await h.openPicker(page);
  const el = await input();
  await page.keyboard.type('Give each heading more room. '.repeat(9));
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await page.keyboard.type('Keep the links.');
  const content = await el.evaluate(e => ({ height:e.offsetHeight, value:e.value }));
  assert.ok(content.height > 60 && content.height <= 168);
  assert.match(content.value, /\nKeep the links\./);
  await h.pickElement(page, 'header .logo');
  await page.keyboard.down('Control');
  await h.pickElement(page, 'button.subscribe-btn');
  await page.keyboard.up('Control');
  assert.equal((await overlayText(page)).match(/Remove attachment/g)?.length, 2);
  await page.keyboard.press('Escape');
  assert.doesNotMatch(await overlayText(page), /Remove attachment/);
  assert.equal(await el.evaluate(e => e.value), content.value);
  await page.keyboard.press('Escape');
});

test('send a page-wide prompt, minimize and expand a live job', async () => {
  await h.openPicker(page);
  await page.keyboard.type('slow make it red');
  await page.keyboard.press('Enter');
  const job = await waitFor(async () => (await h.jobs())[0], { message:'page job' });
  const dir = path.join(h.companion.jobsDir, job.id);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'context.json'))).elements, []);
  assert.match(fs.readFileSync(path.join(dir, 'prompt.md'), 'utf8'), /whole page/);
  // Advance only this job's clock through the normal live update channel.
  await h.swEval(job => chrome.tabs.sendMessage(job.tabId, { type:'mafw/job',
    job:{ ...job, status:'running', startedAt:new Date(Date.now() - 61000).toISOString() } }), job);
  await control('Expand progress');
  await sleep(750);
  await (await control('Expand progress')).click();
  await control('Cancel');
  await sleep(220);
  await dragBar('Cancel', (await page.evaluate(() => innerWidth))-4, 240);
  await sleep(690);
  const orb = await control('Expand progress');
  const box = await orb.boundingBox();
  await page.mouse.move(box.x+box.width-28,box.y+30);
  await page.mouse.down();
  await page.mouse.move(210,280,{steps:10});
  await page.mouse.up();
  await sleep(470);
  assert.ok((await orb.boundingBox()).x < 20);
  const key = 'mafw.dock.'+new URL(page.url()).hostname;
  assert.equal(await h.swEval(async key => (await chrome.storage.local.get(key))[key]?.edge, key), 'left');
  await waitFor(async () => (await h.jobs())[0].status === 'done', { message:'done' });
  await waitFor(async () => /Change saved/.test(await orb.evaluate(e=>e.innerText)), {message:'docked result'});
  await orb.click();
  await control('Undo');
  await (await control('Open visual preview')).click();
  await control('Close preview');
  await page.keyboard.press('Escape');
  await sleep(100);
  await page.keyboard.press('Escape');
  await h.send('mafw/deleteChange', { changeId:(await h.jobs())[0].changeId });
  await waitFor(async () => (await h.color(page, 'body')) !== 'rgb(255, 0, 0)', { message:'live delete' });
});

test('native recording shows level and time without opening a tab, Esc keeps the draft', async () => {
  await h.openPicker(page);
  const tabs = (await h.browser.pages()).length;
  await page.keyboard.type('Keep this');
  await (await control('Dictate')).click();
  await waitFor(async () => /Listening/.test(await overlayText(page)), { message:'recording' });
  await waitFor(async () => /0:01/.test(await overlayText(page)), {message:'elapsed'});
  assert.equal((await h.browser.pages()).length, tabs);
  await page.keyboard.press('Escape');
  await sleep(200);
  assert.equal((await h.jobs()).length, 1);
  assert.equal(await (await input()).evaluate(e => e.value), 'Keep this');
  await page.keyboard.press('Escape');
});

test('holding the mic records until pointer release', async () => {
  await h.openPicker(page);
  const el = await input();
  const mic = await control('Dictate');
  const box = await mic.boundingBox();
  await page.mouse.move(box.x + box.width/2, box.y + box.height/2);
  await page.mouse.down();
  await waitFor(async () => /Listening/.test(await overlayText(page)), {message:'hold mic'});
  await sleep(400);
  await page.mouse.up();
  await waitFor(async () => (await el.evaluate(e => e.value)) === 'make it larger', {message:'transcript on release'});
  await page.keyboard.press('Escape');
});

test('Ctrl+Space starts hold-to-talk and Esc discards it', async () => {
  await h.openPicker(page);
  await input();
  await page.keyboard.down('Control');
  await page.keyboard.down('Space');
  await waitFor(async () => /release to stop/.test(await overlayText(page)), { message:'hold-to-talk' });
  await page.keyboard.press('Escape');
  await page.keyboard.up('Space');
  await page.keyboard.up('Control');
  await sleep(200);
  assert.equal((await h.jobs()).length, 1);
  await page.keyboard.press('Escape');
});

test('model menu groups providers, exposes supported controls and persists settings by site', async () => {
  const config = { model:'claude:sonnet', models:[
    { id:'claude:sonnet', label:'Sonnet', provider:'Claude Code', efforts:['low','high'], effort:'low' },
    { id:'codex:astra', label:'Astra', provider:'Codex', efforts:['medium','high'], effort:'medium', fast:true },
    { id:'agy:neon', label:'Neon', provider:'Antigravity', efforts:[] },
  ] };
  async function launch() {
    const {tabId} = await h.openPicker(page);
    await h.swEval((id, config) => chrome.tabs.sendMessage(id, {type:'mafw/state', config, jobs:[]}), tabId, config);
  }
  await launch();
  await (await control('Model: Sonnet')).click();
  assert.match(await overlayText(page), /Claude Code.*Codex.*Antigravity/);
  const group = await control('Claude Code 1');
  await group.click();
  assert.equal(await (await control('Claude Code 1')).evaluate(el => el.ariaExpanded), 'false');
  await (await control('Claude Code 1')).click();
  await page.keyboard.press('2');
  await (await control('Model: Astra')).click();
  await (await control('Fast mode')).click();
  const track = await control('Reasoning effort');
  const slider = await track.boundingBox();
  await page.mouse.move(slider.x+5, slider.y+slider.height/2);
  await page.mouse.down();
  await page.mouse.move(slider.x+slider.width+4, slider.y+slider.height/2, {steps:8});
  await page.mouse.up();
  const effort = async () => (await control('Reasoning effort')).evaluate(el => el.getAttribute('aria-valuetext'));
  assert.equal(await effort(), 'high');
  await (await control('Reasoning effort')).focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await effort(), 'medium');
  await track.evaluate(el=>Promise.all(el.querySelector(".thumb").getAnimations().map(anim=>anim.finished.catch(()=>{}))));
  await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
  await page.keyboard.press("End");
  assert.equal(await effort(), "high");
  await page.keyboard.press("Home");
  assert.equal(await effort(), "medium");
  assert.equal(await track.evaluate(el=>el.querySelector(".thumb").getAnimations().length),0);
  await page.emulateMediaFeatures([]);
  await page.keyboard.press('ArrowRight');
  await (await control('Done')).click();
  const key = 'mafw.model.' + new URL(page.url()).hostname;
  await waitFor(async () => (await h.swEval(k => chrome.storage.local.get(k), key))[key]?.effort === 'high', {message:'effort remembered'});
  await page.keyboard.press('Escape');
  await page.reload();
  await launch();
  const chip = await control('Model: Astra');
  assert.match(await chip.evaluate(e => e.innerText), /Astra · high · fast/);
  await chip.click();
  assert.equal(await (await control('Fast mode')).evaluate(el => el.getAttribute('aria-pressed')), 'true');
  assert.equal(await (await control('Reasoning effort')).evaluate(el => el.getAttribute('aria-valuetext')), 'high');
  await page.keyboard.press('3');
  await control('Model: Neon');
  assert.equal(await page.$('::-p-aria(Fast mode)'), null);
  await page.keyboard.press('Escape');
});

test('navigation releases the mic, then a recording inserts the transcript without submitting', async () => {
  await h.openPicker(page);
  await (await control('Dictate')).click();
  await waitFor(async () => /Listening/.test(await overlayText(page)), {message:'recording before navigation'});
  await page.reload();
  await h.openPicker(page);
  const el = await input();
  await page.keyboard.type('Please');
  await page.keyboard.down('Control');
  await page.keyboard.down('Space');
  await waitFor(async () => /release to stop/.test(await overlayText(page)), {message:'new recording'});
  await sleep(350);
  await page.keyboard.up('Space');
  await page.keyboard.up('Control');
  await waitFor(async () => (await el.evaluate(e => e.value)) === 'Please make it larger', {message:'editable transcript'});
  assert.equal((await h.jobs()).length, 1);
  await page.keyboard.press('Escape');
});

test('Manage models opens settings, adds an id, hides it and makes it default in the companion', async () => {
  const {tabId} = await h.openPicker(page);
  await control('Manage models…');
  await h.swEval(id=>chrome.tabs.sendMessage(id, {type:'mafw/state',config:{agent:'claude',models:[]},jobs:[]}),tabId);
  await page.keyboard.type('Keep this draft');
  assert.equal(await (await control('Send')).evaluate(el=>el.disabled), true);
  await (await control('Manage models…')).click();
  const target = await h.browser.waitForTarget(t => t.url().endsWith('/src/models/models.html'), {timeout:5000});
  const settings = await target.page();
  try {
    await settings.waitForSelector('#add:enabled', { timeout:5000 });
    assert.equal(await settings.$$eval('nav button', buttons => buttons.length), 4);
    await settings.click('#add');
    await settings.click('#provider');
    assert.ok(await settings.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      return rect('#choices').bottom <= rect('input').top && rect('footer').bottom <= rect('dialog').bottom;
    }), 'provider options must leave space for the form');
    await settings.keyboard.press('Home');
    await settings.keyboard.press('ArrowDown');
    await settings.keyboard.press('Enter');
    assert.equal(await settings.$eval('#provider', node => node.dataset.value), 'codex');
    await settings.type('input','gpt-preview');
    await settings.click('footer .silver');
    await settings.waitForSelector('[aria-label="Show gpt-preview"]');
    await settings.click('[role=switch]');
    await settings.waitForSelector('[aria-checked=false]');
    const config = () => JSON.parse(fs.readFileSync(path.join(h.companion.home,'config.json')));
    assert.deepEqual(config().models.hidden, ['codex:gpt-preview']);
    await settings.click('[data-action=default]');
    await settings.waitForSelector('[aria-checked=true]');
    assert.equal(config().model,'codex:gpt-preview');
    await settings.reload();
    await settings.waitForSelector('[data-agent=codex]');
    await settings.click('[data-agent=codex]');
    await settings.waitForSelector('[aria-label="Show gpt-preview"]');
    await settings.click('[data-action=remove]');
    await settings.waitForSelector('[aria-label="Show gpt-preview"]', { hidden:true });
    assert.deepEqual(config().models.custom, []);
  } finally { await settings.close(); }
  await page.bringToFront();
  await page.keyboard.press('Escape');
});

test('twenty prices stay compact and can be removed individually or cleared together', async () => {
  await page.evaluate(() => {
    const box = document.createElement('section');
    box.id = 'prices';
    box.style = 'position:fixed;inset:10px auto auto 10px;display:grid;grid-template-columns:repeat(5,90px);background:white;z-index:50000';
    box.innerHTML = Array.from({length:20},(_,i)=>`<div>${i},00€</div>`).join('');
    document.body.append(box);
  });
  try {
    await h.openPicker(page);
    await page.keyboard.down('Control');
    for (let i=1;i<=20;i++) await h.pickElement(page,'#prices div:nth-child('+i+')');
    await page.keyboard.up('Control');
    await (await control('20 elements')).click();
    await (await control('Remove Price')).click();
    await control('19 elements');
    await (await control('Clear all attachments')).click();
    assert.equal(await page.$('::-p-aria(Remove Price)'), null);
    await page.keyboard.press('Escape');
  } finally { await page.evaluate(()=>document.querySelector('#prices').remove()); }
});

test('docking survives reload, stays onscreen after resize and a small movement opens a failed result', async () => {
  const prior = (await h.jobs())[0]?.id;
  await h.openPicker(page);
  await page.keyboard.type('slow make it red');
  await page.keyboard.press('Enter');
  const job = await waitFor(async () => (await h.jobs()).find(j=>j.id !== prior), {message:'new job'});
  await dragBar('Cancel', 3, 240);
  await waitFor(() => h.swEval(async id => (await chrome.storage.session.get('pickRequests')).pickRequests?.[id]?.docked,job.id),
    {message:'remembered dock'});
  await page.reload();
  const orb = await control('Expand progress');
  await page.setViewport({width:410,height:380});
  await sleep(100);
  const box = await orb.boundingBox();
  assert.ok(box.x >= 0 && box.x < 20 && box.x+box.width <= 410 && box.y+box.height <= 380);
  await h.swEval(j=>chrome.tabs.sendMessage(j.tabId,{type:'mafw/job',job:{...j,status:'failed',error:'Check failed'}}),job);
  await waitFor(async()=>/Change failed/.test(await orb.evaluate(e=>e.innerText)),{message:'failure stays docked'});
  await page.mouse.move(box.x+22,box.y+27);
  await page.mouse.down();
  await page.mouse.move(box.x+25,box.y+29);
  await page.mouse.up();
  await control('Edit & retry');
  await h.send('mafw/cancelJob',{jobId:job.id});
});
