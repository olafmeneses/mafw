import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkErrors, scriptError, changeMeta } from '../src/validate.js';

test('valid check.json', () => {
  assert.deepEqual(checkErrors({
    timeoutMs: 6000,
    when: [{ exists: 'ytd-browse' }],
    assert: [
      { hidden: 'a' }, { visible: '[data-mafw=b]' }, { exists: '.x', min: 1, max: 3 }, { absent: '.y' },
      { text: 'h1', includes: 'Inbox' }, { style: '.s', prop: 'width', max: 200 }, { style: '.s', prop: 'display', equals: 'none' },
      { js: 'return !!window.x', message: 'The button was not added.' },
    ],
  }), []);
});

test('invalid check.json', () => {
  const cases = [
    [null, /must be an object/],
    [{ assert: [] }, /non-empty array/],
    [{ assert: [{ hidden: 'a', visible: 'b' }] }, /exactly one/],
    [{ assert: [{ nope: 'a' }] }, /exactly one/],
    [{ assert: [{ hidden: '' }] }, /non-empty string/],
    [{ assert: [{ hidden: 'a', min: 1 }] }, /unknown key "min"/],
    [{ assert: [{ text: 'h1' }] }, /includes: required/],
    [{ assert: [{ style: 'a', prop: 'width' }] }, /min, max or equals/],
    [{ assert: [{ exists: 'a', min: '1' }] }, /min: must be a number/],
    [{ assert: [{ js: 'return false', message: 7 }] }, /message/],
    [{ assert: [{ js: 'return (' }] }, /SyntaxError/],
    [{ assert: [{ hidden: 'a' }], timeoutMs: 5 }, /timeoutMs/],
    [{ assert: [{ hidden: 'a' }], extra: 1 }, /unknown key "extra"/],
    [{ assert: [{ hidden: 'a' }], when: {} }, /when: must be an array/],
  ];
  for (const [check, re] of cases) assert.match(checkErrors(check).join('\n'), re, JSON.stringify(check));
});

test('script parse', () => {
  assert.equal(scriptError("mafw.css('a{}')"), null);
  assert.match(scriptError('mafw.css('), /SyntaxError/);
  assert.match(scriptError('await mafw.ready("a")'), /SyntaxError/, 'no top-level await');
});

test('change meta merges over a base and validates', () => {
  const base = { name: 'X', matches: ['https://x.com/*'] };
  const ok = changeMeta({ name: ' Hide ads ', world: 'MAIN', junk: 1 }, base);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.meta, { name: 'Hide ads', matches: ['https://x.com/*'], excludeMatches: [], world: 'MAIN', runAt: 'document_idle' });
  assert.match(changeMeta({ matches: ['youtube.com'] }, base).errors.join(), /not a Chrome match pattern/);
  assert.match(changeMeta({ world: 'PAGE' }, base).errors.join(), /world/);
  assert.deepEqual(changeMeta({ matches: ['<all_urls>', '*://*.x.com/a/*', 'file:///*'] }, base).errors, []);
});
