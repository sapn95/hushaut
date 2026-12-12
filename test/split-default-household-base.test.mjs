// The standard split page keeps to its household: the links of the page carry /h/<id>, and the save goes to the API under it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { element, fakeForm, plain, run, settle } from './fixtures/dom.mjs';

test('the page of the standard split links only inside its household, with two people and with one', () => withHome(async ({ call, members }) => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'en' });
  const alone = (await call('/more/split')).body;
  assert.match(alone, /class="back" href="\/h\/1\/more"/);
  assert.match(alone, /class="banner-action" href="\/h\/1\/more\/admin"/, 'the banner action');
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'de' });
  const html = (await call('/more/split')).body;
  assert.match(html, /class="back" href="\/h\/1\/more"/);
  const links = [...html.matchAll(/<a [^>]*href="(\/[^"]*)"/g)].map(m => m[1]);
  assert.ok(links.length > 0);
  assert.deepEqual(links.filter(href => !href.startsWith('/h/1/')), [], 'no link leaves the household');
}));

test('saving the standard split under /h/<id>/ calls the API of that household', async () => {
  const names = ['percent_1', 'percent_2'];
  const page = fakeForm({ names, values: { percent_1: '60', percent_2: '40' }, dataset: { version: '0', mode: 'percent', members: '1,2', msgSaved: 'Saved.' } });
  const extra = { 'mode-equal': element(), 'mode-percent': element(), 'split-percent': element(), 'split-sum': element({ dataset: { text: '{sum}' } }) };
  const sent = [];
  run(['lib/api.js', 'lib/form.js', 'split-default.js'], {
    document: { body: { dataset: { base: '/h/17' } }, getElementById: id => (id === 'split-default' ? page.form : (page.fields[id] ?? extra[id] ?? null)), createElement: page.document.createElement },
    fetch: async (url, options) => { sent.push([url, options]); return { status: 200, headers: { get: () => 'application/json' }, json: async () => ({ version: 1 }), text: async () => '{"version":1}' }; },
    location: { assign() {} },
  });
  await page.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(plain(sent.map(([url, options]) => [url, options.method])), [['/h/17/api/split-default', 'PUT']]);
});
