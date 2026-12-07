// The scripts of the calendar pages (public/calendar-form.js, calendar-detail.js,
// calendar-restore.js, calendar-feed.js), run in a node:vm context with a fake
// document, fetch and location, the way expense-scripts.test.mjs runs the
// expense ones. What is checked is what the scripts send and show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, fakeForm, plain, run, settle } from './fixtures/dom.mjs';

const ORIGIN = 'https://hushaut.example.com';
const TOKEN = 'T'.repeat(43);

/** A fetch that records its calls and answers from `answer`. */
function network(answer) {
  const sent = [];
  const fetch = async (url, options) => {
    sent.push([url, options]);
    const { status, data } = answer(url, options);
    return { status, json: async () => data };
  };
  return { sent, fetch, body: () => JSON.parse(sent.at(-1)[1].body) };
}

const location = () => ({ origin: ORIGIN, assigned: [], assign(url) { this.assigned.push(url); } });
const crypto = () => ({ n: 0, randomUUID() { this.n += 1; return `Example-uuid-${String(this.n).padStart(8, '0')}`; } });

const FIELDS = ['title', 'category', 'place', 'note', 'start_day', 'start_time', 'end_day', 'end_time', 'recurrence', 'recur_until', 'members'];

/** The event form as the server writes it, with the people `[1, 2]`. */
function formWorld({ answer = () => ({ status: 201, data: { id: 7 } }), dataset = {}, values = {}, ticked = [], allDay = false } = {}) {
  const page = fakeForm({
    names: FIELDS,
    values: { title: 'Example_Bins', category: 'appointment', place: '', note: '', start_day: '2026-12-10', start_time: '18:00', end_day: '2026-12-10', end_time: '19:00', recurrence: 'none', recur_until: '', ...values },
    dataset: { members: '1,2', msgTitle: 'Title needed.', msgDay: 'Day needed.', msgTime: 'Time needed.', msgStale: 'Stale.', msgSaveAnyway: 'Save anyway', ...dataset },
  });
  const extra = {
    all_day: element({ checked: allDay }),
    'until-box': element({ hidden: true }),
    'member-1': element({ checked: ticked.includes(1) }),
    'member-2': element({ checked: ticked.includes(2) }),
  };
  const timeBoxes = [element({ hidden: false }), element({ hidden: false })];
  // The kind is a group of radio buttons: the script asks the form for the chosen one.
  const realQuery = page.form.querySelector;
  page.form.querySelector = selector => (selector === 'input[name="category"]:checked' ? { value: page.fields.category.value } : realQuery(selector));
  const real = page.form.querySelectorAll;
  page.form.querySelectorAll = selector => (selector === '[data-time]' ? timeBoxes : real(selector));
  const byId = id => page.fields[id] ?? page.slots[id] ?? extra[id] ?? (id === 'event-form' ? page.form : null);
  const net = network(answer);
  const loc = location();
  const active = { current: null };
  run(['lib/api.js', 'lib/form.js', 'calendar-form.js'], {
    document: { body: { dataset: { base: '/h/1' } }, getElementById: byId, createElement: page.document.createElement, get activeElement() { return active.current; } },
    fetch: net.fetch,
    location: loc,
    crypto: crypto(),
  });
  const submit = async () => {
    await page.form.listeners.submit({ preventDefault() {} });
    await settle();
  };
  return { ...page, extra, byId, timeBoxes, net, loc, submit };
}

test('the form sends the fields as they stand, with a client id, and goes to the new event', async () => {
  const w = formWorld({ ticked: [2], values: { place: 'Example_Place', note: 'Example_Note' } });
  await w.submit();
  assert.deepEqual(plain(w.net.body()), {
    title: 'Example_Bins', category: 'appointment', place: 'Example_Place', note: 'Example_Note', start_day: '2026-12-10', end_day: '2026-12-10', start_time: '18:00', end_time: '19:00', recurrence: 'none', recur_until: null, members: [2], client_id: 'Example-uuid-00000001',
  });
  assert.equal(w.net.sent.at(-1)[0], '/h/1/api/events');
  assert.equal(w.net.sent.at(-1)[1].method, 'POST');
  assert.equal(w.net.sent.at(-1)[1].headers['x-requested-with'], 'XMLHttpRequest');
  assert.deepEqual(w.loc.assigned, ['/h/1/calendar/7?saved=1']);
});

