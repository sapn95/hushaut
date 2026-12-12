// The scripts of the expense pages (public/expense-form.js, expense-detail.js,
// expenses.js, expense-restore.js), run in a node:vm context the way
// browser.test.mjs runs the others: a fake document, fetch and location. No
// browser is involved, so the tests check what the scripts compute and send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, fakeForm, plain, run, settle } from './fixtures/dom.mjs';

const TEXTS = {
  tOwesYou: '{name} schuldet dir CHF {amount}',
  tYouOwe: 'Du schuldest {name} CHF {amount}',
  tOwes: '{debtor} schuldet {creditor} CHF {amount}',
  tNobody: 'Niemand schuldet etwas',
  tRest: 'Rest {amount}',
  msgStale: 'Stale.',
  msgSaveAnyway: 'Save anyway',
  msgPercentSum: 'Percent sum.',
  msgFixedOver: 'Fixed over.',
  msgMembers: 'Members.',
  msgSplit: 'Split.',
};

const PERIOD_TEXTS = {
  tDaysOf: '{days} von {total} Tagen',
  msgPeriodIncomplete: 'Incomplete.',
  msgPeriodDay: 'Day.',
  msgPeriodOrder: 'Order.',
  msgPeriodLong: 'Long.',
  msgRepeatFirstDay: 'First day.',
  msgRepeatLastDay: 'Last day.',
  msgRepeatDayOfMonth: 'Day of month.',
  msgRepeatInterval: 'Interval.',
  msgRepeatWeekend: 'Weekend.',
};

/**
 * The form page's world: the form, one row per member with its controls, the
 * preview, the mode buttons, fetch and location. `answer` is what the server
 * says to a call. Returns the pieces to look at, and `fire(...)`.
 */
function formWorld({ base = '', globals = {}, members = [[1, 'Luca'], [2, 'Mara']], viewer = 1, mode = 'equal', answer = () => ({ status: 201, json: async () => ({ day: '2026-12-04' }) }), dataset = {}, values = {}, period = false, repeating = false } = {}) {
  // A page with the period group has its fields and the fieldset that carries the refusal; a repeating one has a schedule where a booking has a day.
  const names = repeating
    ? ['amount', 'purpose', 'category', 'paid_by', 'first_day', 'last_day', 'day_of_month', 'interval_months', 'weekend', 'period_of', 'pay']
    : ['amount', 'purpose', 'day', 'category', 'paid_by', ...(period ? ['period', 'period_from', 'period_to'] : [])];
  const page = fakeForm({
    names,
    values: { amount: '23.15', purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: String(viewer), first_day: '2026-12-01', last_day: '', day_of_month: '', interval_months: '1', weekend: 'on', period_of: '', pay: 'person', period_from: '', period_to: '', ...values },
    dataset: {
      members: members.map(m => m[0]).join(','), viewer: String(viewer), ...TEXTS, ...PERIOD_TEXTS, lang: 'de', ...(repeating ? { repeating: 'expense' } : {}), ...dataset,
    },
  });
  const extra = {};
  if (period) {
    Object.assign(extra, {
      'period-on': element({ checked: false, disabled: false }),
      'period-fields': element({ hidden: true }),
      'period-fixed-hint': element({ hidden: true }),
      'period-months': element({ hidden: true }),
      'period-months-list': element(),
    });
    for (const [id] of members) extra[`days-${id}`] = element({ hidden: true });
  }
  const split = element({ id: 'split', dataset: { mode } });
  const slotError = element({ hidden: true });
  extra.split = split;
  extra['split-error'] = slotError;
  extra['preview-hint'] = element({ hidden: false });
  extra['owes-none'] = element({ hidden: true });
  // The repeating form: the box that says the amount is approximate, and the payer's field that goes when each person pays directly.
  if (repeating) Object.assign(extra, { approx: element({ checked: false }), 'payer-field': element({ hidden: false }) });
  for (const m of ['equal', 'percent', 'fixed']) extra[`mode-${m}`] = element();
  const rows = {};
  for (const [id, name] of members) {
    rows[id] = {
      part: element({ checked: true }),
      percent: element({ value: String(Math.floor(100 / members.length)) }),
      fixed: element({ value: '' }),
      rest: element({ hidden: true }),
      preview: element({ hidden: true }),
      share: element(),
      owes: element({ hidden: true }),
    };
    Object.assign(extra, {
      [`row-${id}`]: element({ dataset: { name } }),
      [`part-${id}`]: rows[id].part,
      [`percent-${id}`]: rows[id].percent,
      [`fixed-${id}`]: rows[id].fixed,
      [`rest-${id}`]: rows[id].rest,
      [`preview-${id}`]: rows[id].preview,
      [`share-${id}`]: rows[id].share,
      [`owes-${id}`]: rows[id].owes,
    });
  }
  if (members.length === 2) rows[1].percent.value = '50';
  if (members.length === 2) rows[2].percent.value = '50';
  if (members.length === 2) extra.slider = element({ value: '50' });
  const byId = id => page.document.getElementById(id) ?? page.fields[id] ?? extra[id] ?? (id === 'expense-form' ? page.form : null);
  const sent = [];
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  const crypto = { n: 0, randomUUID() { this.n += 1; return `Example-uuid-${String(this.n).padStart(8, '0')}`; } };
  // What has the focus, for the code that gives it back to the button it took it from.
  const active = { current: null };
  const calls = run(['lib/api.js', 'lib/form.js', 'lib/money.js', 'lib/period.js', 'lib/split.js', 'lib/repeat.js', 'lib/schedule.js', 'expense-form.js'], {
    document: { body: { dataset: { base } }, getElementById: byId, createElement: page.document.createElement, get activeElement() { return active.current; } },
    fetch: async (url, options) => { sent.push([url, options]); return answer(url, options); },
    location,
    crypto,
    ...globals,
  });
  const submit = async () => {
    let prevented = false;
    await page.form.listeners.submit({ preventDefault: () => { prevented = true; } });
    await settle();
    return prevented;
  };
  const type = (id, value) => {
    byId(id).value = value;
    byId(id).listeners.input();
  };
  const preview = () => ({
    hint: !extra['preview-hint'].hidden,
    shares: members.filter(([id]) => !rows[id].preview.hidden).map(([id]) => [id, rows[id].share.textContent]),
    owes: members.filter(([id]) => !rows[id].owes.hidden).map(([id]) => rows[id].owes.textContent).concat(extra['owes-none'].hidden ? [] : [extra['owes-none'].textContent]),
    warning: slotError.hidden ? null : slotError.textContent,
    rests: members.filter(([id]) => !rows[id].rest.hidden).map(([id]) => [id, rows[id].rest.textContent]),
  });
  return { ...page, active, button: page.submit, byId, rows, split, extra, sent, location, crypto, calls, submit, type, preview, body: () => JSON.parse(sent.at(-1)[1].body) };
}

