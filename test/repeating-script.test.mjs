// public/repeating.js and public/lib/schedule.js in a node:vm context with a
// fake document, as admin-script.test.mjs does for the administration page.
// `call` and `go` are fakes: the tests check which path and body each button
// sends, where it goes on success and what it shows for a refusal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plain, run, settle } from './fixtures/dom.mjs';
import { control, dialog, element, fakeForm, withSelectors } from './fixtures/people-dom.mjs';

const FILES = ['lib/form.js', 'lib/money.js', 'lib/period.js', 'lib/split.js', 'lib/repeat.js', 'lib/schedule.js', 'repeating.js'];
const TEXTS = {
  msgFrom: 'From.', msgTo: 'To.', msgAmount: 'Amount.', msgStale: 'Stale.', msgReload: 'Reload',
  msgRepeatFirstDay: 'First day.', msgRepeatLastDay: 'Last day.', msgRepeatDayOfMonth: 'Day of month.', msgRepeatInterval: 'Interval.', msgRepeatWeekend: 'Weekend.',
};

/** The world of the page of a standing order, with pause, resume and end forms as the server writes them. */
function world({ answer = () => ({ status: 201, data: { id: 4 } }), values = {}, dataset = {}, forms = ['pause-form', 'resume-form', 'end-form'] } = {}) {
  const sent = [];
  const went = [];
  const call = async (method, path, body) => { sent.push({ method, path, body }); return answer(method, path); };
  const go = path => went.push(path);
  const names = ['from_member', 'to_member', 'amount', 'way', 'purpose', 'first_day', 'last_day', 'day_of_month', 'interval_months', 'weekend'];
  const page = fakeForm({
    names,
    values: { from_member: '2', to_member: '1', amount: '650.00', way: 'bank', purpose: '', first_day: '2026-12-02', last_day: '', day_of_month: '', interval_months: '1', weekend: 'on', ...values },
    dataset: { ...TEXTS, ...dataset },
  });
  const buttons = ['twint', 'bank', 'cash'].map(way => control({ dataset: { way } }));
  withSelectors(page.form, { '[data-way]': buttons });
  const preview = element({ hidden: true, dataset: { today: '2026-12-05', lang: 'de', text: 'Nächste Buchungen: {days}' } });
  const ids = { 'repeating-form': page.form };
  const made = {};
  for (const id of forms) {
    const piece = fakeForm({ names: ['end_day'], values: { end_day: '2026-12-31' }, dataset: { id: '4', version: '3', ...TEXTS } });
    made[id] = piece;
    ids[id] = piece.form;
  }
  const modal = dialog();
  const open = control();
  const cancel = control();
  Object.assign(ids, { 'end-dialog': modal, 'end-open': open, 'end-cancel': cancel });
  const document = {
    getElementById: id => ids[id] ?? page.document.getElementById(id) ?? page.fields[id] ?? made['end-form']?.fields[id] ?? null,
    createElement: page.document.createElement,
    get activeElement() { return null; },
  };
  const crypto = { randomUUID: () => 'Example-uuid-00000001' };
  run(FILES, { document, call, go, crypto });
  const fire = async form => {
    await form.listeners.submit({ preventDefault() {} });
    await settle();
  };
  ids['schedule-preview'] = preview;
  return { ...page, preview, sent, went, buttons, made, modal, open, cancel, fire, document, element };
}

test('a standing order is sent with its schedule and a client id, and goes to its page', async () => {
  const w = world({ values: { purpose: 'Example_Order', day_of_month: '15', interval_months: '3', last_day: '2027-12-31' } });
  await w.fire(w.form);
  assert.deepEqual(plain(w.sent), [{
    method: 'POST',
    path: '/api/repeating',
    body: {
      kind: 'settlement', from_member: 2, to_member: 1, amount: 65000, way: 'bank', purpose: 'Example_Order',
      first_day: '2026-12-02', last_day: '2027-12-31', day_of_month: 15, interval_months: 3, weekend: 'on', client_id: 'Example-uuid-00000001',
    },
  }]);
  assert.deepEqual(w.went, ['/repeating/4?saved=1']);
  assert.equal(w.form.dataset.clientId, undefined);
});

test('the way buttons set the hidden field and the pressed state', async () => {
  const w = world();
  w.buttons[2].click();
  assert.equal(w.fields.way.value, 'cash');
  assert.deepEqual(w.buttons.map(b => b.attributes['aria-pressed']), ['false', 'false', 'true']);
  await w.fire(w.form);
  assert.equal(w.sent[0].body.way, 'cash');
});