test('nobody ticked sends an empty list, which the server reads as everybody', async () => {
  const w = formWorld();
  await w.submit();
  assert.deepEqual(plain(w.net.body().members), []);
});

test('an all-day event sends no times and hides them, and a repetition sends its last day and shows the field', async () => {
  const w = formWorld({ allDay: true, values: { recurrence: 'weekly', recur_until: '2027-01-31' } });
  assert.deepEqual(w.timeBoxes.map(b => b.hidden), [true, true], 'the times are hidden at the start');
  assert.equal(w.extra['until-box'].hidden, false, 'the last day shows for a repetition');
  await w.submit();
  const sent = w.net.body();
  assert.deepEqual([sent.start_time, sent.end_time, sent.recurrence, sent.recur_until], [null, null, 'weekly', '2027-01-31']);
  // Switching the box shows the times again, and "never" hides the last day and sends none.
  w.extra.all_day.checked = false;
  w.extra.all_day.listeners.input();
  assert.deepEqual(w.timeBoxes.map(b => b.hidden), [false, false]);
  w.fields.recurrence.value = 'none';
  w.fields.recurrence.listeners.input();
  assert.equal(w.extra['until-box'].hidden, true);
  await w.submit();
  assert.deepEqual([w.net.body().start_time, w.net.body().recur_until], ['18:00', null]);
});

test('an end before the start moves to the start, and an end after it stays', () => {
  const w = formWorld();
  w.fields.start_day.value = '2026-12-12';
  w.fields.start_day.listeners.input();
  assert.equal(w.fields.end_day.value, '2026-12-12');
  w.fields.end_day.value = '2026-12-14';
  w.fields.start_day.value = '2026-12-13';
  w.fields.start_day.listeners.input();
  assert.equal(w.fields.end_day.value, '2026-12-14');
});

test('a form with a missing title, day or time sends nothing, says what is missing and puts the focus on the first', async () => {
  const w = formWorld({ values: { title: '  ', start_day: '', start_time: '' } });
  let focused = null;
  w.fields.title.focus = () => { focused = 'title'; };
  await w.submit();
  assert.equal(w.net.sent.length, 0);
  assert.equal(w.slots['title-error'].textContent, 'Title needed.');
  assert.equal(w.slots['start_day-error'].textContent, 'Day needed.');
  assert.equal(w.slots['start_time-error'].textContent, 'Time needed.');
  assert.equal(w.slots['end_day-error'].hidden, true);
  assert.equal(focused, 'title');
  // An all-day event needs no times.
  const day = formWorld({ allDay: true, values: { start_time: '', end_time: '' } });
  await day.submit();
  assert.equal(day.net.sent.length, 1);
});

test('a retry after a lost answer sends the same client id, and the next event a new one', async () => {
  let n = 0;
  const w = formWorld({ answer: () => { n += 1; return n === 1 ? { status: 500, data: null } : { status: 201, data: { id: 3 } }; } });
  await w.submit();
  assert.equal(w.banner.textContent, 'Server error.');
  await w.submit();
  assert.deepEqual(w.net.sent.map(([, o]) => JSON.parse(o.body).client_id), ['Example-uuid-00000001', 'Example-uuid-00000001']);
  assert.deepEqual(w.loc.assigned, ['/h/1/calendar/3?saved=1']);
});