test('the preview of an equal split gives the odd Rappen to the payer and says who owes whom', () => {
  const w = formWorld();
  assert.deepEqual(w.preview(), { hint: false, shares: [[1, '11.58'], [2, '11.57']], owes: ['Mara schuldet dir CHF 11.57'], warning: null, rests: [] });
  // Mara paid: the same amount, the cent goes to her, and Luca owes her.
  w.byId('paid_by').value = '2';
  w.byId('paid_by').listeners.input();
  assert.deepEqual(w.preview().shares, [[1, '11.57'], [2, '11.58']]);
  assert.deepEqual(w.preview().owes, ['Du schuldest Mara CHF 11.57']);
  // Nobody owes anything when the payer carries it alone.
  w.byId('part-1').checked = false;
  w.byId('part-1').listeners.input();
  assert.deepEqual(w.preview().shares, [[2, '23.15']]);
  assert.deepEqual(w.preview().owes, ['Niemand schuldet etwas']);
  // Nobody takes part: a text, no numbers.
  w.byId('part-2').checked = false;
  w.byId('part-2').listeners.input();
  assert.deepEqual(w.preview(), { hint: false, shares: [], owes: [], warning: 'Members.', rests: [] });
});

test('without an amount there is a hint and no numbers, and an amount that cannot be read is no amount', () => {
  const w = formWorld({ values: { amount: '' } });
  assert.deepEqual(w.preview(), { hint: true, shares: [], owes: [], warning: null, rests: [] });
  w.type('amount', '1,234,56');
  assert.equal(w.preview().hint, true);
  w.type('amount', '0');
  assert.equal(w.preview().hint, true);
  w.type('amount', '1\'234.50');
  assert.deepEqual(w.preview().shares, [[1, '617.25'], [2, '617.25']]);
  w.type('amount', '');
  assert.deepEqual(w.preview().shares, []);
});

test('with three people the sentence names each debtor, and a payer who is not the viewer is named', () => {
  const w = formWorld({ members: [[1, 'Luca'], [2, 'Mara'], [3, 'Noah']], values: { amount: '30.00' } });
  assert.deepEqual(w.preview().owes, ['Mara schuldet dir CHF 10.00', 'Noah schuldet dir CHF 10.00']);
  w.byId('paid_by').value = '2';
  w.byId('paid_by').listeners.input();
  assert.deepEqual(w.preview().owes, ['Du schuldest Mara CHF 10.00', 'Noah schuldet Mara CHF 10.00']);
  assert.equal(w.byId('slider'), null, 'a slider is for two people');
});

test('percent: with two people the other row follows the one typed and the slider, and the shares use computeShares', () => {
  const w = formWorld({ mode: 'equal' });
  w.byId('mode-percent').listeners.click();
  assert.equal(w.split.dataset.mode, 'percent');
  assert.deepEqual([w.byId('mode-equal').attributes['aria-pressed'], w.byId('mode-percent').attributes['aria-pressed'], w.byId('mode-fixed').attributes['aria-pressed']], ['false', 'true', 'false']);
  assert.equal(w.rows[1].part.hidden, true, 'nothing to choose with two people');
  assert.equal(w.rows[1].part.disabled, true);
  w.byId('slider').value = '60';
  w.byId('slider').listeners.input();
  assert.deepEqual([w.rows[1].percent.value, w.rows[2].percent.value], ['60', '40']);
  assert.deepEqual(w.preview().shares, [[1, '13.89'], [2, '9.26']]);
  w.type('percent-2', '25');
  assert.deepEqual([w.rows[1].percent.value, w.byId('slider').value], ['75', '75']);
  w.type('percent-1', '100');
  assert.deepEqual(w.preview().shares, [[1, '23.15'], [2, '0.00']], 'a person at 0 percent is in the split and carries nothing');
  assert.deepEqual(w.preview().owes, ['Niemand schuldet etwas']);
  // Something that is not a whole percentage: the other row is left alone and the split is refused in words.
  w.type('percent-1', '12.5');
  assert.equal(w.rows[2].percent.value, '0');
  assert.equal(w.preview().warning, 'Split.');
  // Above 100: the other row is left alone as well.
  w.type('percent-1', '150');
  assert.equal(w.rows[2].percent.value, '0');
  // Back to equal: the checkboxes are there again.
  w.byId('mode-equal').listeners.click();
  assert.deepEqual([w.rows[1].part.hidden, w.rows[1].part.disabled], [false, false]);
});

