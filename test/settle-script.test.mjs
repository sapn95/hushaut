// public/settle.js in a node:vm context with a fake page: what it sends, what
// it shows, and when it goes to another page. No browser is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, plain, run, settle } from './fixtures/dom.mjs';

/**
 * The statement page's elements as the server writes them: the dialog with
 * its form, the list with its banner, the buttons that carry data, and the
 * copy status. `buttons` are the elements the script finds by selector.
 */
function statementPage({ answer = () => ({ status: 200, json: async () => ({}) }), undo = false, clipboard, base = '', rootData = {} } = {}) {
  const names = ['from_member', 'to_member', 'amount', 'day', 'way'];
  const controls = Object.fromEntries(names.map(name => [name, element({ id: name, value: '' })]));
  const slots = Object.fromEntries(names.map(name => [`${name}-error`, element({ hidden: true })]));
  const wayButtons = ['twint', 'bank', 'cash'].map(way => element({ dataset: { way } }));
  const formBanner = element({ hidden: true });
  const listBanner = element({ hidden: true });
  const submit = element();
  const form = element({
    dataset: { today: '2026-12-05', msgNetwork: 'No connection.', msgTimeout: 'No answer.', msgServer: 'Server error.', msgExpired: 'Session expired.', msgReload: 'Reload', msgAmount: 'Cannot read this amount.', msgAnyway: 'Save anyway' },
    querySelector: selector => {
      const named = /^\[name="([a-z_]+)"\]$/.exec(selector);
      if (named) return controls[named[1]] ?? null;
      return selector === '[data-banner]' ? formBanner : null;
    },
    querySelectorAll: selector => {
      if (selector === '[data-way]') return wayButtons;
      if (selector === 'button[type="submit"]') return [submit];
      if (selector === '[aria-invalid="true"]') return Object.values(controls).filter(c => c.attributes['aria-invalid'] === 'true');
      if (selector === '.field-error') return Object.values(slots);
      if (selector === '[data-banner]') return [formBanner];
      return [];
    },
  });
  const list = element({
    dataset: { msgNetwork: 'No connection.', msgTimeout: 'No answer.', msgServer: 'Server error.', msgExpired: 'Session expired.', msgReload: 'Reload' },
    querySelector: selector => (selector === '[data-banner]' ? listBanner : null),
    querySelectorAll: selector => (selector === '[data-banner]' ? [listBanner] : []),
  });
  const dialog = element({
    dataset: { titleNew: 'Record settlement', titleEdit: 'Edit settlement' },
    opened: false,
    showModal() { this.opened = true; },
    close() { this.opened = false; },
  });
  const title = element();
  const status = element({ className: 'sr-only' });
  const root = element({ dataset: { msgCopied: 'Amount copied', msgCopyFailed: 'Cannot copy', ...rootData } });
  const cancel = element();
  const restore = element();
  const undoBox = undo ? element({ dataset: { id: '9', version: '4' } }) : null;
  const record = element({ dataset: { from: '2', to: '1', amount: '8420' } });
  const open = element({ dataset: {} });
  const edit = element({ dataset: { id: '5', version: '3', from: '2', to: '1', amount: '123455', day: '2026-12-03', way: 'cash' } });
  const remove = element({ dataset: { id: '5', version: '3' } });
  const copy = element({ dataset: { amount: '123450' }, textContent: 'Copy amount' });
  const byId = { 'settle-root': root, 'settle-dialog': dialog, 'settle-form': form, 'settle-list': list, 'settle-title': title, 'copy-status': status, 'settle-cancel': cancel, 'undo-restore': undoBox ? restore : null, undo: undoBox, ...slots };
  const groups = { '[data-record]': [record, open], '[data-edit]': [edit], '[data-remove]': [remove], '[data-copy]': [copy] };
  const document = {
    body: { dataset: { base } },
    getElementById: id => byId[id] ?? null,
    querySelectorAll: selector => groups[selector] ?? [],
    createElement: tag => element({ tag, href: '', textContent: '' }),
  };

  const sent = [];
  const assigned = [];
  const timers = [];
  let reloads = 0;
  let uuid = 0;
  const calls = run(['lib/api.js', 'lib/form.js', 'lib/money.js', 'settle.js'], {
    document,
    fetch: async (url, options) => { sent.push([url, JSON.parse(options.body ?? 'null'), options.method]); return answer(url, options); },
    location: { assign: url => assigned.push(url), reload: () => { reloads += 1; } },
    navigator: { clipboard },
    crypto: { randomUUID: () => `Example_uuid_${(uuid += 1)}` },
    setTimeout: (fn, ms) => timers.push([fn, ms]),
  });
  const submitForm = async () => {
    let prevented = false;
    form.listeners.submit({ preventDefault: () => { prevented = true; } });
    await settle();
    return prevented;
  };
  return { calls, controls, slots, wayButtons, form, formBanner, list, listBanner, dialog, title, status, cancel, restore, record, open, edit, remove, copy, sent, assigned, timers, reloads: () => reloads, submitForm, submit, button: { record, open, edit, remove, copy } };
}