test('an edit sends the version and no client id, and a stale answer offers "save anyway" with the stored version', async () => {
  let n = 0;
  const w = formWorld({
    dataset: { id: '7', version: '2', msgReload: 'Reload' },
    answer: () => { n += 1; return n === 1 ? { status: 409, data: { error: 'Stale', field: 'version', current: 5 } } : { status: 200, data: { id: 7 } }; },
  });
  await w.submit();
  assert.equal(w.net.sent[0][0], '/h/1/api/events/7');
  assert.equal(w.net.sent[0][1].method, 'PUT');
  assert.deepEqual([w.net.body().version, 'client_id' in w.net.body()], [2, false]);
  assert.equal(w.banner.hidden, false);
  assert.ok(w.banner.textContent.startsWith('Stale.'));
  // The banner puts a space before each link.
  const [reload, anyway] = w.banner.children.filter(child => typeof child !== 'string' && child.tag);
  assert.deepEqual([reload.textContent, anyway.textContent], ['Reload', 'Save anyway']);
  anyway.listeners.click();
  await settle();
  assert.equal(w.net.body().version, 5);
  assert.deepEqual(w.loc.assigned, ['/h/1/calendar/7?saved=1']);
});

test('a refusal that names a field goes under that field', async () => {
  const w = formWorld({ answer: () => ({ status: 400, data: { error: 'Write a title.', field: 'title' } }) });
  await w.submit();
  assert.equal(w.slots['title-error'].textContent, 'Write a title.');
  assert.deepEqual(w.loc.assigned, []);
});

/** The page of one event: the delete dialog and its form, or the restore form. */
function detailWorld({ answer = () => ({ status: 200, data: {} }), deleted = false } = {}) {
  const dialog = element({ shown: 0, closed: 0, showModal() { this.shown += 1; }, close() { this.closed += 1; } });
  const slot = element({ hidden: true });
  const page = fakeForm({ names: [], dataset: { id: '7', version: '3', next: '/h/1/calendar?month=2026-12&day=2026-12-10&deleted=7' } });
  const open = element();
  const cancel = element();
  const ids = deleted ? { 'restore-form': page.form } : { 'delete-dialog': dialog, 'delete-form': page.form, 'delete-open': open, 'delete-cancel': cancel };
  const net = network(answer);
  const loc = location();
  run(['lib/api.js', 'lib/form.js', 'calendar-restore.js', 'calendar-detail.js'], {
    document: { body: { dataset: { base: '/h/1' } }, getElementById: id => ids[id] ?? null, createElement: page.document.createElement, activeElement: null },
    fetch: net.fetch,
    location: loc,
  });
  return { ...page, dialog, open, cancel, slot, net, loc, submit: async () => { await page.form.listeners.submit({ preventDefault() {} }); await settle(); } };
}

test('the delete dialog opens and closes, and a confirmed delete sends the version and goes on to the month with the undo line', async () => {
  const w = detailWorld();
  w.open.listeners.click();
  assert.equal(w.dialog.shown, 1);
  w.cancel.listeners.click();
  assert.equal(w.dialog.closed, 1);
  await w.submit();
  assert.equal(w.net.sent[0][0], '/h/1/api/events/7/remove');
  assert.deepEqual(w.net.body(), { version: 3 });
  assert.deepEqual(w.loc.assigned, ['/h/1/calendar?month=2026-12&day=2026-12-10&deleted=7']);
});

test('a refused delete shows the server\'s text and stays', async () => {
  const w = detailWorld({ answer: () => ({ status: 409, data: { error: 'Already deleted.', field: 'id' } }) });
  await w.submit();
  assert.equal(w.banner.textContent, 'Already deleted.');
  assert.deepEqual(w.loc.assigned, []);
});

test('the restore form of a deleted event posts the restore and goes on', async () => {
  const w = detailWorld({ deleted: true });
  await w.submit();
  assert.equal(w.net.sent[0][0], '/h/1/api/events/7/restore');
  assert.deepEqual(w.net.body(), { version: 3 });
  assert.deepEqual(w.loc.assigned, ['/h/1/calendar?month=2026-12&day=2026-12-10&deleted=7']);
});