test('percent with three people: each row is its own, the sum must be 100, and a person who is out is left out', () => {
  const w = formWorld({ members: [[1, 'Luca'], [2, 'Mara'], [3, 'Noah']], mode: 'percent', values: { amount: '100.00' } });
  w.byId('mode-percent').listeners.click();
  for (const [id, value] of [[1, '50'], [2, '30'], [3, '30']]) w.type(`percent-${id}`, value);
  assert.equal(w.preview().warning, 'Percent sum.');
  assert.deepEqual(w.preview().shares, []);
  w.type('percent-3', '20');
  assert.deepEqual(w.preview().shares, [[1, '50.00'], [2, '30.00'], [3, '20.00']]);
  w.rows[3].part.checked = false;
  w.rows[3].part.listeners.input();
  assert.equal(w.rows[3].percent.disabled, true, 'a person who is out has no percent to type');
  assert.equal(w.preview().warning, 'Percent sum.', 'the rest adds up to 80');
});

test('fixed with two people: the viewer types their share, the other takes the rest, and too much is refused in words', () => {
  const w = formWorld({ values: { amount: '59.00' } });
  w.byId('mode-fixed').listeners.click();
  assert.deepEqual([w.rows[1].fixed.hidden, w.rows[2].fixed.hidden, w.rows[1].rest.hidden, w.rows[2].rest.hidden], [false, true, true, false]);
  // Nothing typed is 0: the other one takes it all.
  assert.deepEqual(w.preview().shares, [[1, '0.00'], [2, '59.00']]);
  w.type('fixed-1', '10');
  assert.deepEqual(w.preview().shares, [[1, '10.00'], [2, '49.00']]);
  assert.deepEqual(w.preview().rests, [[2, 'Rest 49.00']]);
  assert.deepEqual(w.preview().owes, ['Mara schuldet dir CHF 49.00']);
  w.type('fixed-1', '60');
  assert.equal(w.preview().warning, 'Fixed over.');
  assert.deepEqual(w.preview().rests, [[2, '–']]);
  w.type('fixed-1', 'abc');
  assert.equal(w.preview().warning, 'Split.', 'what cannot be read is refused, not booked as 0');
});

test('fixed with more people: the rest is the payer if they take part, else the last who does, and an edit keeps the stored rest', () => {
  const w = formWorld({ members: [[1, 'Luca'], [2, 'Mara'], [3, 'Noah']], mode: 'equal', values: { amount: '90.00' } });
  w.byId('mode-fixed').listeners.click();
  assert.deepEqual(w.preview().rests.map(r => r[0]), [1], 'the payer');
  w.byId('paid_by').value = '3';
  w.byId('paid_by').listeners.input();
  assert.deepEqual(w.preview().rests.map(r => r[0]), [3]);
  w.rows[3].part.checked = false;
  w.rows[3].part.listeners.input();
  assert.deepEqual(w.preview().rests.map(r => r[0]), [2], 'the payer is out: the last who takes part');
  assert.equal(w.rows[3].fixed.disabled, true);
  const edit = formWorld({ members: [[1, 'Luca'], [2, 'Mara'], [3, 'Noah']], mode: 'fixed', dataset: { rest: '2', id: '7', version: '4' }, values: { amount: '90.00' } });
  assert.deepEqual(edit.preview().rests.map(r => r[0]), [2], 'the stored rest, not the payer');
  edit.rows[2].part.checked = false;
  edit.rows[2].part.listeners.input();
  assert.deepEqual(edit.preview().rests.map(r => r[0]), [1], 'a stored rest who is out cannot take it');
});

test('in a household the booking goes to its API and on to its list', async () => {
  const w = formWorld({ base: '/h/2' });
  await w.submit();
  assert.equal(w.sent[0][0], '/h/2/api/expenses');
  assert.deepEqual(w.location.assigned, ['/h/2/expenses?month=2026-12&saved=1']);
});

test('submit sends the booking as the preview works it out, with a client id, and goes to the month of the day on 201', async () => {
  const w = formWorld();
  assert.equal(await w.submit(), true, 'the browser\'s own submit is stopped');
  assert.equal(w.sent.length, 1);
  const [url, options] = w.sent[0];
  assert.equal(url, '/api/expenses');
  assert.equal(options.method, 'POST');
  assert.deepEqual(plain(w.body()), {
    amount: 2315, purpose: 'Example_Coop', day: '2026-12-04', period: null, category: 'groceries', paid_by: 1,
    split: { mode: 'equal', members: [1, 2] }, client_id: 'Example-uuid-00000001',
  });
  assert.deepEqual(w.location.assigned, ['/expenses?month=2026-12&saved=1']);
  assert.equal(w.form.dataset.clientId, undefined, 'the next entry gets a new id');
  assert.equal(w.button.disabled, false, 'the button is free again');
  assert.equal(w.calls.registered, 0);
});

test('submit sends a percent split and a fixed split in the shape the store wants', async () => {
  const percent = formWorld({ mode: 'percent' });
  percent.byId('mode-percent').listeners.click();
  percent.type('percent-1', '70');
  await percent.submit();
  assert.deepEqual(plain(percent.body().split), { mode: 'percent', members: [1, 2], percent: { 1: 70, 2: 30 } });
  const fixed = formWorld({ values: { amount: '59.00', paid_by: '2' } });
  fixed.byId('mode-fixed').listeners.click();
  fixed.type('fixed-1', '10.00');
  await fixed.submit();
  assert.deepEqual(plain(fixed.body().split), { mode: 'fixed', members: [1, 2], rest: 2, fixed: { 1: 1000 } });
});

