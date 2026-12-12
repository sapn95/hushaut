// public/receipt.js and public/receipt-detail.js in a node:vm context with a
// fake document, canvas and image decoder: what they draw, what they send, what
// they put into the form, and what they say when something fails. No browser is
// involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run, settle } from './fixtures/dom.mjs';
import { control, dialog, element, fakeForm, withSelectors } from './fixtures/people-dom.mjs';
import { formatAmount } from '../public/lib/money.js';

const FILES = ['lib/api.js', 'lib/form.js', 'lib/money.js', 'receipt.js'];
const TEXTS = {
  msgBig: 'Too big.', msgUnreadable: 'Unreadable.', msgUploading: 'Uploading.', msgReadNetwork: 'No connection.', msgReading: 'Reading.',
  msgReadDone: 'Filled in: {fields}.', msgReadKept: 'Kept: {fields}.', msgReadMark: 'Read from the photo.', msgFieldAmount: 'amount', msgFieldDay: 'date', msgFieldPurpose: 'purpose', msgReadCurrency: 'In {currency}.',
};

const blobOf = (type, size) => ({ type, size, arrayBuffer: async () => Uint8Array.from({ length: Math.min(size, 6) }, (_, i) => 250 - i).buffer });

/** The form page with the receipt card. `encode(type, quality, canvas)` is what the canvas writes. */
function world({ gate = null, encode = type => blobOf(type, 3000), size = { width: 4000, height: 3000 }, touch = false, reading = true, saved = false, answer = () => ({ status: 200, data: {} }), decode } = {}) {
  const page = fakeForm({ names: ['amount', 'purpose', 'day'], values: { amount: '', purpose: '', day: '2026-12-05' } });
  const fired = [];
  // The fields have a holder and a place on screen, and an event reaches the listener of the script, as in a browser.
  const holders = {};
  const scrolled = [];
  for (const name of ['amount', 'purpose', 'day']) {
    const field = page.fields[name];
    holders[name] = control();
    field.closest = selector => (selector === '.field' ? holders[name] : null);
    field.scrollIntoView = options => scrolled.push([name, options]);
    field.dispatchEvent = event => { fired.push([name, event.type]); field.listeners.input?.(event); };
  }
  const file = control({ id: 'receipt-file', value: '', files: [] });
  const fileSlot = element({ hidden: true });
  const camera = control({ hidden: true });
  const cameraFile = control({ value: '', files: [] });
  const states = { read: element({ hidden: true }), upload: element({ hidden: true }) };
  const canvasCalls = { fills: [], draws: [], asked: [] };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ set fillStyle(v) { canvasCalls.fillStyle = v; }, fillRect: (...a) => canvasCalls.fills.push(a), drawImage: (...a) => canvasCalls.draws.push(a) }),
    toBlob: (done, type, quality) => {
      canvasCalls.asked.push([type, quality, canvas.width, canvas.height]);
      // With a gate the canvas answers when the test lets it: a photo that is slow to scale.
      // A function gate gives each call its own gate, by the order of the calls.
      const wait = typeof gate === 'function' ? gate(canvasCalls.asked.length - 1) : gate;
      if (wait) void wait.then(() => done(encode(type, quality, canvas)));
      else done(encode(type, quality, canvas));
    },
  };
  const ids = {
    'receipt-box': { dataset: { ...TEXTS, ...(reading ? { read: '1', readTimeout: '65000' } : {}), ...(saved ? { saved: '1' } : {}) } },
    'receipt-file': file, 'receipt-file-error': fileSlot, 'receipt-camera': camera, 'receipt-camera-file': cameraFile,
    'receipt-canvas': canvas, 'receipt-preview': control({ hidden: true }), 'receipt-clear': control(),
    'receipt-upload-state': states.upload,
    ...(reading ? { 'receipt-read': control(), 'receipt-read-box': control({ hidden: true }), 'receipt-read-state': states.read, 'receipt-read-note': control({ hidden: true }) } : { 'receipt-read-state': states.read }),
    ...(saved ? { 'receipt-current': control(), 'receipt-remove-saved': control(), 'receipt-keep-saved': control({ hidden: true }), 'receipt-pending-remove': control({ hidden: true }) } : {}),
    amount: page.fields.amount, purpose: page.fields.purpose, day: page.fields.day, 'expense-form': page.form,
  };
  withSelectors(page.form, { '[name="receipt_file"]': file });
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, init });
    const result = await answer(url, init);
    return { status: result.status, json: async () => { if (result.data === undefined) throw new Error('no json'); return result.data; } };
  };
  const document = { body: { dataset: { base: '/h/1' } }, getElementById: id => ids[id] ?? page.document.getElementById(id) ?? null, createElement: page.document.createElement };
  const createImageBitmap = async () => { if (decode) throw new Error('not an image'); return { ...size, close() { this.closed = true; } }; };
  run(FILES, { document, fetch, createImageBitmap, btoa: text => Buffer.from(text, 'latin1').toString('base64'), navigator: { maxTouchPoints: touch ? 5 : 0 }, Event: class { constructor(type) { this.type = type; } }, location: { assign() {} } });
  const choose = async (files = [{ name: 'Example_receipt.jpg' }]) => {
    file.files = files;
    await file.listeners.change();
    await settle();
  };
  return { ...page, holders, scrolled, ids, file, fileSlot, camera, cameraFile, states, canvas, canvasCalls, sent, fired, choose, form: page.form, afterSave: page.form.afterSave };
}