test('the undo line of the month view posts the restore, and says why when it fails', async () => {
  for (const [status, data, expectedGo] of [[200, {}, 1], [409, { error: 'Not deleted.' }, 0]]) {
    const box = fakeForm({ names: [], dataset: { id: '7', version: '4', next: '/h/1/calendar?month=2026-12&day=2026-12-10' } });
    const undo = element();
    const ids = { 'undo-box': box.form, undo };
    const net = network(() => ({ status, data }));
    const loc = location();
    run(['lib/api.js', 'lib/form.js', 'calendar-restore.js'], { document: { body: { dataset: { base: '/h/1' } }, getElementById: id => ids[id] ?? null, createElement: box.document.createElement }, fetch: net.fetch, location: loc });
    undo.listeners.click();
    await settle();
    assert.equal(net.sent[0][0], '/h/1/api/events/7/restore');
    assert.deepEqual(net.body(), { version: 4 });
    assert.equal(loc.assigned.length, expectedGo);
    if (!expectedGo) assert.equal(box.banner.textContent, 'Not deleted.');
  }
});

/** The subscription page. `clipboard` is what navigator offers; `copy` is the old command. */
function feedWorld({ answer, clipboard, execCommand } = {}) {
  const ids = {};
  for (const name of ['feed-create', 'feed-rotate', 'feed-off', 'feed-copy', 'confirm-cancel', 'confirm-yes', 'confirm-text', 'feed-state', 'feed-copied', 'feed-lost', 'sub-google', 'sub-apple', 'sub-outlook-live', 'sub-outlook-work']) ids[name] = element();
  ids['feed-rotate'].hidden = true;
  ids['feed-off'].hidden = true;
  ids['feed-copied'].hidden = true;
  ids['feed-result'] = element({ hidden: true });
  ids['feed_url'] = element({ value: '', focused: 0, selected: 0, focus() { this.focused += 1; }, select() { this.selected += 1; } });
  ids['confirm-dialog'] = element({ shown: 0, closed: 0, showModal() { this.shown += 1; }, close() { this.closed += 1; } });
  const page = fakeForm({ names: [], dataset: { msgCopied: 'Copied.', msgConfirmRotate: 'Rotate?', msgConfirmOff: 'Off?', calendarName: 'hushaut' } });
  ids['feed-box'] = page.form;
  const net = network(answer ?? (() => ({ status: 201, data: { token: TOKEN } })));
  const loc = location();
  run(['lib/api.js', 'lib/form.js', 'lib/subscribe.js', 'calendar-feed.js'], {
    document: { body: { dataset: { base: '/h/1' } }, getElementById: id => ids[id] ?? null, createElement: page.document.createElement, execCommand },
    navigator: { clipboard },
    fetch: net.fetch,
    location: loc,
  });
  return { ...page, ids, net, loc };
}

test('creating a link shows it once, built from the page\'s origin, selected, and switches to the buttons of a link that exists', async () => {
  const w = feedWorld();
  w.ids['feed-create'].listeners.click();
  await settle();
  assert.equal(w.net.sent[0][0], '/h/1/api/calendar/feed');
  assert.equal(w.net.sent[0][1].method, 'POST');
  assert.equal(w.ids.feed_url.value, `${ORIGIN}/cal/${TOKEN}.ics`);
  assert.deepEqual([w.ids.feed_url.focused, w.ids.feed_url.selected], [1, 1]);
  assert.equal(w.ids['feed-result'].hidden, false);
  assert.deepEqual(['feed-create', 'feed-rotate', 'feed-off'].map(id => w.ids[id].hidden), [true, false, false]);
});

test('a new link sets the address of each way in, on the buttons only, and hides the "no link at hand" note', async () => {
  const w = feedWorld();
  w.ids['feed-lost'].hidden = false;
  w.ids['feed-create'].listeners.click();
  await settle();
  const url = `${ORIGIN}/cal/${TOKEN}.ics`;
  const webcal = `webcal://hushaut.example.com/cal/${TOKEN}.ics`;
  assert.equal(w.ids['sub-google'].attributes.href, `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`);
  assert.equal(w.ids['sub-apple'].attributes.href, webcal);
  assert.equal(w.ids['sub-outlook-live'].attributes.href, `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}&name=hushaut`);
  assert.equal(w.ids['sub-outlook-work'].attributes.href, `https://outlook.office.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}&name=hushaut`);
  assert.equal(w.ids['feed-lost'].hidden, true);
  // Nothing was sent anywhere but to the app's own API, and no address went into the location.
  assert.deepEqual(w.net.sent.map(call => call[0]), ['/h/1/api/calendar/feed']);
  assert.deepEqual(w.loc.assigned, []);
});

