// The scripts of the people pages (public/people.js, welcome.js, members.js,
// profile.js, start.js), run in a node:vm context with a fake document, fetch
// and location, the way browser.test.mjs runs the welcome script of 0.1.1.
// What these tests check is each script's own logic: what it sends, what it
// shows for each answer, and where it goes afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plain, run, settle } from './fixtures/dom.mjs';
import { control, dialog, fakeDocument, fakeForm, withSelectors } from './fixtures/people-dom.mjs';
import { proposeShort } from '../public/people.js';

const reply = (status, data) => () => ({ status, json: async () => { if (data === undefined) throw new SyntaxError('not json'); return data; } });

/** A fetch that answers with `answer()` and records what was sent. */
function network(answer) {
  const sent = [];
  return { sent, fetch: async (url, options) => { sent.push({ url, method: options.method, body: options.body === undefined ? undefined : JSON.parse(options.body) }); return answer(url); } };
}

/** `location` that records where the page was sent. */
const where = () => ({ assigned: [], assign(url) { this.assigned.push(url); } });

/** Runs `names` of public/ with the fake world, and lets the script's top level finish. */
function load(names, world) {
  return run(['lib/api.js', 'lib/form.js', 'lib/money.js', 'people.js', ...names], world);
}

/** Submits a form the way the browser does: the listener runs with an event that can be stopped. */
async function submit(form) {
  let prevented = false;
  await form.listeners.submit({ preventDefault: () => { prevented = true; } });
  await settle();
  return prevented;
}

// ---- people.js ---------------------------------------------------------------

test('proposeShort: the first letter and the next free one, upper case, three letters when every pair is taken, nothing when there is no way', () => {
  assert.equal(proposeShort('Mara'), 'MA');
  assert.equal(proposeShort('luca'), 'LU');
  assert.equal(proposeShort('Luisa', ['LU']), 'LI');
  assert.equal(proposeShort('Luisa', ['lu', 'li', 'ls', 'la']), 'LUI', 'a taken code is taken in any case, and then three letters');
  assert.equal(proposeShort('Ana', ['AN', 'AA']), 'ANA');
  assert.equal(proposeShort('Éva'), 'ÉV');
  assert.equal(proposeShort('Jo-Ann'), 'JO');
  assert.equal(proposeShort('  mara  '), 'MA');
  assert.equal(proposeShort('A'), '', 'one letter is not enough');
  assert.equal(proposeShort('1 2 3'), '', 'digits are no letters');
  // The server takes Latin letters only, so a proposal never has another script.
  assert.equal(proposeShort('\u0418\u0432\u0430\u043d'), '', 'Cyrillic has no Latin letter');
  assert.equal(proposeShort('\u0418van'), 'VA', 'the Cyrillic letter is skipped, not the whole name');
  assert.equal(proposeShort('Lu\u4e2dna'), 'LU', 'a Han character is skipped');
  assert.equal(proposeShort(''), '');
  assert.equal(proposeShort('Al', ['AL']), '', 'two letters, taken: nothing to propose');
  assert.equal(proposeShort(undefined), 'UN', 'a value that is no text is read as text, not a crash');
});

test('autoShort proposes while the person types the name, stops once they typed a code themselves, and starts again when they empty it', () => {
  const name = control({ value: '' });
  const short = control({ value: '', dataset: { taken: 'LU,MA' } });
  const { context } = load([], { document: fakeDocument() });
  context.autoShort(name, short);
  const type = (field, value) => { field.value = value; field.listeners.input(); };
  type(name, 'Mia');
  assert.equal(short.value, 'MI');
  type(name, 'Mara');
  assert.equal(short.value, 'MR', 'MA is in use');
  type(short, 'XY');
  type(name, 'Noah');
  assert.equal(short.value, 'XY', 'their own code stays');
  type(short, '');
  type(name, 'Noah');
  assert.equal(short.value, 'NO', 'emptied: the proposal is back');
});

test('wireDialogs opens the dialog a button names and closes the one a cancel button names, and a browser without dialogs gets the open attribute', () => {
  const real = dialog();
  const old = control({ showModal: undefined, close: undefined });
  const open = control({ dataset: { open: 'a' } });
  const close = control({ dataset: { close: 'a' } });
  const openOld = control({ dataset: { open: 'b' } });
  const closeOld = control({ dataset: { close: 'b' } });
  const missing = control({ dataset: { open: 'nothing' } });
  const document = fakeDocument({
    ids: { a: real, b: old },
    lists: { '[data-open]': [open, openOld, missing], '[data-close]': [close, closeOld] },
  });
  const { context } = load([], { document });
  context.wireDialogs();
  open.click();
  assert.equal(real.open, true);
  close.click();
  assert.equal(real.open, false);
  openOld.click();
  assert.equal(old.attributes.open, '', 'open attribute');
  closeOld.click();
  assert.equal('open' in old.attributes, false);
  missing.click();
  closeOld.click();
});