const bodyOf = call => JSON.parse(call.init.body);

test('a chosen photo is drawn on a white canvas at 1600 pixels on the long side, written as JPEG, and shown as the preview', async () => {
  const w = world();
  await w.choose();
  assert.deepEqual([w.canvas.width, w.canvas.height], [1600, 1200]);
  assert.deepEqual(w.canvasCalls.fills, [[0, 0, 1600, 1200]], 'white first: a transparent PNG would turn black as a JPEG');
  assert.equal(w.canvasCalls.fillStyle, '#fff');
  assert.equal(w.canvasCalls.draws.length, 1);
  assert.deepEqual([w.canvasCalls.draws[0][0].width, w.canvasCalls.draws[0][0].height, ...w.canvasCalls.draws[0].slice(1)], [4000, 3000, 0, 0, 1600, 1200]);
  assert.deepEqual(w.canvasCalls.asked, [['image/jpeg', 0.82, 1600, 1200]]);
  assert.equal(w.ids['receipt-preview'].hidden, false);
  assert.equal(w.ids['receipt-read-box'].hidden, false, 'with a model the button appears once there is a photo');
  assert.equal(w.fileSlot.hidden, true);
});

test('a small photo is not enlarged, and a portrait photo is scaled by its long side', async () => {
  const small = world({ size: { width: 800, height: 600 } });
  await small.choose();
  assert.deepEqual([small.canvas.width, small.canvas.height], [800, 600]);
  const tall = world({ size: { width: 3000, height: 4000 } });
  await tall.choose();
  assert.deepEqual([tall.canvas.width, tall.canvas.height], [1200, 1600]);
});

test('a photo that is too heavy is tried again with less quality, then smaller, and one that never fits says so', async () => {
  const w = world({ encode: (type, quality, canvas) => blobOf(type, canvas.width === 1600 ? 900 * 1024 : 100 * 1024) });
  await w.choose();
  assert.deepEqual(w.canvasCalls.asked.map(a => [a[1], a[2]]), [[0.82, 1600], [0.7, 1600], [0.55, 1600], [0.7, 1200]]);
  assert.equal(w.ids['receipt-preview'].hidden, false);
  const never = world({ encode: type => blobOf(type, 900 * 1024) });
  await never.choose();
  assert.equal(never.canvasCalls.asked.length, 5);
  assert.equal(never.ids['receipt-preview'].hidden, true);
  assert.equal(never.fileSlot.textContent, 'Too big.');
  assert.equal(never.file.attributes['aria-invalid'], 'true');
});