const created = () => ({ status: 201, json: async () => ({ id: 1 }) });
const refused = (status, body) => () => ({ status, json: async () => body });
const click = async element => { element.listeners.click(); await settle(); };

test('a button with an open transfer opens the dialog with the people, the amount, today and TWINT', async () => {
  const page = statementPage();
  await click(page.record);
  assert.equal(page.dialog.opened, true);
  assert.equal(page.title.textContent, 'Record settlement');
  assert.deepEqual([page.controls.from_member.value, page.controls.to_member.value, page.controls.amount.value, page.controls.day.value, page.controls.way.value], ['2', '1', '84.20', '2026-12-05', 'twint']);
  assert.deepEqual(page.wayButtons.map(b => b.attributes['aria-pressed']), ['true', 'false', 'false']);
});

test('the page that the QR bill links to opens the dialog at once with that payment, paid by bank, and a page without the flag stays shut', async () => {
  const page = statementPage({ rootData: { openFrom: '2', openTo: '1', openAmount: '2290' } });
  assert.equal(page.dialog.opened, true);
  assert.deepEqual([page.controls.from_member.value, page.controls.to_member.value, page.controls.amount.value, page.controls.day.value, page.controls.way.value], ['2', '1', '22.90', '2026-12-05', 'bank']);
  assert.deepEqual(page.wayButtons.map(b => b.attributes['aria-pressed']), ['false', 'true', 'false']);
  assert.equal(statementPage().dialog.opened, false);
});

test('the main button at balance zero proposes nothing, so the dialog asks who paid whom', async () => {
  const page = statementPage();
  await click(page.record);
  await click(page.open);
  assert.deepEqual([page.controls.from_member.value, page.controls.to_member.value, page.controls.amount.value], ['', '', '']);
  await page.submitForm();
  assert.equal(page.sent.length, 0, 'an amount that is not there is not sent');
  page.controls.amount.value = '10';
  await page.submitForm();
  assert.deepEqual(plain(page.sent[0][1]), { client_id: 'Example_uuid_1', from_member: null, to_member: null, amount: 1000, day: '2026-12-05', way: 'twint' }, 'both sides are sent, and empty ones as null for the server to refuse');
});

test('in a household the call and the way back carry its prefix', async () => {
  const page = statementPage({ answer: created, base: '/h/2' });
  await click(page.record);
  await page.submitForm();
  assert.deepEqual(page.sent.map(c => c[0]), ['/h/2/api/settlements']);
  assert.deepEqual(page.assigned, ['/h/2/settle?saved=1']);
});

test('a payment stored on another day than the entered one goes to the statement with the entered month, and an equal day does not', async () => {
  const moved = statementPage({ answer: () => ({ status: 201, json: async () => ({ id: 1, day: '2026-12-01' }) }) });
  await click(moved.record);
  moved.controls.day.value = '2026-11-20';
  await moved.submitForm();
  assert.deepEqual(moved.assigned, ['/settle?saved=1&closed=2026-11']);
  const same = statementPage({ answer: () => ({ status: 201, json: async () => ({ id: 1, day: '2026-12-05' }) }) });
  await click(same.record);
  await same.submitForm();
  assert.deepEqual(same.assigned, ['/settle?saved=1']);
});