// ---- welcome.js ------------------------------------------------------------------

/** The claim form of the welcome page: a list of two buttons, a confirm panel and a back button for each. */
function claimPage({ answer }) {
  const page = fakeForm({ names: [], dataset: {} });
  const list = control();
  const picks = [1, 2].map(id => control({ dataset: { pick: String(id) } }));
  const questions = { 1: control(), 2: control() };
  const panels = [1, 2].map(id => control({ hidden: true, dataset: { confirm: String(id) } }));
  const backs = [1, 2].map(() => control());
  withSelectors(page.form, {
    '[data-picks]': list,
    '[data-pick]': picks,
    '[data-confirm]': panels,
    '[data-back]': backs,
    '[data-confirm="1"] .claim-question': questions[1],
    '[data-confirm="2"] .claim-question': questions[2],
    '[data-pick="1"]': picks[0],
    '[data-pick="2"]': picks[1],
  });
  const net = network(answer);
  const location = where();
  const document = { ...page.document, getElementById: id => (id === 'claim' ? page.form : null) };
  const calls = load(['welcome.js'], { document, fetch: net.fetch, location });
  return { ...page, ...net, list, picks, panels, backs, questions, location, calls, fire: () => submit(page.form) };
}

test('welcome.js: a click on "I am Mara" shows that member\'s question and hides the list, and "no, go back" shows the list again', () => {
  const page = claimPage({ answer: reply(200, {}) });
  assert.equal(page.calls.registered, 1);
  page.picks[1].click();
  assert.equal(page.list.hidden, true);
  assert.deepEqual(page.panels.map(p => p.hidden), [true, false]);
  assert.equal(page.form.dataset.member, '2');
  assert.equal(page.questions[2].focused, 1, 'the focus goes to the question');
  page.backs[1].click();
  assert.equal(page.list.hidden, false);
  assert.deepEqual(page.panels.map(p => p.hidden), [true, true]);
  assert.equal(page.form.dataset.member, '');
  assert.equal(page.picks[1].focused, 1, 'and back to the button');
  page.picks[0].click();
  assert.deepEqual(page.panels.map(p => p.hidden), [false, true], 'another member');
  assert.equal(page.form.dataset.member, '1');
});

test('welcome.js: "yes, I am Mara" sends the member, and the home page follows on 200 and on 409 for the address', async () => {
  for (const [status, data] of [[200, { name: 'Mara', short: 'MA' }], [409, { error: 'x', field: 'email' }]]) {
    const page = claimPage({ answer: reply(status, data) });
    page.picks[1].click();
    assert.equal(await page.fire(), true, 'the browser\'s own submit is stopped');
    assert.deepEqual(plain(page.sent), [{ url: '/api/members/claim', method: 'POST', body: { member: 2 } }]);
    assert.deepEqual(page.location.assigned, ['/'], String(status));
    assert.equal(page.submit.disabled, false);
  }
});

test('welcome.js: a member who is gone shows the server\'s text and stays; the ended session and a lost network show their own', async () => {
  const gone = claimPage({ answer: reply(404, { error: 'This does not exist, or not any more. Reload the page.' }) });
  gone.picks[0].click();
  await gone.fire();
  assert.equal(gone.banner.textContent, 'This does not exist, or not any more. Reload the page.');
  assert.deepEqual(gone.location.assigned, []);
  const expired = claimPage({ answer: reply(401, {}) });
  expired.picks[0].click();
  await expired.fire();
  assert.equal(expired.banner.textContent, 'Session expired.');
  const offline = claimPage({ answer: () => { throw new TypeError('network'); } });
  offline.picks[0].click();
  await offline.fire();
  assert.equal(offline.banner.textContent, 'No connection.');
  const other = claimPage({ answer: reply(409, { error: 'No.', field: 'member' }) });
  other.picks[0].click();
  await other.fire();
  assert.deepEqual(other.location.assigned, [], 'a 409 for something else is not a success');
  assert.equal(other.banner.textContent, 'No.');
});