test('a browser that cannot write JPEG, or a file it cannot decode, says so and keeps the form', async () => {
  const png = world({ encode: () => blobOf('image/png', 100) });
  await png.choose();
  assert.equal(png.fileSlot.textContent, 'Too big.');
  assert.equal(png.ids['receipt-preview'].hidden, true);
  const bad = world({ decode: true });
  await bad.choose();
  assert.equal(bad.fileSlot.textContent, 'Unreadable.');
  assert.equal(bad.fileSlot.hidden, false);
  // The person was told at the field; the save says once more that the photo did not arrive, and sends nothing.
  assert.equal(await bad.form.afterSave({ id: 1, version: 1 }), 'failed');
  assert.deepEqual(bad.sent, []);
  // Choosing again, or clearing, takes that back.
  await bad.choose([]);
  assert.equal(await bad.form.afterSave({ id: 1, version: 1 }), null);
  assert.equal(await png.form.afterSave({ id: 1, version: 1 }), 'failed', 'too big as well');
});

test('the later choice wins when an earlier file is slow, and clearing counts as a choice', async () => {
  const w = world({ encode: type => blobOf(type, 1000) });
  w.file.files = [{ name: 'Example_a.jpg' }];
  const a = w.file.listeners.change();
  w.file.files = [{ name: 'Example_b.jpg' }];
  const b = w.file.listeners.change();
  await Promise.all([a, b]);
  await settle();
  assert.equal(w.ids['receipt-preview'].hidden, false);
  assert.equal(w.canvasCalls.asked.length, 1, 'the older file stopped before it wrote anything');
  // Clearing hides the preview and forgets the photo.
  w.ids['receipt-clear'].listeners.click();
  assert.equal(w.file.focused, 1, 'the pressed button is hidden: the focus goes to the file field');
  assert.equal(w.ids['receipt-preview'].hidden, true);
  assert.equal(w.ids['receipt-read-box'].hidden, true);
  assert.equal(await w.form.afterSave({ id: 1, version: 1 }), null);
});

test('after the save the photo is sent with the version the save answered, and a failure is a word, never a throw', async () => {
  const w = world({ answer: () => ({ status: 200, data: { version: 4 } }) });
  await w.choose();
  assert.equal(await w.form.afterSave({ id: 12, version: 3 }), 'ok');
  const [call] = w.sent;
  assert.equal(call.url, '/h/1/api/expenses/12/receipt');
  assert.equal(call.init.method, 'PUT');
  assert.deepEqual(Object.keys(bodyOf(call)).toSorted(), ['image', 'version']);
  assert.equal(bodyOf(call).version, 3);
  assert.match(bodyOf(call).image, /^[A-Za-z0-9+/]+=*$/, 'base64 of the scaled picture');
  assert.equal(call.init.headers['x-requested-with'], 'XMLHttpRequest');
  assert.equal(w.states.upload.textContent, 'Uploading.');
  for (const status of [0, 409, 413, 423, 500]) {
    const f = world({ answer: () => ({ status, data: { error: 'No.' } }) });
    await f.choose();
    assert.equal(await f.form.afterSave({ id: 12, version: 3 }), 'failed', String(status));
  }
});

test('with nothing chosen and nothing marked, the hook does nothing', async () => {
  const w = world();
  assert.equal(await w.form.afterSave({ id: 1, version: 1 }), null);
  assert.deepEqual(w.sent, []);
});