test('a timeout says it is not sure and the second try sends the same client id; the booking is not sent twice at once', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let n = 0;
  const w = formWorld({
    answer: async () => {
      n += 1;
      if (n === 1) { await gate; throw new TypeError('aborted'); }
      return { status: 200, json: async () => ({ day: '2026-12-04' }) };
    },
  });
  const first = w.submit();
  await settle();
  w.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(w.sent.length, 1, 'a second press while one is in flight sends nothing');
  release();
  await first;
  await settle();
  assert.equal(w.banner.hidden, false);
  assert.equal(w.banner.textContent, 'No connection.');
  await w.submit();
  assert.equal(w.sent.length, 2);
  assert.equal(JSON.parse(w.sent[0][1].body).client_id, JSON.parse(w.sent[1][1].body).client_id, 'the retry reuses the id');
  assert.deepEqual(w.location.assigned, ['/expenses?month=2026-12&saved=1']);
});

test('a call that runs out of time shows the text for a timeout, and the retry sends the same client id', async () => {
  const timers = [];
  const w = formWorld({
    dataset: { msgTimeout: 'Not sure it was saved.' },
    globals: { setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {} },
    // The server never answers: the call ends when its signal is aborted.
    answer: (url, options) => new Promise((resolve, reject) => { options.signal.addEventListener('abort', () => reject(new Error('aborted'))); }),
  });
  w.submit();
  await settle();
  assert.equal(timers.length, 1, 'the call set its timer');
  timers[0]();
  await settle();
  assert.equal(w.banner.textContent, 'Not sure it was saved.');
  assert.deepEqual(w.location.assigned, []);
  assert.equal(w.button.disabled, false, 'the button is free again');
  assert.equal(w.form.dataset.clientId, 'Example-uuid-00000001', 'the id stays on the form for the retry');
});

test('a 5xx says nothing was saved, and an ended session offers the reload link', async () => {
  const server = formWorld({ answer: () => ({ status: 503, json: async () => { throw new SyntaxError('html'); } }), dataset: { msgServer: 'Nothing was saved.' } });
  await server.submit();
  assert.equal(server.banner.textContent, 'Nothing was saved.');
  assert.deepEqual(server.location.assigned, []);
  const ended = formWorld({ answer: () => ({ status: 401, json: async () => ({}) }) });
  await ended.submit();
  assert.equal(ended.banner.textContent, 'Session expired.');
  assert.equal(ended.banner.children[1].textContent, 'Reload');
  assert.equal(ended.banner.children[1].href, '');
});

test('a refusal goes under the field it names, and one for no field of the form goes to the banner', async () => {
  const w = formWorld({ answer: () => ({ status: 400, json: async () => ({ error: 'Choose a category.', field: 'category' }) }) });
  await w.submit();
  assert.equal(w.slots['category-error'].textContent, 'Choose a category.');
  assert.equal(w.fields.category.attributes['aria-invalid'], 'true');
  assert.equal(w.banner.hidden, true);
  // The split is a field of the form: its fieldset carries the name, and the error slot sits under the rows.
  const split = formWorld({ answer: () => ({ status: 400, json: async () => ({ error: 'The percentages must add up to 100.', field: 'split' }) }) });
  split.fields.split = split.split;
  await split.submit();
  assert.equal(split.extra['split-error'].textContent, 'The percentages must add up to 100.');
  assert.equal(split.split.attributes['aria-invalid'], 'true');
  assert.equal(split.banner.hidden, true);
  const nameless = formWorld({ answer: () => ({ status: 400, json: async () => ({ error: 'Send it again.', field: 'client_id' }) }) });
  await nameless.submit();
  assert.equal(nameless.banner.textContent, 'Send it again.', 'a field the form does not have: the banner');
  const closed = formWorld({ answer: () => ({ status: 409, json: async () => ({ error: 'Deleted already.', field: 'id' }) }) });
  await closed.submit();
  assert.equal(closed.banner.textContent, 'Deleted already.');
});

test('an edit sends PUT with the version and no client id; a stale version offers reload and "save anyway", which sends the version the answer named', async () => {
  let n = 0;
  const w = formWorld({
    dataset: { id: '7', version: '3' },
    answer: () => {
      n += 1;
      return n === 1 ? { status: 409, json: async () => ({ error: 'Changed.', field: 'version', current: 5 }) } : { status: 200, json: async () => ({ day: '2026-12-04' }) };
    },
  });
  await w.submit();
  const [url, options] = w.sent[0];
  assert.deepEqual([url, options.method], ['/api/expenses/7', 'PUT']);
  assert.deepEqual([w.body().version, 'client_id' in w.body()], [3, false]);
  assert.equal(w.banner.textContent, 'Stale.', 'the text first, then the links');
  assert.deepEqual(w.banner.children.filter(c => typeof c !== 'string').map(c => c.textContent), ['Reload', 'Save anyway']);
  assert.equal(w.banner.children[1].href, '', 'reload');
  assert.deepEqual(w.location.assigned, []);
  w.banner.children[3].listeners.click();
  await settle();
  assert.equal(JSON.parse(w.sent[1][1].body).version, 5);
  assert.deepEqual(w.location.assigned, ['/expenses/7?saved=1']);
});