test('a link that could not be made says why and shows none', async () => {
  const w = feedWorld({ answer: () => ({ status: 500, data: null }) });
  w.ids['feed-create'].listeners.click();
  await settle();
  assert.equal(w.banner.textContent, 'Server error.');
  assert.equal(w.ids['feed-result'].hidden, true);
  assert.equal(w.ids.feed_url.value, '');
});

test('"new link" asks first, names what happens, and makes the link only after yes', async () => {
  const w = feedWorld({ answer: () => ({ status: 200, data: { token: TOKEN } }) });
  w.ids['feed-rotate'].textContent = 'New link';
  w.ids['feed-rotate'].listeners.click({ currentTarget: w.ids['feed-rotate'] });
  assert.equal(w.ids['confirm-text'].textContent, 'Rotate?');
  assert.equal(w.ids['confirm-yes'].textContent, 'New link');
  assert.equal(w.ids['confirm-dialog'].shown, 1);
  assert.equal(w.net.sent.length, 0, 'nothing is sent before yes');
  w.ids['confirm-cancel'].listeners.click();
  assert.equal(w.ids['confirm-dialog'].closed, 1);
  w.ids['confirm-yes'].listeners.click();
  await settle();
  assert.equal(w.net.sent.length, 0, 'a cancelled question is no yes');
  w.ids['feed-rotate'].listeners.click({ currentTarget: w.ids['feed-rotate'] });
  w.ids['confirm-yes'].listeners.click();
  await settle();
  assert.equal(w.net.sent.length, 1);
  // The Escape key closes the dialog and drops the question as well.
  w.ids['feed-rotate'].listeners.click({ currentTarget: w.ids['feed-rotate'] });
  w.ids['confirm-dialog'].listeners.close();
  w.ids['confirm-yes'].listeners.click();
  await settle();
  assert.equal(w.net.sent.length, 1);
  assert.equal(w.ids.feed_url.value, `${ORIGIN}/cal/${TOKEN}.ics`);
});

test('"turn off" asks first, then posts the removal and reloads the page, which shows no link', async () => {
  const w = feedWorld({ answer: () => ({ status: 200, data: { removed: true } }) });
  w.ids['feed-off'].textContent = 'Turn off';
  w.ids['feed-off'].listeners.click({ currentTarget: w.ids['feed-off'] });
  assert.equal(w.ids['confirm-text'].textContent, 'Off?');
  assert.equal(w.net.sent.length, 0);
  w.ids['confirm-yes'].listeners.click();
  await settle();
  assert.equal(w.net.sent[0][0], '/h/1/api/calendar/feed/remove');
  assert.deepEqual(w.loc.assigned, ['/h/1/calendar/feed']);
});

test('copy uses the clipboard, falls back to the selection, and says nothing when both are refused', async () => {
  const written = [];
  const viaClipboard = feedWorld({ clipboard: { writeText: async text => { written.push(text); } } });
  viaClipboard.ids.feed_url.value = 'https://example.com/x';
  viaClipboard.ids['feed-copy'].listeners.click();
  await settle();
  assert.deepEqual(written, ['https://example.com/x']);
  assert.deepEqual([viaClipboard.ids['feed-copied'].hidden, viaClipboard.ids['feed-copied'].textContent], [false, 'Copied.']);

  const commands = [];
  const fallback = feedWorld({ clipboard: { writeText: async () => { throw new Error('refused'); } }, execCommand: command => { commands.push(command); return true; } });
  fallback.ids['feed-copy'].listeners.click();
  await settle();
  assert.deepEqual(commands, ['copy']);
  assert.equal(fallback.ids.feed_url.selected, 1, 'the link is selected for the command');
  assert.equal(fallback.ids['feed-copied'].hidden, false);

  const refused = feedWorld({ clipboard: undefined, execCommand: () => { throw new Error('refused'); } });
  refused.ids['feed-copy'].listeners.click();
  await settle();
  assert.equal(refused.ids['feed-copied'].hidden, true);
  assert.equal(refused.ids.feed_url.selected, 1, 'the link stays selected for the person to copy by hand');
});