test('a saved receipt can be marked to go: the save then deletes it, and "keep" takes the mark back', async () => {
  const w = world({ saved: true, reading: false, answer: () => ({ status: 200, data: { removed: true } }) });
  const ids = w.ids;
  ids['receipt-remove-saved'].listeners.click();
  assert.deepEqual([ids['receipt-remove-saved'].hidden, ids['receipt-keep-saved'].hidden, ids['receipt-pending-remove'].hidden], [true, false, false]);
  assert.equal(ids['receipt-current'].dataset.removing, '1', 'the saved photo is dimmed while it is marked');
  assert.equal(ids['receipt-keep-saved'].focused, 1, 'the focus follows to the button that takes its place');
  ids['receipt-keep-saved'].listeners.click();
  assert.deepEqual([ids['receipt-remove-saved'].hidden, ids['receipt-keep-saved'].hidden, ids['receipt-pending-remove'].hidden], [false, true, true]);
  assert.equal(ids['receipt-current'].dataset.removing, undefined);
  assert.equal(ids['receipt-remove-saved'].focused, 1);
  assert.equal(await w.form.afterSave({ id: 5, version: 2 }), null, 'kept: nothing to do');
  ids['receipt-remove-saved'].listeners.click();
  assert.equal(await w.form.afterSave({ id: 5, version: 2 }), 'ok');
  assert.equal(w.sent[0].init.method, 'DELETE');
  assert.equal(w.sent[0].url, '/h/1/api/expenses/5/receipt');
  assert.deepEqual(bodyOf(w.sent[0]), { version: 2 });
  // A new photo wins over the mark: it replaces, and nothing is deleted first.
  await w.choose();
  await w.form.afterSave({ id: 5, version: 3 });
  assert.equal(w.sent[1].init.method, 'PUT');
  assert.equal(w.sent.length, 2);
});

test('the camera button is there only on a touch screen, and opens the camera input', async () => {
  const mouse = world();
  assert.equal(mouse.camera.hidden, true);
  const phone = world({ touch: true });
  assert.equal(phone.camera.hidden, false);
  let opened = 0;
  phone.cameraFile.click = () => { opened += 1; };
  phone.camera.listeners.click();
  assert.equal(opened, 1);
  phone.cameraFile.files = [{ name: 'Example_camera.jpg' }];
  await phone.cameraFile.listeners.change();
  await settle();
  assert.equal(phone.ids['receipt-preview'].hidden, false);
});

test('reading: the scaled photo goes to the server, and the answer fills the three fields through their own input event', async () => {
  const w = world({ answer: () => ({ status: 200, data: { values: { amount: 123450, day: '2026-12-04', purpose: 'Example_Coop', currency: 'CHF' } } }) });
  await w.choose();
  w.ids['receipt-read'].listeners.click();
  assert.equal(w.states.read.textContent, 'Reading.');
  // Not `disabled`: that would drop the keyboard focus. A second press while it works asks nothing.
  assert.equal(w.ids['receipt-read'].attributes['aria-disabled'], 'true', 'one press at a time');
  assert.equal(w.ids['receipt-read'].disabled, false);
  w.ids['receipt-read'].listeners.click();
  await settle();
  assert.equal(w.sent.length, 1);
  const call = w.sent[0];
  assert.equal(call.url, '/h/1/api/receipt/read');
  assert.deepEqual(Object.keys(bodyOf(call)), ['image']);
  assert.equal(w.fields.amount.value, formatAmount(123450));
  assert.equal(w.fields.day.value, '2026-12-04');
  assert.equal(w.fields.purpose.value, 'Example_Coop');
  assert.deepEqual(w.fired, [['amount', 'input'], ['day', 'input'], ['purpose', 'input']]);
  assert.equal(w.states.read.textContent, 'Filled in: amount, date, purpose.');
  assert.equal(w.ids['receipt-read-note'].hidden, false, 'the page says that a model read it');
  assert.equal(w.ids['receipt-read'].attributes['aria-disabled'], undefined);
  // It filled the form and did not save it.
  assert.equal(w.sent.length, 1);
});