test('a 409 for another field than the version is the server\'s own text, not the stale banner', async () => {
  const w = formWorld({ dataset: { id: '7', version: '3' }, answer: () => ({ status: 409, json: async () => ({ error: 'Deleted already.', field: 'id' }) }) });
  await w.submit();
  assert.equal(w.banner.textContent, 'Deleted already.');
  assert.equal(w.banner.children.length, 0);
});

test('the script does nothing on a page without the form', () => {
  const calls = run(['lib/api.js', 'lib/form.js', 'lib/money.js', 'lib/period.js', 'lib/split.js', 'lib/repeat.js', 'lib/schedule.js', 'expense-form.js'], { document: { getElementById: () => null }, location: {}, crypto: {} });
  assert.ok(calls);
});

/** The page of one expense: the delete dialog and the restore form. */
function detailWorld({ answer }) {
  const dialog = element({ opened: 0, closed: 0, showModal() { this.opened += 1; }, close() { this.closed += 1; } });
  const make = (dataset) => {
    const f = fakeForm({ names: ['x'], dataset });
    return f;
  };
  const del = make({ id: '7', version: '3', next: '/expenses?month=2026-12&deleted=7' });
  const res = make({ id: '7', version: '4', next: '/expenses/7' });
  const open = element();
  const cancel = element();
  const sent = [];
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  const byId = id => ({ 'delete-dialog': dialog, 'delete-form': del.form, 'restore-form': res.form, 'delete-open': open, 'delete-cancel': cancel })[id] ?? null;
  run(['lib/api.js', 'lib/form.js', 'expense-restore.js', 'expense-detail.js'], {
    document: { getElementById: byId, createElement: del.document.createElement },
    fetch: async (url, options) => { sent.push([url, options]); return answer(); },
    location,
  });
  return { dialog, del, res, open, cancel, sent, location };
}

