// public/account.js in a node:vm context with a fake page: what it sends for the payee account, what it shows when the server refuses, and where it goes after a call went through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, fakeForm, plain, run, settle } from './fixtures/dom.mjs';
import { makeIban } from './fixtures/iban.mjs';

const NAMES = ['iban', 'name', 'street', 'number', 'postal_code', 'town', 'country'];
const VALUES = { iban: makeIban('CH', '00762', '4711').replace(/(.{4})/g, '$1 ').trim(), name: 'Luca Example', street: 'Example_Street', number: '1', postal_code: '3000', town: 'Example_Town', country: 'CH' };

function accountPage({ answer = () => ({ status: 200, json: async () => ({ version: 3, changed: true }) }), removable = true, base = '' } = {}) {
  const { form, document, fields, slots, banner } = fakeForm({ names: NAMES, values: VALUES, dataset: { version: '2', msgStale: 'Changed meanwhile.', msgReload: 'Reload' } });
  // The remove button opens a dialog with a form of its own; only that form's submit sends the call.
  const remove = removable ? element() : null;
  const cancel = element();
  const shown = { open: 0, closed: 0 };
  const dialog = element({ showModal: () => { shown.open += 1; }, close: () => { shown.closed += 1; } });
  const removeForm = removable ? fakeForm({ names: [], dataset: { version: '2', msgStale: 'Changed meanwhile.', msgReload: 'Reload' } }).form : null;
  const byId = document.getElementById;
  const parts = { 'account-form': form, 'account-remove': remove, 'account-remove-dialog': removable ? dialog : null, 'account-remove-form': removeForm, 'account-remove-cancel': cancel };
  document.getElementById = id => (id in parts ? parts[id] : byId(id));
  document.body = { dataset: { base } };
  const sent = [];
  const assigned = [];
  let reloads = 0;
  run(['lib/api.js', 'lib/form.js', 'account.js'], {
    document,
    fetch: async (url, options) => { sent.push([url, JSON.parse(options.body ?? 'null'), options.method]); return answer(url, options); },
    location: { assign: url => assigned.push(url), reload: () => { reloads += 1; } },
    crypto: { randomUUID: () => 'Example_uuid_1' },
  });
  const submit = async () => {
    let prevented = false;
    form.listeners.submit({ preventDefault: () => { prevented = true; } });
    await settle();
    return prevented;
  };
  const confirm = async () => {
    removeForm.listeners.submit({ preventDefault: () => {} });
    await settle();
  };
  return { form, fields, slots, banner, remove, cancel, dialog, shown, removeForm, confirm, sent, assigned, submit, reloads: () => reloads };
}

test('saving sends the version and the seven fields as typed, and goes to the page with the saved notice', async () => {
  const page = accountPage();
  assert.equal(await page.submit(), true, 'the form is not sent the plain way');
  assert.deepEqual(plain(page.sent), [['/api/account', { version: 2, ...VALUES }, 'PUT']]);
  assert.deepEqual(page.assigned, ['/more/account?saved=1']);
});

test('in a household the call and the way on carry its prefix', async () => {
  const page = accountPage({ base: '/h/2' });
  await page.submit();
  assert.deepEqual(page.sent.map(c => c[0]), ['/h/2/api/account']);
  assert.deepEqual(page.assigned, ['/h/2/more/account?saved=1']);
});

test('a refusal goes under its field and keeps the page, and the focus goes to that field', async () => {
  const page = accountPage({ answer: () => ({ status: 400, json: async () => ({ field: 'iban', error: 'This is a QR-IBAN.' }) }) });
  await page.submit();
  assert.equal(page.slots['iban-error'].textContent, 'This is a QR-IBAN.');
  assert.equal(page.slots['iban-error'].hidden, false);
  assert.equal(page.fields.iban.attributes['aria-invalid'], 'true');
  assert.equal(page.fields.iban.focused, true);
  assert.deepEqual(page.assigned, []);
});

test('a version that moved on shows the stale notice with a reload, and sends nothing more', async () => {
  const page = accountPage({ answer: () => ({ status: 409, json: async () => ({ field: 'version', error: 'stale', current: 5 }) }) });
  await page.submit();
  assert.equal(page.banner.textContent.startsWith('Changed meanwhile.'), true);
  assert.equal(page.banner.hidden, false);
  const button = page.banner.children.at(-1);
  assert.equal(button.textContent, 'Reload');
  button.listeners.click();
  assert.equal(page.reloads(), 1);
  assert.equal(page.sent.length, 1);
});

test('a failure of the network or the server is the form\'s own text, not a field error', async () => {
  const page = accountPage({ answer: () => ({ status: 500, json: async () => ({}) }) });
  await page.submit();
  assert.equal(page.banner.hidden, false);
  assert.ok(!NAMES.some(name => page.slots[`${name}-error`].textContent));
});

test('the remove button only asks: the dialog opens, Keep closes it, and nothing is sent before the confirm', async () => {
  const page = accountPage();
  page.remove.listeners.click();
  await settle();
  assert.equal(page.shown.open, 1);
  assert.deepEqual(page.sent, [], 'one tap on the button deletes nothing');
  page.cancel.listeners.click();
  assert.equal(page.shown.closed, 1);
  assert.deepEqual(page.sent, []);
  assert.deepEqual(page.assigned, []);
});

test('confirming sends the version to the remove call and goes to the page with the removed notice, and a stale one shows the notice in the dialog', async () => {
  const page = accountPage({ answer: () => ({ status: 200, json: async () => ({ removed: true, version: 3 }) }) });
  page.remove.listeners.click();
  await page.confirm();
  assert.deepEqual(plain(page.sent), [['/api/account/remove', { version: 2 }, 'POST']]);
  assert.deepEqual(page.assigned, ['/more/account?removed=1']);
  const stale = accountPage({ answer: () => ({ status: 409, json: async () => ({ field: 'version', error: 'stale', current: 5 }) }) });
  stale.remove.listeners.click();
  await stale.confirm();
  const notice = stale.removeForm.querySelector('[data-banner]');
  assert.equal(notice.hidden, false);
  assert.equal(notice.textContent.startsWith('Changed meanwhile.'), true);
  assert.deepEqual(stale.assigned, []);
  const failed = accountPage({ answer: () => ({ status: 500, json: async () => ({}) }) });
  failed.remove.listeners.click();
  await failed.confirm();
  assert.equal(failed.removeForm.querySelector('[data-banner]').hidden, false);
  assert.deepEqual(failed.assigned, []);
});

test('a page with no account has no remove button, and the script still saves', async () => {
  const page = accountPage({ removable: false });
  assert.equal(page.remove, null);
  await page.submit();
  assert.equal(page.sent.length, 1);
});