test('reading: what the model said is put into the form as text, never as markup', async () => {
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const w = world({ answer: () => ({ status: 200, data: { values: { purpose: evil } } }) });
  await w.choose();
  w.ids['receipt-read'].listeners.click();
  await settle();
  assert.equal(w.fields.purpose.value, evil, 'a value, which the browser shows as the characters they are');
  assert.equal(w.states.read.textContent, 'Filled in: purpose.', 'the status line never repeats it');
  const source = readFileSync(join(import.meta.dirname, '..', 'public', 'receipt.js'), 'utf8');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.doesNotMatch(readFileSync(join(import.meta.dirname, '..', 'public', 'receipt-detail.js'), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('reading: values of the wrong kind are ignored, and an amount in another currency is said, not filled', async () => {
  const w = world({ answer: () => ({ status: 200, data: { values: { amount: '12.50', day: 20261204, purpose: { a: 1 }, currency: 'EUR' } } }) });
  await w.choose();
  w.fields.amount.value = '9.00';
  w.ids['receipt-read'].listeners.click();
  await settle();
  assert.deepEqual([w.fields.amount.value, w.fields.day.value, w.fields.purpose.value], ['9.00', '2026-12-05', ''], 'nothing was overwritten');
  assert.equal(w.states.read.textContent, 'In EUR.');
});

test('reading: a failure says so in the server\'s words or ours, leaves the form as it was and the button usable', async () => {
  for (const [result, text] of [
    [{ status: 502, data: { error: 'Model down.' } }, 'Model down.'],
    [{ status: 504, data: { error: 'Too slow.' } }, 'Too slow.'],
    [{ status: 429, data: { error: 'Busy.' } }, 'Busy.'],
    [{ status: 0 }, 'No connection.'],
    [{ status: 404, data: undefined }, 'No connection.'],
  ]) {
    const w = world({ answer: () => result });
    await w.choose();
    w.fields.purpose.value = 'Example_typed';
    w.ids['receipt-read'].listeners.click();
    await settle();
    assert.equal(w.states.read.textContent, text);
    assert.equal(w.states.read.hidden, false);
    assert.equal(w.fields.purpose.value, 'Example_typed');
    assert.equal(w.ids['receipt-read'].attributes['aria-disabled'], undefined);
    assert.equal(w.states.read.dataset.state, 'error', 'a failure is marked, not worded like a success');
    assert.equal(w.states.read.attributes.role, 'alert');
    assert.equal(w.ids['receipt-read-note'].hidden, true);
    assert.equal(await w.form.afterSave({ id: 1, version: 1 }), result.status === 200 ? 'ok' : 'failed', 'the photo can still be saved with the expense');
  }
});

test('reading: an answer for a photo that was cleared meanwhile is dropped', async () => {
  const w = world({ answer: () => ({ status: 200, data: { values: { purpose: 'Example_Late' } } }) });
  await w.choose();
  w.ids['receipt-read'].listeners.click();
  w.ids['receipt-clear'].listeners.click();
  await settle();
  assert.equal(w.fields.purpose.value, '', 'nothing was filled in for a photo that is gone');
});

test('a save does not drop a photo that is still being scaled: it waits, then sends it', async () => {
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  const w = world({ gate, answer: () => ({ status: 200, data: { version: 4 } }) });
  w.file.files = [{ name: 'Example_big.jpg' }];
  const choosing = w.file.listeners.change();
  await settle();
  assert.equal(w.ids['receipt-preview'].hidden, true, 'not scaled yet');
  const saved = w.form.afterSave({ id: 9, version: 2 });
  await settle();
  assert.deepEqual(w.sent, [], 'it waits for the photo');
  open();
  await choosing;
  assert.equal(await saved, 'ok');
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].init.method, 'PUT');
  assert.equal(w.sent[0].url, '/h/1/api/expenses/9/receipt');
});

test('reading: a value the person typed is never replaced, and what was filled is marked at its field', async () => {
  const w = world({ answer: () => ({ status: 200, data: { values: { amount: 2345, day: '2026-12-04', purpose: 'Example_Shop' } } }) });
  await w.choose();
  // The person types an amount and a purpose, as a browser would: the field's own input event.
  w.fields.amount.value = '5.00';
  w.fields.amount.listeners.input();
  w.fields.purpose.value = 'Typed by hand';
  w.fields.purpose.listeners.input();
  w.ids['receipt-read'].listeners.click();
  await settle();
  assert.deepEqual([w.fields.amount.value, w.fields.purpose.value, w.fields.day.value], ['5.00', 'Typed by hand', '2026-12-04']);
  assert.equal(w.states.read.textContent, 'Filled in: date. Kept: amount, purpose.');
  assert.equal(w.holders.day.children.length, 1, 'the label sits under the field that changed');
  assert.equal(w.holders.day.children[0].textContent, 'Read from the photo.');
  assert.equal(w.holders.amount.children.length, 0, 'and not under the one that was kept');
  assert.deepEqual(w.scrolled.map(([name]) => name), ['day'], 'the first changed field is brought into view');
  // Typing over a filled field takes its label away; its own events never count as typing.
  w.fields.day.value = '2026-12-01';
  w.fields.day.listeners.input();
  assert.equal(w.holders.day.children[0].hidden, true);
  // A value the person emptied again is free to fill.
  w.fields.amount.value = '';
  w.fields.amount.listeners.input();
  w.ids['receipt-read'].listeners.click();
  await settle();
  assert.equal(w.fields.amount.value, formatAmount(2345));
  assert.equal(w.fields.day.value, '2026-12-01', 'typed over the reading, so kept');
});

test('reading: a value written by an earlier reading is replaced by a later one, because the person did not type it', async () => {
  const answers = [{ amount: 1000 }, { amount: 2000 }];
  const w = world({ answer: () => ({ status: 200, data: { values: answers.shift() } }) });
  await w.choose();
  for (const expected of [1000, 2000]) {
    w.ids['receipt-read'].listeners.click();
    await settle();
    assert.equal(w.fields.amount.value, formatAmount(expected));
  }
});

// ----- the expense page -----------------------------------------------------------

function detailWorld({ answer = () => ({ status: 200, data: { removed: true } }), editable = true } = {}) {
  const viewer = dialog();
  const large = element({ dataset: { src: '/h/1/expenses/5/receipt?v=0123456789abcdef' } });
  large.setAttribute = (n, v) => { large.attributes[n] = v; };
  large.getAttribute = n => large.attributes[n] ?? null;
  const confirm = dialog();
  const removeForm = fakeForm({ names: [], dataset: { id: '5', version: '3', next: '/h/1/expenses/5?saved=1' }, banner: true });
  const open = control();
  const ids = {
    'receipt-dialog': viewer, 'receipt-large': large, 'receipt-open': open, 'receipt-close': control(),
    ...(editable ? { 'receipt-remove-dialog': confirm, 'receipt-remove-form': removeForm.form, 'receipt-remove-open': control(), 'receipt-remove-cancel': control() } : {}),
  };
  const sent = [];
  const went = [];
  const document = { body: { dataset: { base: '/h/1' } }, getElementById: id => ids[id] ?? removeForm.document.getElementById(id) ?? null, createElement: removeForm.document.createElement };
  run(['lib/api.js', 'lib/form.js', 'receipt-detail.js'], {
    document, fetch: async (url, init) => { sent.push({ url, init }); const r = answer(); return { status: r.status, json: async () => r.data }; }, location: { assign: p => went.push(p) },
  });
  return { ids, viewer, large, confirm, removeForm, sent, went };
}

test('the expense page: a tap shows the photo large in a dialog, loaded then and not before; the backdrop and the button close it', () => {
  const w = detailWorld();
  assert.equal(w.large.getAttribute('src'), null, 'not loaded twice for a page nobody taps');
  w.ids['receipt-open'].listeners.click();
  assert.equal(w.viewer.open, true);
  assert.equal(w.large.getAttribute('src'), '/h/1/expenses/5/receipt?v=0123456789abcdef');
  w.ids['receipt-close'].listeners.click();
  assert.equal(w.viewer.open, false);
  w.ids['receipt-open'].listeners.click();
  w.viewer.listeners.click({ target: w.large });
  assert.equal(w.viewer.open, true, 'a tap on the photo keeps it');
  w.viewer.listeners.click({ target: w.viewer });
  assert.equal(w.viewer.open, false, 'a tap beside it closes');
});

test('the expense page: removing asks first, then deletes the bytes with the version of the page, and goes on', async () => {
  const w = detailWorld();
  w.ids['receipt-remove-open'].listeners.click();
  assert.equal(w.confirm.open, true);
  w.ids['receipt-remove-cancel'].listeners.click();
  assert.equal(w.confirm.open, false);
  assert.deepEqual(w.sent, []);
  await w.removeForm.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.equal(w.sent[0].url, '/h/1/api/expenses/5/receipt');
  assert.equal(w.sent[0].init.method, 'DELETE');
  assert.deepEqual(JSON.parse(w.sent[0].init.body), { version: 3 });
  assert.deepEqual(w.went, ['/h/1/expenses/5?saved=1']);
});

test('the expense page: a refused removal is shown in the dialog and the page stays', async () => {
  const w = detailWorld({ answer: () => ({ status: 409, data: { error: 'Somebody changed it.', field: 'version' } }) });
  await w.removeForm.form.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(w.went, []);
  assert.equal(w.removeForm.banner.textContent, 'Somebody changed it.');
});

test('the expense page without the buttons of an owner (deleted or closed) still opens the photo', () => {
  const w = detailWorld({ editable: false });
  w.ids['receipt-open'].listeners.click();
  assert.equal(w.viewer.open, true);
});

test('a save waits for every choice, also one made while it was waiting for the one before', async () => {
  const opens = [];
  const gates = [0, 1].map(i => new Promise(resolve => { opens[i] = resolve; }));
  const w = world({ gate: n => gates[n], answer: () => ({ status: 200, data: { version: 4 } }) });
  w.file.files = [{ name: 'Example_a.jpg' }];
  const a = w.file.listeners.change();
  await settle();
  const saved = w.form.afterSave({ id: 9, version: 2 });
  await settle();
  // The person chooses another photo while the save waits for the first.
  w.file.files = [{ name: 'Example_b.jpg' }];
  const b = w.file.listeners.change();
  await settle();
  opens[0]();
  await a;
  await settle();
  assert.deepEqual(w.sent, [], 'the second photo is still being scaled: nothing is sent, nothing is given up');
  opens[1]();
  await b;
  assert.equal(await saved, 'ok');
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].init.method, 'PUT');
});

