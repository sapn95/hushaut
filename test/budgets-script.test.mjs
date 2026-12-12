// public/budgets.js and public/signin-picture.js in a node:vm context with a
// fake document, fetch and location (see people-browser.test.mjs). What these
// check is each script's own logic: what it sends, and what it shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, plain, run, settle } from './fixtures/dom.mjs';
import { fakeForm } from './fixtures/people-dom.mjs';

const CATEGORIES = ['groceries', 'drinks', 'household', 'fixed', 'going_out', 'other'];
const reply = (status, data) => () => ({ status, json: async () => data });

/** A fetch that answers with `answer()` and records what was sent. */
function network(answer) {
  const sent = [];
  return { sent, fetch: async (url, options) => { sent.push({ url, method: options.method, body: JSON.parse(options.body) }); return answer(url); } };
}

/** Submits a form the way the browser does. */
async function submit(form) {
  let prevented = false;
  await form.listeners.submit({ preventDefault: () => { prevented = true; } });
  await settle();
  return prevented;
}

/** The budget form with the six amount fields, each with its version, and the month. */
function budgetsPage({ answer, values = {}, versions = {}, shown = {}, base = '' }) {
  const page = fakeForm({ names: ['month', ...CATEGORIES.map(c => `amount_${c}`)], values: { month: ' 2026-12 ', ...values }, dataset: { categories: CATEGORIES.join(','), msgInvalid: 'Not an amount.' } });
  for (const category of CATEGORIES) {
    page.fields[`amount_${category}`].dataset = { version: String(versions[category] ?? 0) };
    page.fields[`amount_${category}`].defaultValue = shown[category] ?? '';
  }
  const getById = page.document.getElementById;
  const document = { ...page.document, getElementById: id => (id === 'budgets' ? page.form : getById(id)), body: { dataset: { base } } };
  const net = network(answer);
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  run(['lib/api.js', 'lib/form.js', 'lib/money.js', 'budgets.js'], { document, fetch: net.fetch, location });
  return { page, ...net, location };
}

test('budgets.js: sends the changed categories with their amount in Rappen (empty is 0) and their version, and the month, then goes to the saved page', async () => {
  const world = budgetsPage({
    answer: reply(200, { changed: 2 }),
    values: { amount_groceries: '400.50', amount_drinks: " 1'200 ", amount_fixed: '0', amount_other: '' },
    versions: { groceries: 3, drinks: 0 },
  });
  assert.equal(await submit(world.page.form), true, 'the browser\'s own submit is stopped');
  assert.deepEqual(plain(world.sent), [{
    url: '/api/budgets',
    method: 'PUT',
    body: {
      month: '2026-12',
      items: [
        { category: 'groceries', amount: 40050, version: 3 },
        { category: 'drinks', amount: 120000, version: 0 },
      ],
    },
  }]);
  assert.deepEqual(world.location.assigned, ['/budgets?saved=1']);
});

test('budgets.js: a category left as the page showed it is not sent, so a later month cannot undo a change planned for it', async () => {
  const world = budgetsPage({
    answer: reply(200, { changed: 1 }),
    values: { month: '2027-03', amount_groceries: '300', amount_drinks: '400.00', amount_other: '' },
    shown: { drinks: '400.00', fixed: '', other: '' },
    versions: { drinks: 2 },
  });
  await submit(world.page.form);
  assert.deepEqual(plain(world.sent[0].body), { month: '2027-03', items: [{ category: 'groceries', amount: 30000, version: 0 }] });
  const cleared = budgetsPage({ answer: reply(200, { changed: 1 }), values: { amount_drinks: '' }, shown: { drinks: '400.00' }, versions: { drinks: 2 } });
  await submit(cleared.page.form);
  assert.deepEqual(plain(cleared.sent[0].body.items), [{ category: 'drinks', amount: 0, version: 2 }], 'emptying a shown amount is a change');
});

test('budgets.js: with nothing changed no call is made, because the server refuses an empty list', async () => {
  const world = budgetsPage({ answer: reply(200, {}), values: { amount_drinks: '400' }, shown: { drinks: '400' } });
  await submit(world.page.form);
  assert.deepEqual(world.sent, []);
  assert.deepEqual(world.location.assigned, ['/budgets']);
});