test('welcome.js: a submit with nobody chosen sends nothing', async () => {
  const page = claimPage({ answer: reply(200, {}) });
  await page.fire();
  assert.deepEqual(page.sent, []);
  page.picks[0].click();
  page.backs[0].click();
  await page.fire();
  assert.deepEqual(page.sent, [], 'and not after going back either');
});

test('welcome.js: the "I am new" form proposes a short code from the name, avoiding the ones in use', () => {
  const page = fakeForm({ names: ['name', 'short', 'language'], values: {} });
  page.fields.short.dataset.taken = 'MA';
  load(['welcome.js'], { document: page.document, fetch: async () => reply(201, {})(), location: where() });
  page.fields.name.value = 'Mara';
  page.fields.name.listeners.input();
  assert.equal(page.fields.short.value, 'MR');
});

// ---- members.js ------------------------------------------------------------------

function membersPage({ answer }) {
  const add = fakeForm({ names: ['name', 'short', 'language'], values: { name: 'Noah', short: 'no', language: 'de' } });
  const removeForm = fakeForm({ names: [], dataset: { remove: '3' } });
  const real = dialog();
  const openButton = control({ dataset: { open: 'remove-3' } });
  const closeButton = control({ dataset: { close: 'remove-3' } });
  const document = fakeDocument({
    ids: { add: add.form, 'remove-3': real },
    lists: { '[data-open]': [openButton], '[data-close]': [closeButton], 'form[data-remove]': [removeForm.form] },
  });
  const net = network(answer);
  const location = where();
  load(['members.js'], { document: { ...document, getElementById: id => document.getElementById(id) ?? add.document.getElementById(id) }, fetch: net.fetch, location });
  return { add, removeForm, real, openButton, closeButton, ...net, location };
}

test('members.js: adding sends the three fields and reloads the list on 201, and puts the store\'s text under the field it names otherwise', async () => {
  const ok = membersPage({ answer: reply(201, { id: 3 }) });
  assert.equal(await submit(ok.add.form), true);
  assert.deepEqual(plain(ok.sent), [{ url: '/api/members/add', method: 'POST', body: { name: 'Noah', short: 'no', language: 'de' } }]);
  assert.deepEqual(ok.location.assigned, ['/more/members']);

  const taken = membersPage({ answer: reply(409, { error: 'This short code is already taken.', field: 'short' }) });
  await submit(taken.add.form);
  assert.equal(taken.add.slots['short-error'].textContent, 'This short code is already taken.');
  assert.equal(taken.add.fields.short.attributes['aria-invalid'], 'true');
  assert.deepEqual(taken.location.assigned, []);

  const server = membersPage({ answer: reply(500, {}) });
  await submit(server.add.form);
  assert.equal(server.add.banner.textContent, 'Server error.');
});

test('members.js: the Remove button opens its dialog, the cancel button closes it, and confirming removes the person and reloads', async () => {
  const page = membersPage({ answer: reply(200, { id: 3 }) });
  page.openButton.click();
  assert.equal(page.real.open, true);
  page.closeButton.click();
  assert.equal(page.real.open, false);
  assert.equal(await submit(page.removeForm.form), true);
  assert.deepEqual(plain(page.sent), [{ url: '/api/members/3/remove', method: 'POST', body: {} }]);
  assert.deepEqual(page.location.assigned, ['/more/members']);
});

test('members.js: the store\'s refusal of a removal is shown in the dialog, and nothing reloads', async () => {
  const page = membersPage({ answer: reply(409, { error: 'This person appears in bookings or in the start balance and cannot be removed.', field: 'member' }) });
  await submit(page.removeForm.form);
  assert.equal(page.removeForm.banner.textContent, 'This person appears in bookings or in the start balance and cannot be removed.');
  assert.equal(page.removeForm.banner.hidden, false);
  assert.deepEqual(page.location.assigned, []);
  assert.equal(page.removeForm.submit.disabled, false, 'the button is free again');
});

test('members.js: an id in the form that is not a whole number is never sent', async () => {
  for (const bad of ['', '0', '3/../x', '3x', '-1', '01']) {
    const page = membersPage({ answer: reply(200, {}) });
    page.removeForm.form.dataset.remove = bad;
    await submit(page.removeForm.form);
    assert.deepEqual(page.sent, [], JSON.stringify(bad));
  }
});

// ---- profile.js ------------------------------------------------------------------