test('an edit is a PUT with the version, and an answer without an id goes to the list', async () => {
  const w = world({ dataset: { id: '4', version: '2' }, answer: () => ({ status: 200, data: {} }) });
  await w.fire(w.form);
  assert.equal(w.sent[0].method, 'PUT');
  assert.equal(w.sent[0].path, '/api/repeating/4');
  assert.equal(w.sent[0].body.version, 2);
  assert.equal(w.sent[0].body.client_id, undefined);
  assert.deepEqual(w.went, ['/repeating?saved=1']);
});

test('what is missing is refused under its field before anything is sent', async () => {
  const w = world({ values: { from_member: '', to_member: '', amount: '0', first_day: '' } });
  await w.fire(w.form);
  assert.equal(w.sent.length, 0);
  assert.equal(w.slots['from_member-error'].textContent, 'From.');
  assert.equal(w.slots['to_member-error'].textContent, 'To.');
  assert.equal(w.slots['amount-error'].textContent, 'Amount.');
  assert.equal(w.slots['first_day-error'].textContent, 'First day.');
});

test('a refusal of the server goes under its field, a stale version asks for a reload, and nothing else reloads', async () => {
  const refused = world({ answer: () => ({ status: 400, data: { field: 'amount', error: 'Not that amount.' } }) });
  await refused.fire(refused.form);
  assert.equal(refused.slots['amount-error'].textContent, 'Not that amount.');
  assert.deepEqual(refused.went, []);
  const stale = world({ dataset: { id: '4', version: '1' }, answer: () => ({ status: 409, data: { field: 'version', error: 'x' } }) });
  await stale.fire(stale.form);
  assert.match(stale.banner.textContent, /Stale\./);
  assert.deepEqual(stale.went, []);
});

test('pause and resume send the version of the page and go back to the entry', async () => {
  const w = world({ answer: () => ({ status: 200, data: {} }) });
  await w.fire(w.made['pause-form'].form);
  await w.fire(w.made['resume-form'].form);
  assert.deepEqual(plain(w.sent), [
    { method: 'POST', path: '/api/repeating/4/pause', body: { version: 3 } },
    { method: 'POST', path: '/api/repeating/4/resume', body: { version: 3 } },
  ]);
  assert.deepEqual(w.went, ['/repeating/4?saved=1', '/repeating/4?saved=1']);
});

test('ending asks for the last day in a dialog, and a stale version is not retried', async () => {
  const w = world({ answer: () => ({ status: 200, data: {} }) });
  w.open.click();
  assert.equal(w.modal.open, true);
  w.cancel.click();
  assert.equal(w.modal.open, false);
  await w.fire(w.made['end-form'].form);
  assert.deepEqual(plain(w.sent), [{ method: 'POST', path: '/api/repeating/4/end', body: { version: 3, day: '2026-12-31' } }]);
  const stale = world({ answer: () => ({ status: 409, data: { field: 'version' } }) });
  await stale.fire(stale.made['end-form'].form);
  assert.deepEqual(stale.went, []);
  assert.equal(stale.sent.length, 1);
  const down = world({ answer: () => ({ status: 500, data: null }) });
  await down.fire(down.made['pause-form'].form);
  assert.deepEqual(down.went, []);
});

test('the script does nothing on a page without its controls', () => {
  const document = { getElementById: () => null, createElement: () => element() };
  run(FILES, { document, call: async () => ({}), go: () => {} });
});

test('the preview of the form shows the next booking days after the weekend rule, and hides when the schedule does not check', async () => {
  const w = world({ values: { first_day: '2026-12-01', day_of_month: '5', weekend: 'before' } });
  w.fields.day_of_month.listeners.input?.();
  w.fields.weekend.listeners.input?.();
  // 2026-12-05 is a Saturday, 2027-01-05 a Tuesday, 2027-02-05 a Friday; the 4th of December is before today.
  assert.equal(w.preview.hidden, false);
  assert.match(w.preview.textContent, /^Nächste Buchungen: Di\.?, 5\. Jan\.? 2027, Fr\.?, 5\. Feb\.? 2027, Fr\.?, 5\. März 2027$/);
  w.fields.weekend.value = 'after';
  w.fields.weekend.listeners.input();
  assert.match(w.preview.textContent, /^Nächste Buchungen: Mo\.?, 7\. Dez/);
  w.fields.first_day.value = '2026-02-30';
  w.fields.first_day.listeners.input();
  assert.equal(w.preview.hidden, true);
});
