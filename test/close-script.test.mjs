// public/close.js in a node:vm context with a fake document, fetch and
// location (see budgets-script.test.mjs): what the two questions send, where
// the page goes next, and what a refusal shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, plain, run, settle } from './fixtures/dom.mjs';
import { fakeForm } from './fixtures/people-dom.mjs';

const reply = (status, data) => () => ({ status, json: async () => data });

/** The page with both questions (`reopen: false` leaves out the way back), a fetch that answers with `answer` and a location that records. */
function closePage({ answer, reopen = true }) {
  const asked = {};
  const ids = {};
  for (const id of reopen ? ['close', 'reopen'] : ['close']) {
    const { form, banner } = fakeForm({ names: [], dataset: { month: '2026-10' } });
    asked[id] = { form, banner, dialog: element({ shown: 0, closed: 0, showModal() { this.shown += 1; }, close() { this.closed += 1; } }), open: element(), cancel: element() };
    Object.assign(ids, { [`${id}-form`]: form, [`${id}-dialog`]: asked[id].dialog, [`${id}-open`]: asked[id].open, [`${id}-cancel`]: asked[id].cancel });
  }
  const sent = [];
  const fetch = async (url, options) => { sent.push({ url, method: options.method, body: JSON.parse(options.body) }); return answer(url); };
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  const document = { getElementById: id => ids[id] ?? null, createElement: tag => element({ tag }), body: { dataset: { base: '' } } };
  run(['lib/api.js', 'lib/form.js', 'close.js'], { document, fetch, location });
  return { asked, sent, location };
}

const submit = async form => {
  await form.listeners.submit({ preventDefault() {} });
  await settle();
};

test('close.js: the button opens the question, cancel closes it, and the answer sends the month the page showed', async () => {
  const world = closePage({ answer: reply(200, { closed: '2026-10' }) });
  world.asked.close.open.listeners.click();
  assert.equal(world.asked.close.dialog.shown, 1);
  world.asked.close.cancel.listeners.click();
  assert.equal(world.asked.close.dialog.closed, 1);
  await submit(world.asked.close.form);
  assert.deepEqual(plain(world.sent), [{ url: '/api/close', method: 'POST', body: { month: '2026-10' } }]);
  assert.deepEqual(world.location.assigned, ['/close?closed=1']);
});

test('close.js: the way back posts to reopen and goes to the page that says so', async () => {
  const world = closePage({ answer: reply(200, { reopened: '2026-10' }) });
  await submit(world.asked.reopen.form);
  assert.deepEqual(plain(world.sent), [{ url: '/api/reopen', method: 'POST', body: { month: '2026-10' } }]);
  assert.deepEqual(world.location.assigned, ['/close?reopened=1']);
});

test('close.js: a refusal stays in the question and shows the server\'s words, and nothing is reloaded', async () => {
  for (const status of [409, 423]) {
    const world = closePage({ answer: reply(status, { error: 'The open month has changed. Reload the page.', field: 'version' }) });
    await submit(world.asked.close.form);
    assert.deepEqual(world.location.assigned, [], String(status));
    assert.equal(world.asked.close.dialog.closed, 0);
    assert.equal(world.asked.close.banner.textContent, 'The open month has changed. Reload the page.', String(status));
  }
});

test('close.js: a page without the way back wires only the first question', () => {
  const world = closePage({ answer: reply(200, {}), reopen: false });
  assert.equal(typeof world.asked.close.open.listeners.click, 'function');
  assert.equal(Object.keys(world.asked).length, 1);
});