test('the delete dialog opens, cancels, and sends the remove with the version of the page', async () => {
  const w = detailWorld({ answer: () => ({ status: 200, json: async () => ({}) }) });
  w.del.banner.textContent = 'old error';
  w.del.banner.hidden = false;
  w.open.listeners.click();
  assert.equal(w.dialog.opened, 1);
  assert.equal(w.del.banner.hidden, true, 'an error of an earlier try is gone');
  w.cancel.listeners.click();
  assert.equal(w.dialog.closed, 1);
  let prevented = false;
  await w.del.form.listeners.submit({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual([w.sent[0][0], w.sent[0][1].method, JSON.parse(w.sent[0][1].body)], ['/api/expenses/7/remove', 'POST', { version: 3 }]);
  assert.deepEqual(w.location.assigned, ['/expenses?month=2026-12&deleted=7']);
});

test('a refused delete says why in the dialog and stays on the page', async () => {
  for (const [status, data, text] of [[409, { error: 'Changed meanwhile.', field: 'version', current: 4 }, 'Changed meanwhile.'], [500, {}, 'Server error.'], [0, null, 'No connection.']]) {
    const w = detailWorld({ answer: () => { if (status === 0) throw new TypeError('network'); return { status, json: async () => data }; } });
    await w.del.form.listeners.submit({ preventDefault() {} });
    assert.equal(w.del.banner.textContent, text, String(status));
    assert.deepEqual(w.location.assigned, [], String(status));
    assert.equal(w.del.submit.disabled, false);
  }
});

test('the restore button sends the restore with the version of the page and goes to the expense', async () => {
  const w = detailWorld({ answer: () => ({ status: 200, json: async () => ({}) }) });
  await w.res.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual([w.sent[0][0], JSON.parse(w.sent[0][1].body)], ['/api/expenses/7/restore', { version: 4 }]);
  assert.deepEqual(w.location.assigned, ['/expenses/7']);
  const refused = detailWorld({ answer: () => ({ status: 409, json: async () => ({ error: 'Month closed.', field: 'day' }) }) });
  await refused.res.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(refused.res.banner.textContent, 'Month closed.');
  assert.deepEqual(refused.location.assigned, []);
});

test('detail.js does not fail on a page without its controls', () => {
  run(['lib/api.js', 'lib/form.js', 'expense-restore.js', 'expense-detail.js'], { document: { getElementById: () => null }, location: {} });
});

test('"Undo" on the list restores with the version of the delete and goes on to the list', async () => {
  const sent = [];
  const box = fakeForm({ names: ['x'], dataset: { id: '7', version: '4', next: '/expenses?month=2026-12' } });
  const undo = element();
  const location = { assigned: [], assign(url) { this.assigned.push(url); } };
  let answer = { status: 200, json: async () => ({}) };
  run(['lib/api.js', 'lib/form.js', 'expense-restore.js', 'expenses.js'], {
    document: { getElementById: id => ({ 'undo-box': box.form, undo })[id] ?? null, createElement: box.document.createElement },
    fetch: async (url, options) => { sent.push([url, options]); return answer; },
    location,
  });
  undo.listeners.click();
  await settle();
  assert.deepEqual([sent[0][0], sent[0][1].method, JSON.parse(sent[0][1].body)], ['/api/expenses/7/restore', 'POST', { version: 4 }]);
  assert.deepEqual(location.assigned, ['/expenses?month=2026-12']);
  answer = { status: 409, json: async () => ({ error: 'Month closed.', field: 'day' }) };
  undo.listeners.click();
  await settle();
  assert.equal(box.banner.textContent, 'Month closed.');
  assert.equal(location.assigned.length, 1);
});

/** Records which element takes the focus, by name, for the fields of a form world. */
function watchFocus(w) {
  const focused = [];
  for (const [name, el] of Object.entries(w.fields)) el.focus = () => focused.push(name);
  w.button.focus = () => focused.push('submit');
  return focused;
}

const REQUIRED = { msgAmount: 'Amount?', msgPurpose: 'Purpose?', msgPaidBy: 'Payer?', msgDay: 'Day?', msgCategory: 'Category?', msgMembers: 'Members.' };

test('Save with several required fields missing shows every one of them at once, sends nothing, and focuses the first', async () => {
  const w = formWorld({ dataset: REQUIRED, values: { amount: '', purpose: '  ', category: '' } });
  const focused = watchFocus(w);
  await w.submit();
  assert.equal(w.sent.length, 0, 'nothing is sent while the form is incomplete');
  assert.deepEqual(['amount', 'purpose', 'category'].map(n => w.slots[`${n}-error`].textContent), ['Amount?', 'Purpose?', 'Category?']);
  assert.deepEqual(['amount', 'purpose', 'category'].map(n => w.fields[n].attributes['aria-invalid']), ['true', 'true', 'true']);
  assert.deepEqual(['day', 'paid_by'].map(n => w.fields[n].attributes['aria-invalid']), [undefined, undefined], 'what is filled in stays unmarked');
  assert.deepEqual(focused, ['amount'], 'the first invalid field takes the focus');
  // The person fixes some of it: the old marks go and only what is still wrong stays.
  w.fields.amount.value = '12.50';
  w.fields.purpose.value = 'Example_Coop';
  await w.submit();
  assert.equal(w.sent.length, 0);
  assert.equal(w.fields.amount.attributes['aria-invalid'], undefined);
  assert.equal(w.slots['amount-error'].hidden, true);
  assert.deepEqual(focused, ['amount', 'category']);
  w.fields.category.value = 'groceries';
  await w.submit();
  assert.equal(w.sent.length, 1, 'once complete it is sent');
});

test('an amount that cannot be read, a payer who is not in the form and nobody in the split are caught before sending', async () => {
  const w = formWorld({ dataset: REQUIRED, values: { amount: '18.', paid_by: '9' } });
  w.fields.split = w.split;
  const focused = watchFocus(w);
  w.byId('part-1').checked = false;
  w.byId('part-2').checked = false;
  await w.submit();
  assert.equal(w.sent.length, 0);
  assert.equal(w.slots['amount-error'].textContent, 'Amount?', '"18." is not an amount, and the field says so');
  assert.equal(w.slots['paid_by-error'].textContent, 'Payer?');
  assert.equal(w.extra['split-error'].textContent, 'Members.');
  assert.equal(w.split.attributes['aria-invalid'], 'true');
  assert.deepEqual(focused, ['amount']);
  const noDay = formWorld({ dataset: REQUIRED, values: { day: '' } });
  await noDay.submit();
  assert.equal(noDay.slots['day-error'].textContent, 'Day?', 'a date field the browser left empty');
  assert.equal(noDay.sent.length, 0);
  const zero = formWorld({ dataset: REQUIRED, values: { amount: '0' } });
  await zero.submit();
  assert.equal(zero.sent.length, 0, 'an amount of 0 is no booking');
});

test('a split that does not add up is refused before sending, in the words of the live warning, and marks the split', async () => {
  const w = formWorld({ members: [[1, 'Luca'], [2, 'Mara'], [3, 'Noah']], mode: 'percent', values: { amount: '100.00' } });
  w.fields.split = w.split;
  const focused = watchFocus(w);
  // A fieldset cannot take the focus: its first control does.
  w.split.tagName = 'FIELDSET';
  w.split.querySelector = () => ({ focus: () => focused.push('first control of the split') });
  w.byId('mode-percent').listeners.click();
  for (const [id, value] of [[1, '50'], [2, '30'], [3, '30']]) w.type(`percent-${id}`, value);
  await w.submit();
  assert.equal(w.sent.length, 0);
  assert.equal(w.extra['split-error'].textContent, 'Percent sum.');
  assert.equal(w.split.attributes['aria-invalid'], 'true');
  assert.deepEqual(focused, ['first control of the split']);
  // Typing again takes the mark away with the warning.
  w.type('percent-3', '20');
  assert.equal(w.split.attributes['aria-invalid'], undefined);
});

test('after a refusal by the server the focus goes to the field it names, and without a field the submit button gets it back', async () => {
  const named = formWorld({ answer: () => ({ status: 400, json: async () => ({ error: 'Choose a category.', field: 'category' }) }) });
  const focused = watchFocus(named);
  await named.submit();
  assert.deepEqual(focused.filter(n => n !== 'submit'), ['category']);
  assert.equal(focused.at(-1), 'category', 'the field has the last word');
  const general = formWorld({ answer: () => ({ status: 503, json: async () => ({}) }) });
  general.active.current = general.button;
  general.button.type = 'submit';
  const back = watchFocus(general);
  await general.submit();
  assert.deepEqual(back, ['submit'], 'a disabled button loses the focus, so it is given back');
});

// ---- the period of an expense ---------------------------------------------------

/** Ticks the box of the period and types its two days. */
function typePeriod(w, from, to) {
  w.byId('period-on').checked = true;
  w.byId('period-on').listeners.input();
  w.type('period_from', from);
  w.type('period_to', to);
}

/** The owner's example: 777.00 over 365 days, Mara in the household for 186 of them. */
const INTERNET = { values: { amount: '777.00' }, period: true, dataset: { stays: JSON.stringify({ 1: { moved_in: null, moved_out: null }, 2: { moved_in: '2026-10-01', moved_out: null } }) } };

test('a period weighs each person by their days: the shares, the days of each and the months it is spread over', () => {
  const w = formWorld(INTERNET);
  assert.equal(w.byId('period-fields').hidden, true, 'the days show only when the box is ticked');
  typePeriod(w, '2026-04-05', '2027-04-04');
  assert.equal(w.byId('period-fields').hidden, false);
  assert.deepEqual(w.preview().shares, [[1, '579.03'], [2, '197.97']]);
  assert.deepEqual([w.byId('days-1').textContent, w.byId('days-2').textContent], ['365 von 365 Tagen', '186 von 365 Tagen']);
  assert.equal(w.byId('days-1').hidden, false);
  const months = w.byId('period-months-list').children;
  assert.equal(months.length, 13, 'April 2026 to April 2027');
  assert.equal(w.byId('period-months').hidden, false);
  assert.match(months[0].children[0].textContent, /2026/);
  // Each month names both people and what they carry in it.
  assert.match(months[0].children[1].textContent, /^Luca \d+\.\d\d$/);
  const total = months.reduce((sum, item) => sum + Number(item.children[1].textContent.split(' ')[1]), 0);
  assert.equal(total.toFixed(2), '579.03', 'the months of a person add up to the share');
  // Switching the box off gives the plain split back, with no days and no months.
  w.byId('period-on').checked = false;
  w.byId('period-on').listeners.input();
  assert.deepEqual(w.preview().shares, [[1, '388.50'], [2, '388.50']]);
  assert.equal(w.byId('days-1').hidden, true);
  assert.equal(w.byId('period-months').hidden, true);
  assert.equal(w.byId('period-fields').hidden, true);
});

test('a period that cannot be used says why and the preview waits; two empty days say nothing until Save', async () => {
  const w = formWorld(INTERNET);
  w.byId('period-on').checked = true;
  w.byId('period-on').listeners.input();
  assert.equal(w.slots['period-error'].hidden, true, 'nothing is said before a day is typed');
  assert.equal(w.preview().shares.length, 2, 'the plain split shows meanwhile');
  w.type('period_from', '2026-04-05');
  assert.equal(w.slots['period-error'].textContent, 'Incomplete.');
  assert.deepEqual(w.preview().shares, []);
  assert.equal(w.preview().hint, true);
  w.type('period_to', '2026-04-04');
  assert.equal(w.slots['period-error'].textContent, 'Order.');
  w.type('period_to', '2026-02-30');
  assert.equal(w.slots['period-error'].textContent, 'Day.');
  w.type('period_to', '2040-01-01');
  assert.equal(w.slots['period-error'].textContent, 'Long.');
  w.type('period_to', '2026-05-04');
  assert.equal(w.slots['period-error'].hidden, true, 'a good period takes the text away');
  // Save with a ticked box and no days is refused on the period, and nothing is sent.
  w.type('period_from', '');
  w.type('period_to', '');
  await w.submit();
  assert.equal(w.sent.length, 0);
  assert.equal(w.slots['period-error'].textContent, 'Incomplete.');
  assert.equal(w.byId('period').attributes['aria-invalid'], 'true');
});

test('a fixed split may have a period: the box stays on, the note says what it means, the amounts are sent with the period and no days are shown', async () => {
  const w = formWorld({ ...INTERNET, members: [[1, 'Luca'], [2, 'Mara']] });
  typePeriod(w, '2026-04-05', '2027-04-04');
  w.byId('mode-fixed').listeners.click();
  assert.equal(w.byId('period-on').disabled, false);
  assert.equal(w.byId('period-fixed-hint').hidden, false, 'the note says that the amounts are for the whole period');
  assert.equal(w.byId('period-fields').hidden, false);
  w.type('fixed-1', '100.00');
  await w.submit();
  assert.deepEqual(plain(w.body().period), { from: '2026-04-05', to: '2027-04-04' });
  assert.deepEqual(plain(w.body().split.fixed), { 1: 10000 });
  assert.equal(w.byId('days-1').hidden, true, 'a fixed amount has no days of a stay');
  assert.deepEqual(w.preview().shares, [[1, '100.00'], [2, '677.00']], 'the amounts are the typed ones, the rest to the other person');
  w.byId('mode-equal').listeners.click();
  assert.equal(w.byId('period-fixed-hint').hidden, true);
  assert.equal(w.byId('period-fields').hidden, false, 'the days stay as they were typed');
});

test('a period is sent with the booking', async () => {
  const w = formWorld(INTERNET);
  typePeriod(w, '2026-04-05', '2027-04-04');
  await w.submit();
  assert.deepEqual(plain(w.body().period), { from: '2026-04-05', to: '2027-04-04' });
});

// ---- a repeating expense ----------------------------------------------------------

test('a repeating expense sends its schedule instead of a day and a period, to the API of the entries', async () => {
  const w = formWorld({ repeating: true, values: { first_day: '2026-12-01', day_of_month: '31', interval_months: '3', last_day: '2027-12-31' }, answer: () => ({ status: 201, json: async () => ({ id: 7 }) }) });
  await w.submit();
  const [url, options] = w.sent[0];
  assert.equal(url, '/api/repeating');
  assert.equal(options.method, 'POST');
  assert.deepEqual(plain(w.body()), {
    amount: 2315, purpose: 'Example_Coop', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] },
    first_day: '2026-12-01', last_day: '2027-12-31', day_of_month: 31, interval_months: 3, weekend: 'on', period_of: '', approx: false, direct: false, kind: 'expense', client_id: 'Example-uuid-00000001',
  });
  assert.deepEqual(w.location.assigned, ['/repeating/7?saved=1']);
});