function profilePage({ answer, version = '4' }) {
  const form = fakeForm({ names: ['name', 'short', 'language'], values: { name: 'Luca', short: 'lu', language: 'en' }, dataset: { version, msgStale: 'Changed elsewhere.' } });
  const detach = fakeForm({ names: [] });
  const real = dialog();
  const open = control({ dataset: { open: 'detach' } });
  const base = form.document.getElementById;
  const document = {
    ...form.document,
    getElementById: id => ({ profile: form.form, 'detach-form': detach.form, detach: real })[id] ?? base(id),
    querySelectorAll: selector => (selector === '[data-open]' ? [open] : []),
  };
  const net = network(answer);
  const location = where();
  load(['profile.js'], { document, fetch: net.fetch, location });
  return { form, detach, real, open, ...net, location };
}

test('profile.js: saving sends the three fields and the version as a number, and shows the saved page on 200', async () => {
  const page = profilePage({ answer: reply(200, { version: 5 }) });
  assert.equal(await submit(page.form.form), true);
  assert.deepEqual(plain(page.sent), [{ url: '/api/members/me', method: 'PUT', body: { name: 'Luca', short: 'lu', language: 'en', version: 4 } }]);
  assert.deepEqual(page.location.assigned, ['/more/profile?saved=1']);
});

test('profile.js: a stale version shows the page\'s own text with a reload link, a field error goes under its field, a server error shows its text', async () => {
  const stale = profilePage({ answer: reply(409, { error: 'x', field: 'version', current: 6 }) });
  await submit(stale.form.form);
  assert.equal(stale.form.banner.textContent, 'Changed elsewhere.');
  assert.equal(stale.form.banner.children[1].textContent, 'Reload');
  assert.equal(stale.form.banner.children[1].href, '');
  assert.deepEqual(stale.location.assigned, []);

  const taken = profilePage({ answer: reply(409, { error: 'This short code is already taken.', field: 'short' }) });
  await submit(taken.form.form);
  assert.equal(taken.form.slots['short-error'].textContent, 'This short code is already taken.');

  const gone = profilePage({ answer: reply(0, null) });
  await submit(gone.form.form);
  assert.equal(gone.form.banner.hidden, false);
});

test('profile.js: "this is not me" opens the dialog, and confirming detaches and leads to the welcome page', async () => {
  const page = profilePage({ answer: reply(200, {}) });
  page.open.click();
  assert.equal(page.real.open, true);
  assert.equal(await submit(page.detach.form), true);
  assert.deepEqual(plain(page.sent), [{ url: '/api/members/detach', method: 'POST', body: {} }]);
  assert.deepEqual(page.location.assigned, ['/welcome']);
});

test('profile.js: a detach that fails shows why and stays on the page', async () => {
  const page = profilePage({ answer: reply(500, {}) });
  await submit(page.detach.form);
  assert.equal(page.detach.banner.textContent, 'Server error.');
  assert.deepEqual(page.location.assigned, []);
});

// ---- start.js --------------------------------------------------------------------

/** The start form, as `two` (amount and who owes), `many` (an amount each) or `none`. */
function startPage({ mode, answer, values = {}, members = '1,2' }) {
  const ids = members ? members.split(',') : [];
  const names = ['start_month', ...(mode === 'two' ? ['amount', 'debtor'] : []), ...(mode === 'many' ? ids.map(id => `balance_${id}`) : []), ...(mode === 'many' ? ['balances'] : [])];
  const page = fakeForm({ names, values: { start_month: '2026-12', amount: '', debtor: '2', ...values }, dataset: { mode, members, msgSaved: 'Saved.', msgInvalid: 'Enter an amount, for example 84.20.' } });
  // The test fake of a form finds fields by letters only; a balance field has a number in its name.
  withSelectors(page.form, Object.fromEntries(ids.map(id => [`[name="balance_${id}"]`, page.fields[`balance_${id}`]])));
  const sum = control({ textContent: '0.00' });
  const base = page.document.getElementById;
  const document = { ...page.document, getElementById: id => ({ start: page.form, 'start-sum': mode === 'many' ? sum : null })[id] ?? base(id) };
  const net = network(answer);
  load(['start.js'], { document, fetch: net.fetch, location: where() });
  return { ...page, ...net, sum, fire: () => submit(page.form) };
}

test('start.js, two members: the amount and the person who owes become two balances that add up to zero', async () => {
  const page = startPage({ mode: 'two', answer: reply(200, {}), values: { amount: '84,20', debtor: '2' } });
  assert.equal(await page.fire(), true);
  assert.deepEqual(plain(page.sent), [{ url: '/api/start', method: 'PUT', body: { start_month: '2026-12', balances: { 1: 8420, 2: -8420 } } }]);
  assert.equal(page.banner.textContent, 'Saved.');
  assert.equal(page.banner.className, 'banner banner-info');
  const other = startPage({ mode: 'two', answer: reply(200, {}), values: { amount: "1'234.55", debtor: '1' } });
  await other.fire();
  assert.deepEqual(plain(other.sent[0].body.balances), { 1: -123455, 2: 123455 });
});