/** The detail page of one occurrence: the leave-out dialog and the way back, each a form of its own. */
function skipWorld({ answer = () => ({ status: 200, data: {} }) } = {}) {
  const dialog = element({ shown: 0, closed: 0, showModal() { this.shown += 1; }, close() { this.closed += 1; } });
  const dataset = { id: '7', version: '3', day: '2026-12-18', next: '/h/1/calendar?month=2026-12&day=2026-12-18' };
  const skip = fakeForm({ names: ['reason'], values: { reason: 'Example_Holiday' }, dataset });
  const unskip = fakeForm({ names: [], dataset });
  const open = element();
  const cancel = element();
  const ids = { 'skip-dialog': dialog, 'skip-form': skip.form, 'unskip-form': unskip.form, 'skip-open': open, 'skip-cancel': cancel, reason: skip.fields.reason };
  const net = network(answer);
  const loc = location();
  run(['lib/api.js', 'lib/form.js', 'calendar-restore.js', 'calendar-detail.js'], {
    document: { body: { dataset: { base: '/h/1' } }, getElementById: id => ids[id] ?? null, createElement: skip.document.createElement, activeElement: null },
    fetch: net.fetch,
    location: loc,
  });
  const submit = async form => { await form.listeners.submit({ preventDefault() {} }); await settle(); };
  return { dialog, open, cancel, skip, unskip, net, loc, submit };
}

test('the leave-out dialog opens and closes, and a confirmed one sends the version, the day and the reason, then goes to the day', async () => {
  const w = skipWorld();
  w.open.listeners.click();
  assert.equal(w.dialog.shown, 1);
  w.cancel.listeners.click();
  assert.equal(w.dialog.closed, 1);
  await w.submit(w.skip.form);
  assert.equal(w.net.sent[0][0], '/h/1/api/events/7/skip');
  assert.deepEqual(w.net.body(), { version: 3, day: '2026-12-18', reason: 'Example_Holiday' });
  assert.deepEqual(w.loc.assigned, ['/h/1/calendar?month=2026-12&day=2026-12-18']);
});

test('taking a day back sends the version and the day and no reason, and a refusal shows the server text and stays', async () => {
  const w = skipWorld();
  await w.submit(w.unskip.form);
  assert.equal(w.net.sent[0][0], '/h/1/api/events/7/unskip');
  assert.deepEqual(w.net.body(), { version: 3, day: '2026-12-18' });
  assert.equal(w.loc.assigned.length, 1);
  const refused = skipWorld({ answer: () => ({ status: 409, data: { error: 'Changed meanwhile.', field: 'version' } }) });
  await refused.submit(refused.skip.form);
  assert.equal(refused.skip.banner.textContent, 'Changed meanwhile.');
  assert.deepEqual(refused.loc.assigned, []);
});

/** The filter row: a live box with chip links, a fetch for the page and a parsed document to take the box from. */
function filterWorld({ answer = () => ({ ok: true, text: '' }), live = true } = {}) {
  const listeners = {};
  const chip = { dataset: { filter: 'cat-household' }, getAttribute: () => '/h/1/calendar/agenda?cat=household' };
  const focused = [];
  const box = element({
    replaced: null,
    replaceChildren(...nodes) { this.replaced = nodes; },
    querySelector: selector => (selector === '[data-filter="cat-household"]' ? { focus: () => focused.push('chip') } : null),
  });
  box.addEventListener = (type, fn) => { listeners[type] = fn; };
  const next = { childNodes: ['a', 'b'] };
  const loc = location();
  const history = { replaced: [], replaceState(...args) { this.replaced.push(args); } };
  const sent = [];
  run(['calendar-filter.js'], {
    document: { getElementById: id => (id === 'cal-live' && live ? box : null), importNode: node => `imported-${node}` },
    DOMParser: class { parseFromString() { return { getElementById: () => ('page' in answer() ? answer().page : next) }; } },
    fetch: async (url, options) => { sent.push([url, options]); const a = answer(); return { ok: a.ok, text: async () => a.text }; },
    history,
    location: loc,
  });
  const target = { closest: () => chip };
  return { listeners, box, loc, history, sent, focused, target };
}

