import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startHarness, waitFor } from './harness.js';

test('paste, drop, remove and choose files in the composer, then deliver exact bytes', async t => {
  const h = await startHarness();
  t.after(() => h.close());
  const page = await h.open(h.fixture.url('/'));
  await h.openPicker(page);
  const input = await page.waitForSelector('::-p-aria(What should happen?)', {timeout: 5000});
  await input.evaluate(el => {
    const text = new DataTransfer();
    text.setData('text/plain', 'ordinary text');
    if (!el.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:text}))) {
      throw new Error('ordinary text paste was intercepted');
    }
    const paste = new DataTransfer(), drop = new DataTransfer();
    paste.items.add(new File([new Uint8Array([0, 128, 255])], 'image.png', {type:'image/png'}));
    drop.items.add(new File(['remove'], 'unused.txt'));
    drop.items.add(new File(['bleat'], 'sample.mp3', {type:'audio/mpeg'}));
    el.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:paste}));
    el.dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer:drop}));
  });
  const control = name => page.waitForSelector('::-p-aria(' + name + ')', {timeout: 4000});
  await (await control('Remove file unused.txt')).click();
  const [dialog] = await Promise.all([page.waitForFileChooser({timeout:4000}), (await control('Attach files')).click()]);
  await dialog.accept([import.meta.filename]);
  await control('Remove file k-files.test.js');
  await input.focus();
  await page.keyboard.type('Hide the sidebar');
  await page.keyboard.press('Enter');
  const dir = await waitFor(() => {
    const [id] = fs.readdirSync(h.companion.jobsDir);
    if (!id) return;
    const d = path.join(h.companion.jobsDir, id);
    if (fs.existsSync(path.join(d,'prompt.md'))) return d;
  }, {message:'job with attachments'});
  const read = f => fs.readFileSync(path.join(dir,f));
  assert.deepEqual(read('attachments/1.png'), Buffer.from([0,128,255]));
  assert.equal(read('attachments/2.mp3').toString(), 'bleat');
  assert.deepEqual(read('attachments/3.js'), fs.readFileSync(import.meta.filename));
  assert.match(read('prompt.md').toString(), /attachments\/2.mp3/);
  assert.doesNotMatch(read('context.json').toString(), /unused.txt|AID\/|YmxlYXQ=/);
});

test('thumbnails and compact file rows preview without changing the draft', async t => {
  const h = await startHarness();
  t.after(() => h.close());
  const page = await h.open(h.fixture.url('/'));
  await page.setViewport({width:375, height:680});
  await h.openPicker(page);
  const control = name => page.waitForSelector('::-p-aria(' + name + ')', {timeout: 4000});
  const input = await control('What should happen?');
  await page.keyboard.type('Keep this');
  await input.evaluate(async el => {
    const canvas = document.createElement('canvas');
    canvas.width = 120; canvas.height = 80;
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'photo.png', {type:'image/png'}));
    data.items.add(new File(['<b>hello</b>'], 'notes.txt', {type:'text/plain'}));
    data.items.add(new File(['bad'], 'broken.mp3', {type:'audio/mpeg'}));
    el.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data}));
  });
  const inspect = selector => input.evaluate((el, sel) => el.getRootNode().querySelector(sel)?.textContent, selector);
  const photo = await control('Preview photo.png');
  await waitFor(() => photo.evaluate(el => el.querySelector('img')?.naturalWidth === 120));
  assert.equal((await photo.boundingBox()).width,64);
  assert.equal(await inspect('.uploads'), 'notes.txtbroken.mp3');
  await photo.click();
  await waitFor(async () => (await inspect('.file-detail')).includes('120 × 80'));
  await page.keyboard.press('Escape');
  await (await control('Preview notes.txt')).click();
  await waitFor(async () => await inspect('.file-body pre') === '<b>hello</b>');
  assert.equal(await inspect('.file-body b'), undefined);
  await (await control('Close attachment preview')).click();
  await input.focus();
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Enter');
  await waitFor(async () => (await inspect('.file-body p'))?.includes('unavailable'));
  await page.keyboard.press('Escape');
  await (await control('Remove file notes.txt')).click();
  assert.equal(await inspect('.uploads'), 'broken.mp3');
  assert.equal(await input.evaluate(el=>el.value), 'Keep this');
  await page.keyboard.press('Escape');
  await h.openPicker(page);
  assert.equal(await (await control('What should happen?')).evaluate(el =>
    el.getRootNode().querySelector('.uploads').childElementCount), 0);
});