test('start.js, two members: an empty amount is zero, an amount that cannot be read stops before the server and names its field', async () => {
  const empty = startPage({ mode: 'two', answer: reply(200, {}), values: { amount: '  ' } });
  await empty.fire();
  assert.deepEqual(plain(empty.sent[0].body.balances), { 1: 0, 2: 0 });
  for (const text of ['abc', '-5', '+5', '1.234', '12.345', '100000.01', '5 CHF']) {
    const page = startPage({ mode: 'two', answer: reply(200, {}), values: { amount: text } });
    await page.fire();
    assert.deepEqual(page.sent, [], text);
    assert.equal(page.slots['amount-error'].textContent, 'Enter an amount, for example 84.20.', text);
    assert.equal(page.fields.amount.attributes['aria-invalid'], 'true');
  }
});

test('start.js, two members: the server\'s refusal of the balance is shown under the amount, and one of the month under the month', async () => {
  const sum = startPage({ mode: 'two', answer: reply(400, { error: 'The amounts must add up to 0.', field: 'balances' }), values: { amount: '5' } });
  await sum.fire();
  assert.equal(sum.slots['amount-error'].textContent, 'The amounts must add up to 0.');
  const month = startPage({ mode: 'two', answer: reply(409, { error: 'A month has been closed already.', field: 'start_month' }), values: { amount: '5' } });
  await month.fire();
  assert.equal(month.slots['start_month-error'].textContent, 'A month has been closed already.');
  assert.equal(month.banner.hidden, true);
});

test('start.js, more than two members: signed amounts per member, in whole Rappen, and the sum is shown while typing', async () => {
  const page = startPage({ mode: 'many', answer: reply(200, {}), members: '1,2,5', values: { balance_1: '10', balance_2: '-4.00', balance_5: '−6.50' } });
  assert.equal(page.sum.textContent, '\u22120.50', 'shown from the start, with the minus sign U+2212 read as a minus');
  page.fields.balance_5.value = '-6';
  page.fields.balance_5.listeners.input();
  assert.equal(page.sum.textContent, '0.00');
  page.fields.balance_2.value = 'x';
  page.fields.balance_2.listeners.input();
  assert.equal(page.sum.textContent, '?', 'an amount that cannot be read shows no sum');
  page.fields.balance_2.value = '+ -4';
  assert.equal(await page.fire(), true);
  assert.deepEqual(page.sent, [], 'a field that cannot be read stops the send');
  page.fields.balance_2.value = '-4';
  await page.fire();
  assert.deepEqual(plain(page.sent), [{ url: '/api/start', method: 'PUT', body: { start_month: '2026-12', balances: { 1: 1000, 2: -400, 5: -600 } } }]);
});

test('start.js, more than two members: the sum error goes under the balances, an empty field is zero', async () => {
  const page = startPage({ mode: 'many', answer: reply(400, { error: 'The amounts must add up to 0.', field: 'balances' }), members: '1,2,3', values: { balance_1: '5', balance_2: '', balance_3: '' } });
  await page.fire();
  assert.deepEqual(plain(page.sent[0].body.balances), { 1: 500, 2: 0, 3: 0 });
  assert.equal(page.slots['balances-error'].textContent, 'The amounts must add up to 0.');
});

test('start.js, one member: only the month is sent, with no balance', async () => {
  const page = startPage({ mode: 'none', answer: reply(200, {}), members: '' , values: { start_month: ' 2026-11 ' } });
  await page.fire();
  assert.deepEqual(plain(page.sent), [{ url: '/api/start', method: 'PUT', body: { start_month: '2026-11', balances: {} } }]);
});

test('start.js: no network and no answer show the form\'s own texts, and the ended session its notice', async () => {
  const offline = startPage({ mode: 'none', answer: () => { throw new TypeError('network'); }, members: '' });
  await offline.fire();
  assert.equal(offline.banner.textContent, 'No connection.');
  const expired = startPage({ mode: 'none', answer: reply(401, {}), members: '' });
  await expired.fire();
  assert.equal(expired.banner.textContent, 'Session expired.');
  assert.equal(expired.banner.children[1].textContent, 'Reload');
});