test('the form always sends from, to, amount in whole Rappen, day and way, with a client id, and goes to the statement on 201', async () => {
  const page = statementPage({ answer: created });
  await click(page.record);
  assert.equal(await page.submitForm(), true, 'the browser\'s own submit is stopped');
  assert.deepEqual(plain(page.sent), [['/api/settlements', { client_id: 'Example_uuid_1', from_member: 2, to_member: 1, amount: 8420, day: '2026-12-05', way: 'twint' }, 'POST']]);
  assert.deepEqual(page.assigned, ['/settle?saved=1']);
  assert.equal(page.submit.disabled, false, 'the button is free again');
});

test('the amount is read like the amount field of an expense: comma, apostrophe, spaces; and what cannot be read is not sent', async () => {
  const page = statementPage({ answer: created });
  await click(page.record);
  for (const [text, rappen] of [['84,2', 8420], ["1'234.55", 123455], ['1.234,55', 123455], ['0.05', 5]]) {
    page.controls.amount.value = text;
    await page.submitForm();
    assert.equal(page.sent.at(-1)[1].amount, rappen, text);
  }
  const count = page.sent.length;
  for (const text of ['', 'abc', '-5', '1.234', '1,5,5', '12.345', '10000000']) {
    page.controls.amount.value = text;
    await page.submitForm();
    assert.equal(page.sent.length, count, `${JSON.stringify(text)} is not sent`);
    assert.equal(page.slots['amount-error'].textContent, 'Cannot read this amount.');
    assert.equal(page.slots['amount-error'].hidden, false);
    assert.equal(page.controls.amount.attributes['aria-invalid'], 'true');
  }
});

test('the way buttons set the pressed one and the field that is sent', async () => {
  const page = statementPage({ answer: created });
  await click(page.record);
  page.wayButtons[2].listeners.click();
  assert.deepEqual(page.wayButtons.map(b => b.attributes['aria-pressed']), ['false', 'false', 'true']);
  await page.submitForm();
  assert.equal(page.sent[0][1].way, 'cash');
  page.wayButtons[1].listeners.click();
  assert.equal(page.controls.way.value, 'bank');
});

test('a second try after a lost answer reuses the client id, the next entry gets a new one', async () => {
  let answer = refused(0, null);
  const page = statementPage({ answer: () => answer() });
  await click(page.record);
  await page.submitForm();
  assert.match(page.formBanner.textContent, /No connection\./);
  answer = created;
  await page.submitForm();
  assert.equal(page.sent[0][1].client_id, page.sent[1][1].client_id, 'the same id, so the server books once');
  await click(page.record);
  await page.submitForm();
  assert.notEqual(page.sent[2][1].client_id, page.sent[1][1].client_id);
  const closed = statementPage({ answer: refused(0, null) });
  await click(closed.record);
  await closed.submitForm();
  await click(closed.record);
  await closed.submitForm();
  assert.notEqual(closed.sent[0][1].client_id, closed.sent[1][1].client_id, 'opening the dialog again starts a new entry, so an abandoned try cannot swallow it');
});

test('a timeout says it is not sure whether it was saved, and the server error and the ended session have their texts', async () => {
  const timeout = statementPage({ answer: () => { throw new Error('x'); } });
  await click(timeout.record);
  await timeout.submitForm();
  assert.equal(timeout.formBanner.textContent, 'No connection.');
  const server = statementPage({ answer: refused(500, { error: 'ignored' }) });
  await click(server.record);
  await server.submitForm();
  assert.equal(server.formBanner.textContent, 'Server error.');
  assert.equal(server.dialog.opened, true, 'the dialog stays open, so nothing typed is lost');
  const expired = statementPage({ answer: refused(401, null) });
  await click(expired.record);
  await expired.submitForm();
  assert.equal(expired.formBanner.textContent, 'Session expired.');
  assert.equal(expired.formBanner.children[1].textContent, 'Reload');
  assert.equal(expired.formBanner.children[1].href, '', 'an empty address loads the page again, which goes to the sign-in');
  assert.deepEqual(expired.assigned, []);
});