test('a repeating expense: empty last day and day of month are null, an edit is a PUT with the version, and an answer without id goes to the list', async () => {
  const w = formWorld({ repeating: true, dataset: { id: '5', version: '2' }, answer: () => ({ status: 200, json: async () => ({}) }) });
  await w.submit();
  assert.equal(w.sent[0][0], '/api/repeating/5');
  assert.equal(w.sent[0][1].method, 'PUT');
  const body = plain(w.body());
  assert.deepEqual([body.last_day, body.day_of_month, body.version, body.client_id], [null, null, 2, undefined]);
  assert.deepEqual(w.location.assigned, ['/repeating?saved=1']);
});

test('a repeating expense with a wrong schedule is refused before anything is sent, under the field', async () => {
  const w = formWorld({ repeating: true, values: { first_day: '' } });
  await w.submit();
  assert.equal(w.sent.length, 0);
  assert.equal(w.slots['first_day-error'].textContent, 'First day.');
  const odd = formWorld({ repeating: true, values: { day_of_month: 'x' } });
  await odd.submit();
  assert.equal(odd.slots['day_of_month-error'].textContent, 'Day of month.');
  const back = formWorld({ repeating: true, values: { last_day: '2020-01-01' } });
  await back.submit();
  assert.equal(back.slots['last_day-error'].textContent, 'Last day.');
  const gap = formWorld({ repeating: true, values: { interval_months: '5' } });
  await gap.submit();
  assert.equal(gap.slots['interval_months-error'].textContent, 'Interval.');
});