test('budgets.js: an amount that cannot be read stops before any call and shows under its field', async () => {
  const world = budgetsPage({ answer: reply(200, {}), values: { amount_fixed: '12,345,6', amount_drinks: '-5' } });
  await submit(world.page.form);
  assert.deepEqual(world.sent, []);
  assert.equal(world.page.slots['amount_drinks-error'].textContent, 'Not an amount.', 'the first unreadable field in the order of the form');
  assert.equal(world.page.fields.amount_drinks.attributes['aria-invalid'], 'true');
  assert.deepEqual(world.location.assigned, []);
});

test('budgets.js: a refusal of a field shows under it, a stale version in the banner with the server\'s text, and the page stays', async () => {
  const field = budgetsPage({ values: { amount_going_out: '5' }, answer: reply(400, { error: 'Enter an amount from 0 to 100,000.', field: 'amount_going_out' }) });
  await submit(field.page.form);
  assert.equal(field.page.slots['amount_going_out-error'].textContent, 'Enter an amount from 0 to 100,000.');
  const stale = budgetsPage({ values: { amount_going_out: '5' }, answer: reply(409, { error: 'Changed elsewhere.', field: 'version', current: 4 }) });
  await submit(stale.page.form);
  assert.equal(stale.page.banner.textContent, 'Changed elsewhere.');
  assert.deepEqual([field.location.assigned, stale.location.assigned], [[], []]);
});

test('budgets.js: under a household the call and the way on carry its prefix once', async () => {
  const world = budgetsPage({ answer: reply(200, { changed: 0 }), values: { amount_other: '5' }, base: '/h/2' });
  await submit(world.page.form);
  assert.equal(world.sent[0].url, '/h/2/api/budgets');
  assert.deepEqual(world.location.assigned, ['/h/2/budgets?saved=1']);
});

/** The switch of the sign-in picture: a form with the checkbox. */
function switchPage({ checked, answer, base = '' }) {
  const page = fakeForm({ names: ['enabled'], dataset: {} });
  page.fields.enabled.checked = checked;
  const getById = page.document.getElementById;
  const document = { ...page.document, getElementById: id => (id === 'signin-picture-form' ? page.form : getById(id)), body: { dataset: { base } } };
  const net = network(answer);
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  run(['lib/api.js', 'lib/form.js', 'signin-picture.js'], { document, fetch: net.fetch, location });
  return { page, ...net, location };
}

test('signin-picture.js: sends the state of the checkbox as a boolean and reloads the profile', async () => {
  for (const checked of [true, false]) {
    const world = switchPage({ checked, answer: reply(200, { enabled: checked }) });
    assert.equal(await submit(world.page.form), true);
    assert.deepEqual(plain(world.sent), [{ url: '/api/picture/signin', method: 'PUT', body: { enabled: checked } }]);
    assert.deepEqual(world.location.assigned, ['/more/profile?saved=1']);
  }
});

test('signin-picture.js: a refusal shows in the banner and the page stays', async () => {
  const world = switchPage({ checked: true, answer: reply(400, { error: 'This cannot be set.', field: 'enabled' }), base: '/h/3' });
  await submit(world.page.form);
  assert.equal(world.sent[0].url, '/h/3/api/picture/signin');
  assert.equal(world.page.slots['enabled-error'].textContent, 'This cannot be set.');
  assert.deepEqual(world.location.assigned, []);
});

test('signin-picture.js: the upload button moves the focus to the file field instead of only scrolling, and a page without them is left alone', () => {
  const button = element();
  const file = element();
  file.focus = () => { file.focused = true; };
  const form = fakeForm({ names: ['enabled'], dataset: {} });
  const ids = { 'signin-upload': button, 'picture-file': file, 'signin-picture-form': form.form };
  const document = { ...form.document, getElementById: id => ids[id] ?? form.document.getElementById(id), body: { dataset: { base: '' } } };
  run(['lib/api.js', 'lib/form.js', 'signin-picture.js'], { document, fetch: async () => ({}), location: { assign() {} } });
  let prevented = false;
  button.listeners.click({ preventDefault() { prevented = true; } });
  assert.deepEqual([prevented, file.focused], [true, true]);
  // The field is missing (another page): the link keeps its own behaviour.
  delete ids['picture-file'];
  prevented = false;
  button.listeners.click({ preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
});