test('an answer that does not come in time says it is unclear whether it was saved, and the entry can be sent again with the same id', async () => {
  const page = statementPage({ answer: (_url, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  await click(page.record);
  await page.submitForm();
  assert.equal(page.timers.length, 1, 'the call set its time limit');
  assert.equal(page.timers[0][1], 15000);
  page.timers[0][0]();
  await settle();
  assert.equal(page.formBanner.textContent, 'No answer.');
  assert.equal(page.submit.disabled, false);
  assert.equal(page.dialog.opened, true);
});

test('a refused field is shown under that field, and a refusal without one in the banner', async () => {
  const page = statementPage({ answer: refused(400, { error: 'Choose who paid.', field: 'from_member' }) });
  await click(page.record);
  await page.submitForm();
  assert.equal(page.slots['from_member-error'].textContent, 'Choose who paid.');
  assert.equal(page.controls.from_member.attributes['aria-invalid'], 'true');
  const day = statementPage({ answer: refused(400, { error: 'Choose a valid date.', field: 'day' }) });
  await click(day.record);
  await day.submitForm();
  assert.equal(day.slots['day-error'].textContent, 'Choose a valid date.');
  const locked = statementPage({ answer: refused(409, { error: 'Locked.', field: 'id' }) });
  await click(locked.record);
  await locked.submitForm();
  assert.equal(locked.formBanner.textContent, 'Locked.');
});

test('edit opens the dialog with the settlement, sends PUT with its version, and "save anyway" sends the version the stale answer named', async () => {
  const stale = { error: 'Changed meanwhile.', field: 'version', current: 7 };
  let answer = refused(409, stale);
  const page = statementPage({ answer: () => answer() });
  await click(page.edit);
  assert.equal(page.title.textContent, 'Edit settlement');
  assert.deepEqual([page.controls.amount.value, page.controls.day.value, page.controls.way.value], ["1'234.55", '2026-12-03', 'cash']);
  await page.submitForm();
  assert.deepEqual(plain(page.sent[0]), ['/api/settlements/5', { from_member: 2, to_member: 1, amount: 123455, day: '2026-12-03', way: 'cash', version: 3 }, 'PUT']);
  assert.equal(page.formBanner.textContent, 'Changed meanwhile.');
  const [, reload, , anyway] = page.formBanner.children;
  assert.equal(reload.textContent, 'Reload');
  assert.equal(anyway.textContent, 'Save anyway');
  reload.listeners.click();
  assert.equal(page.reloads(), 1);
  answer = () => ({ status: 200, json: async () => ({}) });
  anyway.listeners.click();
  await settle();
  assert.equal(page.sent[1][1].version, 7);
  assert.deepEqual(page.assigned, ['/settle?saved=1']);
  assert.ok(!('client_id' in page.sent[1][1]), 'an edit has no client id');
});

test('a stale answer without a usable current version is shown as the plain error', async () => {
  const page = statementPage({ answer: refused(409, { error: 'Changed meanwhile.', field: 'version' }) });
  await click(page.edit);
  await page.submitForm();
  assert.equal(page.formBanner.textContent, 'Changed meanwhile.');
  assert.equal(page.formBanner.children.length, 0);
});

test('a new settlement after an edit is a create again, not a second edit', async () => {
  const page = statementPage({ answer: created });
  await click(page.edit);
  await click(page.record);
  assert.equal(page.title.textContent, 'Record settlement');
  await page.submitForm();
  assert.equal(page.sent[0][0], '/api/settlements');
  assert.equal(page.sent[0][2], 'POST');
});

test('delete sends the version and loads the statement with ?undo=, a refusal shows in the list\'s banner', async () => {
  const page = statementPage();
  await click(page.remove);
  assert.deepEqual(plain(page.sent), [['/api/settlements/5/remove', { version: 3 }, 'POST']]);
  assert.deepEqual(page.assigned, ['/settle?undo=5']);
  const stale = statementPage({ answer: refused(409, { error: 'Changed meanwhile.', field: 'version', current: 4 }) });
  await click(stale.remove);
  assert.equal(stale.listBanner.textContent, 'Changed meanwhile.');
  assert.deepEqual(stale.assigned, []);
  const down = statementPage({ answer: refused(0, null) });
  await click(down.remove);
  assert.equal(down.listBanner.textContent, 'No connection.');
});

test('undo restores with the version the page was given and loads the statement; a refusal shows in the list', async () => {
  const page = statementPage({ undo: true });
  await click(page.restore);
  assert.deepEqual(plain(page.sent), [['/api/settlements/9/restore', { version: 4 }, 'POST']]);
  assert.deepEqual(page.assigned, ['/settle']);
  const refusedRestore = statementPage({ undo: true, answer: refused(409, { error: 'Locked.', field: 'day' }) });
  await click(refusedRestore.restore);
  assert.equal(refusedRestore.listBanner.textContent, 'Locked.');
  assert.deepEqual(refusedRestore.assigned, []);
});

test('copy amount puts plain digits on the clipboard, says so on the button and to a screen reader, and puts the label back', async () => {
  const written = [];
  const page = statementPage({ clipboard: { writeText: async text => { written.push(text); } } });
  await click(page.copy);
  assert.deepEqual(written, ['1234.50'], 'no thousands apostrophe: TWINT does not take one');
  assert.equal(page.status.textContent, 'Amount copied');
  assert.equal(page.copy.textContent, 'Amount copied');
  assert.equal(page.timers.length, 1);
  page.timers[0][0]();
  assert.equal(page.copy.textContent, 'Copy amount');
});

test('copy amount without a clipboard says so and leaves the button alone', async () => {
  for (const clipboard of [undefined, { writeText: async () => { throw new Error('refused'); } }]) {
    const page = statementPage({ clipboard });
    await click(page.copy);
    assert.equal(page.status.textContent, 'Cannot copy');
    assert.equal(page.status.className, 'banner banner-error', 'a failure is shown to everybody, not only read out');
    assert.equal(page.copy.textContent, 'Copy amount');
    assert.equal(page.timers.length, 0);
  }
});

test('a second copy while the button says copied keeps the real label', async () => {
  const page = statementPage({ clipboard: { writeText: async () => {} } });
  await click(page.copy);
  await click(page.copy);
  assert.equal(page.status.className, 'sr-only', 'a success stays for the ear only');
  page.timers.at(-1)[0]();
  assert.equal(page.copy.textContent, 'Copy amount');
});

test('a copy after a failed one hides the error again', async () => {
  let refuse = true;
  const page = statementPage({ clipboard: { writeText: async () => { if (refuse) throw new Error('refused'); } } });
  await click(page.copy);
  assert.equal(page.status.className, 'banner banner-error');
  refuse = false;
  await click(page.copy);
  assert.equal(page.status.className, 'sr-only');
  assert.equal(page.status.textContent, 'Amount copied');
});

test('cancel closes the dialog, also where the browser has no dialog element', async () => {
  const page = statementPage();
  await click(page.record);
  page.cancel.listeners.click();
  assert.equal(page.dialog.opened, false);
  const old = statementPage();
  delete old.dialog.showModal;
  delete old.dialog.close;
  await click(old.record);
  assert.equal(old.dialog.attributes.open, '', 'opened by the attribute');
  old.cancel.listeners.click();
  assert.equal('open' in old.dialog.attributes, false);
});

test('on a page without the statement nothing is wired and nothing breaks', () => {
  const calls = run(['lib/api.js', 'lib/form.js', 'lib/money.js', 'settle.js'], { document: { getElementById: () => null, querySelectorAll: () => [] }, location: {}, navigator: {} });
  assert.ok(calls);
});