test('a click on a chip fetches the page, swaps the calendar part, keeps the address and puts the focus back', async () => {
  const w = filterWorld();
  let stopped = 0;
  w.listeners.click({ target: w.target, button: 0, preventDefault() { stopped += 1; } });
  await settle();
  assert.equal(stopped, 1);
  assert.equal(w.sent[0][0], '/h/1/calendar/agenda?cat=household');
  assert.deepEqual(w.box.replaced, ['imported-a', 'imported-b']);
  assert.equal(w.history.replaced[0][2], '/h/1/calendar/agenda?cat=household');
  assert.deepEqual(w.focused, ['chip']);
  assert.deepEqual(w.loc.assigned, []);
});

test('a click with a modifier, on something else or already handled is left to the link', async () => {
  const w = filterWorld();
  for (const event of [{ target: w.target, button: 1 }, { target: w.target, button: 0, metaKey: true }, { target: w.target, button: 0, ctrlKey: true }, { target: w.target, button: 0, shiftKey: true }, { target: w.target, button: 0, altKey: true }, { target: w.target, button: 0, defaultPrevented: true }, { target: { closest: () => null }, button: 0 }, { button: 0 }]) {
    w.listeners.click({ ...event, preventDefault() { throw new Error('must not prevent'); } });
  }
  await settle();
  assert.equal(w.sent.length, 0);
});

test('the space bar on a chip does what the click does, and any other key does nothing', async () => {
  const w = filterWorld();
  w.listeners.keydown({ target: w.target, key: 'Enter', preventDefault() { throw new Error('must not prevent'); } });
  w.listeners.keydown({ target: { closest: () => null }, key: ' ', preventDefault() { throw new Error('must not prevent'); } });
  let stopped = 0;
  w.listeners.keydown({ target: w.target, key: ' ', preventDefault() { stopped += 1; } });
  await settle();
  assert.equal(stopped, 1);
  assert.equal(w.sent.length, 1);
});

test('a failed fetch, an answer that is not ok or not the calendar falls back to following the link', async () => {
  for (const answer of [() => ({ ok: false, text: '' }), () => ({ ok: true, text: '', page: null }), () => { throw new Error('offline'); }]) {
    const w = filterWorld({ answer });
    w.listeners.click({ target: w.target, button: 0, preventDefault() {} });
    await settle();
    assert.deepEqual(w.loc.assigned, ['/h/1/calendar/agenda?cat=household']);
    assert.equal(w.box.replaced, null);
  }
});

test('of two quick clicks only the last one changes the page, also when the first one fails late', async () => {
  // The first answer is refused and the second is fine. Without the check the
  // first click would navigate away after the second had been asked for.
  let calls = 0;
  const w = filterWorld({ answer: () => ({ ok: (calls += 1) > 1, text: '' }) });
  w.listeners.click({ target: w.target, button: 0, preventDefault() {} });
  w.listeners.click({ target: w.target, button: 0, preventDefault() {} });
  await settle();
  assert.equal(w.sent.length, 2);
  assert.deepEqual(w.loc.assigned, []);
  assert.equal(w.history.replaced.length, 1);
  // Both answers are fine: the older one must not swap the page a second time.
  const both = filterWorld();
  both.listeners.click({ target: both.target, button: 0, preventDefault() {} });
  both.listeners.click({ target: both.target, button: 0, preventDefault() {} });
  await settle();
  assert.equal(both.history.replaced.length, 1);
});

test('a page without the live box leaves the script idle', () => {
  const w = filterWorld({ live: false });
  assert.deepEqual(w.listeners, {});
});