// ----- the receipt photo hook (public/receipt.js sets `form.afterSave`) ----------

test('a saved new expense calls the receipt hook with its id and version, and goes on to the list; a failed photo goes to the expense page', async () => {
  const w = formWorld({ answer: () => ({ status: 201, json: async () => ({ id: 7, version: 1, day: '2026-12-04' }) }) });
  const asked = [];
  w.form.afterSave = async arg => { asked.push(arg); return 'ok'; };
  await w.submit();
  assert.deepEqual(plain(asked), [{ id: 7, version: 1 }]);
  assert.deepEqual(w.location.assigned, ['/expenses?month=2026-12&saved=1']);
  w.form.dataset.clientId = undefined;
  const failing = formWorld({ answer: () => ({ status: 201, json: async () => ({ id: 8, version: 1, day: '2026-12-04' }) }) });
  failing.form.afterSave = async () => 'failed';
  await failing.submit();
  assert.deepEqual(failing.location.assigned, ['/expenses/8?saved=1&receipt=failed'], 'the expense is saved, and the page says the photo is not');
  const nothing = formWorld({ answer: () => ({ status: 201, json: async () => ({ id: 9, version: 1, day: '2026-12-04' }) }) });
  nothing.form.afterSave = async () => null;
  await nothing.submit();
  assert.deepEqual(nothing.location.assigned, ['/expenses?month=2026-12&saved=1'], 'no photo, nothing changes');
});

test('an edit calls the hook with the version the save answered, and an expense that was not saved never calls it', async () => {
  const edit = formWorld({ dataset: { id: '5', version: '2' }, answer: () => ({ status: 200, json: async () => ({ id: 5, version: 3, day: '2026-12-04' }) }) });
  const asked = [];
  edit.form.afterSave = async arg => { asked.push(arg); return 'ok'; };
  await edit.submit();
  assert.deepEqual(plain(asked), [{ id: 5, version: 3 }]);
  assert.deepEqual(edit.location.assigned, ['/expenses/5?saved=1']);
  const refused = formWorld({ answer: () => ({ status: 400, json: async () => ({ error: 'Bad.', field: 'amount' }) }) });
  let called = 0;
  refused.form.afterSave = async () => { called += 1; return 'ok'; };
  await refused.submit();
  assert.equal(called, 0);
  assert.deepEqual(refused.location.assigned, []);
  // A repeating entry has no receipt, whatever the form holds.
  const entry = formWorld({ repeating: true, answer: () => ({ status: 201, json: async () => ({ id: 7 }) }) });
  entry.form.afterSave = async () => { called += 1; return 'failed'; };
  await entry.submit();
  assert.equal(called, 0);
  assert.deepEqual(entry.location.assigned, ['/repeating/7?saved=1']);
});

test('finishing the shopping: when fewer items were taken off than were named, the person lands on the expense that says how many stayed', async () => {
  const answer = finished => () => ({ status: 201, json: async () => ({ id: 9, day: '2026-12-04', finished }) });
  const some = formWorld({ dataset: { finish: '1,2,3' }, answer: answer([1, 3]) });
  await some.submit();
  assert.deepEqual(some.location.assigned, ['/expenses/9?saved=1&left=1']);
  const all = formWorld({ dataset: { finish: '1,2,3' }, answer: answer([1, 2, 3]) });
  await all.submit();
  assert.deepEqual(all.location.assigned, ['/expenses?month=2026-12&saved=1'], 'nothing stayed: the usual place');
});

test('a fixed cost that each person pays directly has no debt sentence, and the preview follows the payment mode', () => {
  const w = formWorld({ repeating: true });
  w.type('amount', '23.15');
  assert.deepEqual(w.preview().owes, ['Mara schuldet dir CHF 11.57']);
  w.type('pay', 'direct');
  assert.equal(w.byId('payer-field').hidden, true);
  assert.deepEqual(w.preview().shares, [[1, '11.58'], [2, '11.57']], 'the shares stay');
  assert.deepEqual(w.preview().owes, [], 'nobody owes a payer that is not there');
  w.type('pay', 'person');
  assert.deepEqual(w.preview().owes, ['Mara schuldet dir CHF 11.57']);
});