test('reading: choosing another photo gives the button back, and the answer of the first photo neither fills the form nor frees the second reading', async () => {
  const answers = [];
  const w = world({
    answer: () => new Promise(resolve => { answers.push(resolve); }),
  });
  const read = w.ids['receipt-read'];
  await w.choose([{ name: 'Example_a.jpg' }]);
  read.listeners.click();
  await settle();
  assert.equal(w.sent.length, 1);
  assert.equal(read.attributes['aria-disabled'], 'true');
  read.listeners.click();
  await settle();
  assert.equal(w.sent.length, 1, 'the same photo is not read twice at once');
  // Another photo: the button is free for it while the first reading still runs.
  await w.choose([{ name: 'Example_b.jpg' }]);
  assert.equal(read.attributes['aria-disabled'], undefined);
  read.listeners.click();
  await settle();
  assert.equal(w.sent.length, 2, 'the second photo can be read');
  assert.equal(read.attributes['aria-disabled'], 'true');
  // The first answer comes late: it fills nothing and leaves the second reading busy.
  answers[0]({ status: 200, data: { values: { purpose: 'Example_A' } } });
  await settle();
  assert.equal(w.fields.purpose.value, '');
  assert.equal(read.attributes['aria-busy'], 'true');
  answers[1]({ status: 200, data: { values: { purpose: 'Example_B' } } });
  await settle();
  assert.equal(w.fields.purpose.value, 'Example_B');
  assert.equal(read.attributes['aria-disabled'], undefined);
});
