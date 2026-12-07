// public/scan.js, run in a node:vm context with a fake page, a fake camera and
// a fake BarcodeDetector, the way expense-scripts.test.mjs runs the form. No
// browser is involved, so these tests check what the script reads, writes and
// stops, and that it asks for nothing from any server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { element, run, settle } from './fixtures/dom.mjs';

const QR_IBAN = 'CH4431999123000889012';
const QRR = '210000000003139471430009017';
const LINES = ['SPC', '0200', '1', QR_IBAN, 'S', 'Example_Muster AG', 'Example_Strasse', '7', '3000', 'Bern', 'CH', '', '', '', '', '', '', '', '1949.75', 'CHF', '', '', '', '', '', '', '', 'QRR', QRR, 'Rechnung 4711', 'EPD'];
const bill = (over = {}) => LINES.map((line, i) => over[i] ?? line).join('\n');

const TEXTS = {
  msgCamera: 'Camera.', msgImage: 'Image.', msgNone: 'None found.', msgLost: 'Lost.', msgTextAmount: 'From text.', msgRead: 'Read.',
  msgErrHeader: 'Not a bill.', msgErrLines: 'Lines.', msgErrIban: 'IBAN.', msgErrCountry: 'Country.', msgErrCreditor: 'Creditor.', msgErrAmount: 'Amount.', msgErrCurrency: 'Currency.', msgErrReference: 'Reference.',
  msgNoteEur: 'In euros.', msgNoteOpen: 'No amount.', msgNoteLarge: 'Too large.',
};

/** A camera stream with tracks that remember they were stopped. */
const makeStream = () => {
  const track = { stopped: false, stop() { this.stopped = true; } };
  return { track, getTracks: () => [track] };
};

/**
 * The page as the server writes it, a camera, a detector and a timer the test
 * turns by hand. `codes` is what the detector finds on its next look: a list of
 * raw values, or a function that decides. `supported` is false for a browser
 * with no BarcodeDetector.
 */
function world({ supported = true, formats = ['qr_code', 'ean_13'], camera = true, shared = false, codes = [], caches = null, ready = 4, image = async () => ({ width: 640, height: 480, close() { this.closed = true; } }), now = Date.now(), dataset = {}, hold = null } = {}) {
  const elements = {};
  for (const id of ['scan-buttons', 'scan-unsupported', 'scan-view', 'scan-shared', 'scan-preview', 'scan-box', 'scan-note', 'scan-message']) elements[id] = element({ hidden: true });
  const events = [];
  const field = (id, value = '') => element({ id, value, defaultValue: value, dispatchEvent: event => { events.push([id, event.type, event.bubbles]); return true; } });
  Object.assign(elements, {
    scan: element({ dataset: { ...TEXTS, ...(shared ? { shared: '1' } : {}), ...dataset } }),
    'scan-camera': element({ hidden: false }), 'scan-close': element(), 'scan-photo': element(),
    'scan-file': element({ files: [], value: '', click() { this.clicked = true; } }),
    'scan-video': element({ readyState: ready, srcObject: null, play: async () => {} }),
    'scan-file-name': element(), 'scan-creditor': element(), 'scan-iban': element(), 'scan-reference': element(),
    amount: field('amount'), purpose: field('purpose'), day: field('day', '2026-12-07'),
  });
  const drawn = [];
  elements['scan-preview'].getContext = () => ({ drawImage: (...args) => drawn.push(args) });
  const listeners = { window: {}, document: {} };
  const fetches = [];
  const streams = [];
  const looks = [];
  let pending = null;
  const calls = { getUserMedia: [], detector: [] };
  class BarcodeDetector {
    constructor(options) { calls.detector.push(options); }
    static async getSupportedFormats() { return formats; }
    async detect(source) {
      looks.push(source);
      if (hold) await hold.promise;
      const found = typeof codes === 'function' ? codes(source) : codes;
      return found.map(rawValue => ({ rawValue, format: 'qr_code' }));
    }
  }
  const globals = {
    document: {
      getElementById: id => elements[id] ?? null,
      addEventListener: (type, fn) => { listeners.document[type] = fn; },
      visibilityState: 'visible',
    },
    window: { addEventListener: (type, fn) => { listeners.window[type] = fn; } },
    navigator: camera ? { mediaDevices: { getUserMedia: async options => {
      calls.getUserMedia.push(options);
      if (camera === 'denied') throw new Error('NotAllowedError');
      if (camera === 'late') await new Promise(resolve => { pending = resolve; });
      const stream = makeStream();
      streams.push(stream);
      return stream;
    } } } : {},
    Event: class { constructor(type, init = {}) { this.type = type; this.bubbles = Boolean(init.bubbles); } },
    createImageBitmap: async blob => image(blob),
    caches: caches ?? { has: async () => false, open: async () => { throw new Error('no cache'); }, delete: async () => false },
    Date: { now: () => now },
    fetch: (...args) => { fetches.push(args); throw new Error('the scan script must not fetch'); },
    XMLHttpRequest: function XMLHttpRequest() { fetches.push('xhr'); },
    // The loop of the camera: the test runs the next look by hand.
    setTimeout: fn => { listeners.timer = fn; return 1; },
    clearTimeout: () => { listeners.timer = null; },
    ...(supported ? { BarcodeDetector } : {}),
  };
  const page = run(['lib/money.js', 'lib/qrbill.js', 'lib/handover.js', 'scan.js'], globals);
  const next = async () => { const fn = listeners.timer; listeners.timer = null; await fn?.(); await settle(); };
  return { elements, events, listeners, fetches, streams, looks, calls, drawn, page, next, release: () => pending?.(), globals, message: () => (elements['scan-message'].hidden ? null : elements['scan-message'].textContent) };
}

/** Starts the camera and lets it open. */
async function open(w) {
  await settle();
  w.elements['scan-camera'].listeners.click();
  await settle();
}

test('a browser with no BarcodeDetector or no qr_code format offers no buttons and says so', async () => {
  for (const options of [{ supported: false }, { formats: ['ean_13'] }]) {
    const w = world(options);
    await settle();
    assert.equal(w.elements['scan-buttons'].hidden, true);
    assert.equal(w.elements['scan-unsupported'].hidden, false);
    assert.deepEqual(w.calls.getUserMedia, []);
  }
});

test('with a detector the buttons show, and the detector looks for QR codes only; without a camera only the photo button stays', async () => {
  const w = world();
  await settle();
  assert.equal(w.elements['scan-buttons'].hidden, false);
  assert.equal(w.elements['scan-unsupported'].hidden, true);
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.detector)), [{ formats: ['qr_code'] }]);
  assert.equal(w.elements['scan-camera'].hidden, false);
  const photoOnly = world({ camera: false });
  await settle();
  assert.equal(photoOnly.elements['scan-camera'].hidden, true);
  assert.equal(photoOnly.elements['scan-buttons'].hidden, false);
});

test('the camera: the rear camera is asked for, a bill is read, the form is filled and the stream stops at once', async () => {
  // The first frame shows nothing yet, the second a bill.
  let frame = 0;
  const w = world({ codes: () => (frame++ === 0 ? [] : [bill()]) });
  await open(w);
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.getUserMedia)), [{ video: { facingMode: { ideal: 'environment' } }, audio: false }]);
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.detector)), [{ formats: ['qr_code'] }]);
  assert.equal(w.elements['scan-view'].hidden, false);
  assert.equal(w.elements['scan-video'].srcObject, w.streams[0]);
  await w.next();
  assert.equal(w.elements.amount.value, '1\'949.75');
  assert.equal(w.elements.purpose.value, 'Example_Muster AG, Rechnung 4711');
  assert.equal(w.elements.day.value, '2026-12-07');
  assert.deepEqual(w.events.map(e => e[0]).sort(), ['amount', 'day', 'purpose']);
  assert.ok(w.events.every(e => e[1] === 'input' && e[2] === true), 'the form script listens for input');
  assert.equal(w.streams[0].track.stopped, true, 'the camera is off');
  assert.equal(w.elements['scan-view'].hidden, true);
  assert.equal(w.elements['scan-video'].srcObject, null);
  assert.equal(w.listeners.timer, null, 'the loop ended');
  assert.equal(w.message(), 'Read.');
  assert.equal(w.elements['scan-box'].hidden, false);
  assert.equal(w.elements['scan-creditor'].textContent, 'Example_Muster AG');
  assert.equal(w.elements['scan-iban'].textContent, QR_IBAN.replace(/(.{4})(?=.)/g, '$1 '));
  assert.equal(w.elements['scan-reference'].textContent, '21 00000 00003 13947 14300 09017');
  assert.equal(w.elements['scan-note'].hidden, true);
  assert.deepEqual(w.fetches, []);
});

test('a code that is no bill is said so and the camera keeps looking, then a bill ends it', async () => {
  let frame = 0;
  const w = world({ codes: () => [['https://example.com', bill({ 3: 'DE89370400440532013000' }), bill()][frame++]] });
  // Opening the camera looks at the first frame at once.
  await open(w);
  assert.equal(w.message(), 'Not a bill.');
  assert.equal(w.streams[0].track.stopped, false);
  assert.equal(w.elements.amount.value, '');
  await w.next();
  assert.equal(w.message(), 'Country.', 'the second frame is no bill either, and says why');
  await w.next();
  assert.equal(w.message(), 'Read.');
  assert.equal(w.streams[0].track.stopped, true);
  // The reason picks the sentence.
  const reasons = world({ codes: () => [bill({ 3: QR_IBAN.replace(/2$/, '3') })] });
  await open(reasons);
  await reasons.next();
  assert.equal(reasons.message(), 'IBAN.');
  const country = world({ codes: () => [bill({ 3: 'DE89370400440532013000' })] });
  await open(country);
  await country.next();
  assert.equal(country.message(), 'Country.');
  const none = world({ codes: () => [] });
  await open(none);
  await none.next();
  assert.equal(none.message(), null, 'a frame with no code says nothing');
});

test('a frame that is not ready, or a detector that throws, is skipped', async () => {
  const w = world({ codes: () => { throw new Error('bad frame'); } });
  await open(w);
  await w.next();
  await w.next();
  assert.equal(w.streams[0].track.stopped, false);
  assert.ok(w.listeners.timer, 'still looking');
  const notReady = world({ codes: () => [bill()], ready: 1 });
  await open(notReady);
  await notReady.next();
  assert.deepEqual(notReady.looks, [], 'no frame to look at yet');
});

test('the camera stops when the view is closed, when the page is hidden and when it is left', async () => {
  for (const stop of [
    w => w.elements['scan-close'].listeners.click(),
    w => w.listeners.window.pagehide(),
    w => { w.globals.document.visibilityState = 'hidden'; w.listeners.document.visibilitychange(); },
  ]) {
    const w = world();
    await open(w);
    assert.equal(w.streams[0].track.stopped, false);
    stop(w);
    assert.equal(w.streams[0].track.stopped, true);
    assert.equal(w.elements['scan-view'].hidden, true);
    assert.equal(w.elements['scan-video'].srcObject, null);
    assert.equal(w.listeners.timer, null);
  }
  const visible = world();
  await open(visible);
  visible.listeners.document.visibilitychange();
  assert.equal(visible.streams[0].track.stopped, false, 'becoming visible does not stop it');
});

test('a detection that finishes after the camera was closed changes nothing', async () => {
  let release;
  const hold = { promise: new Promise(resolve => { release = resolve; }) };
  const w = world({ codes: () => [bill()], hold });
  await open(w);
  w.elements['scan-close'].listeners.click();
  release();
  await settle();
  assert.deepEqual(w.events, [], 'the form was not touched');
  assert.equal(w.elements['scan-box'].hidden, true);
  assert.equal(w.listeners.timer, null, 'no new look was planned');
});

test('a stream that opens after the page was left is stopped, and a refused camera is explained', async () => {
  const late = world({ camera: 'late' });
  await settle();
  late.elements['scan-camera'].listeners.click();
  await settle();
  late.listeners.window.pagehide();
  late.release();
  await settle();
  assert.equal(late.streams[0].track.stopped, true);
  assert.equal(late.elements['scan-view'].hidden, true);
  const denied = world({ camera: 'denied' });
  await open(denied);
  assert.equal(denied.message(), 'Camera.');
  assert.equal(denied.elements['scan-view'].hidden, true);
});

test('a photo: the file is decoded, the bill fills the form, a picture with no code and a picture that cannot be opened say so', async () => {
  const w = world({ codes: () => [bill()] });
  await settle();
  w.elements['scan-photo'].listeners.click();
  assert.equal(w.elements['scan-file'].clicked, true);
  w.elements['scan-file'].files = [new Blob(['x'], { type: 'image/jpeg' })];
  await w.elements['scan-file'].listeners.change();
  assert.equal(w.elements.amount.value, '1\'949.75');
  assert.equal(w.elements['scan-file'].value, '', 'the input is cleared, so the same photo can be chosen again');
  assert.equal(w.looks.length, 1);
  assert.equal(w.looks[0].width, 640, 'the detector got the bitmap');
  assert.equal(w.looks[0].closed, true, 'and the bitmap was released');

  const blank = world({ codes: () => [] });
  await settle();
  blank.elements['scan-file'].files = [new Blob(['x'])];
  await blank.elements['scan-file'].listeners.change();
  assert.equal(blank.message(), 'None found.');
  assert.equal(blank.elements.amount.value, '');

  const broken = world({ image: async () => { throw new Error('cannot decode'); } });
  await settle();
  broken.elements['scan-file'].files = [new Blob(['x'])];
  await broken.elements['scan-file'].listeners.change();
  assert.equal(broken.message(), 'Image.');

  const nothing = world();
  await settle();
  nothing.elements['scan-file'].files = [];
  await nothing.elements['scan-file'].listeners.change();
  assert.deepEqual(nothing.looks, []);

  const other = world({ codes: () => [bill({ 19: 'USD' })] });
  await settle();
  other.elements['scan-file'].files = [new Blob(['x'])];
  await other.elements['scan-file'].listeners.change();
  assert.equal(other.message(), 'Currency.');

  const failing = world({ codes: () => { throw new Error('detect failed'); } });
  await settle();
  failing.elements['scan-file'].files = [new Blob(['x'])];
  await failing.elements['scan-file'].listeners.change();
  assert.equal(failing.message(), 'None found.');
});

test('a bill in euros or with no amount clears an amount from an earlier scan and says why; the day is the form\'s own day; the other fields are not touched', async () => {
  for (const [over, note] of [[{ 19: 'EUR' }, 'In euros.'], [{ 18: '' }, 'No amount.'], [{ 18: '100000.01' }, 'Too large.']]) {
    const w = world({ codes: () => [bill(over)] });
    w.elements.amount.value = '5.00';
    w.elements.day.value = '2026-11-01';
    await open(w);
    await w.next();
    assert.equal(w.elements.amount.value, '', JSON.stringify(over));
    assert.equal(w.elements.day.value, '2026-12-07');
    assert.equal(w.elements['scan-note'].hidden, false);
    assert.equal(w.elements['scan-note'].textContent, note);
    assert.ok(w.events.some(e => e[0] === 'amount'), 'the form is told that the amount is empty now');
    assert.equal(w.elements.purpose.value, 'Example_Muster AG, Rechnung 4711');
  }
  const w = world({ codes: () => [bill({ 27: 'NON', 28: '', 3: 'CH5800791123000889012' })] });
  await open(w);
  await w.next();
  assert.equal(w.elements['scan-reference'].textContent, '–', 'no reference is a dash, not an empty line');
});

// ---------------------------------------------------------------------------
// A picture or text shared to the app.

/** The cache storage the worker leaves behind: the description and, when there is one, the file. */
function handover({ meta, file = null }) {
  let held = true;
  const answers = { 'https://handover.invalid/meta': () => new Response(typeof meta === 'string' ? meta : JSON.stringify(meta)), 'https://handover.invalid/file': () => (file ? new Response(file) : undefined) };
  return {
    deleted: () => !held,
    has: async name => held && name === 'handover-share',
    open: async () => ({ match: async key => answers[key]?.() }),
    delete: async () => { const was = held; held = false; return was; },
  };
}
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const sharedMeta = (over = {}) => ({ at: NOW - 30_000, title: '', text: '', file: null, ...over });

test('a shared picture with a bill: it is read, previewed small, named, and the hand-over is deleted', async () => {
  const caches = handover({ meta: sharedMeta({ file: { name: 'Example_bill.png', type: 'image/png', size: 4 } }), file: new Blob(['png!'], { type: 'image/png' }) });
  const w = world({ shared: true, now: NOW, caches, codes: () => [bill()] });
  await settle();
  await settle();
  assert.equal(caches.deleted(), true);
  assert.equal(w.elements.amount.value, '1\'949.75');
  assert.equal(w.elements['scan-shared'].hidden, false);
  assert.equal(w.elements['scan-file-name'].textContent, 'Example_bill.png');
  assert.equal(w.elements['scan-preview'].hidden, false);
  assert.deepEqual([w.elements['scan-preview'].width, w.elements['scan-preview'].height], [160, 120]);
  assert.equal(w.drawn.length, 1);
  assert.equal(w.message(), 'Read.');
});

test('a shared picture with no code, and a PDF: the message, the purpose from the title or text, and an amount only when one is clear', async () => {
  const image = { name: 'a.jpg', type: 'image/jpeg', size: 4 };
  const noCode = world({ shared: true, now: NOW, codes: () => [], caches: handover({ meta: sharedMeta({ file: image, title: 'Example_Shop Quittung', text: 'CHF 45.90 und CHF 12.00' }), file: new Blob(['x']) }) });
  await settle();
  await settle();
  assert.equal(noCode.message(), 'None found.');
  assert.equal(noCode.elements.purpose.value, 'Example_Shop Quittung');
  assert.equal(noCode.elements.amount.value, '', 'two sums are no clear one');

  const pdf = world({ shared: true, now: NOW, caches: handover({ meta: sharedMeta({ file: { name: 'bill.pdf', type: 'application/pdf', size: 4 }, text: 'Example_Shop\nTotal CHF 45.90' }), file: new Blob(['%PDF']) }) });
  await settle();
  await settle();
  assert.equal(pdf.elements['scan-file-name'].textContent, 'bill.pdf');
  assert.equal(pdf.elements['scan-preview'].hidden, true, 'a PDF has no preview, only its name');
  assert.deepEqual(pdf.looks, [], 'a PDF is not decoded');
  assert.equal(pdf.elements.purpose.value, 'Example_Shop');
  assert.equal(pdf.elements.amount.value, '45.90');
  assert.equal(pdf.message(), 'From text.');
  assert.deepEqual(pdf.fetches, []);

  const pdfOnly = world({ shared: true, now: NOW, caches: handover({ meta: sharedMeta({ file: { name: 'b.pdf', type: 'application/pdf', size: 1 } }), file: new Blob(['%PDF']) }) });
  await settle();
  await settle();
  assert.equal(pdfOnly.message(), 'None found.');
  assert.equal(pdfOnly.elements.purpose.value, '');
});

test('shared words alone fill the form, a picture the browser cannot open keeps its name, and a browser with no reader still takes the words', async () => {
  const words = world({ shared: true, now: NOW, caches: handover({ meta: sharedMeta({ title: 'Example_Kiosk', text: 'CHF 4.50' }) }) });
  await settle();
  await settle();
  assert.equal(words.elements['scan-shared'].hidden, false);
  assert.equal(words.elements.purpose.value, 'Example_Kiosk');
  assert.equal(words.elements.amount.value, '4.50');

  const broken = world({ shared: true, now: NOW, image: async () => { throw new Error('heic'); }, caches: handover({ meta: sharedMeta({ file: { name: 'x.heic', type: 'image/heic', size: 1 }, title: 'T' }), file: new Blob(['x']) }) });
  await settle();
  await settle();
  assert.equal(broken.elements['scan-file-name'].textContent, 'x.heic');
  assert.equal(broken.elements['scan-preview'].hidden, true);
  assert.equal(broken.elements.purpose.value, 'T');

  const unsupported = world({ supported: false, shared: true, now: NOW, caches: handover({ meta: sharedMeta({ file: { name: 'a.png', type: 'image/png', size: 1 }, title: 'Example_Shop' }), file: new Blob(['x']) }) });
  await settle();
  await settle();
  assert.equal(unsupported.elements['scan-unsupported'].hidden, false);
  assert.equal(unsupported.elements.purpose.value, 'Example_Shop');
  assert.equal(unsupported.message(), null, 'the page already says the browser cannot read codes');
  assert.equal(unsupported.elements['scan-preview'].hidden, false, 'the picture is still shown');
});

test('a hand-over that is not there, is stale or is garbage says that nothing arrived, and is gone', async () => {
  for (const caches of [
    { has: async () => false, open: async () => { throw new Error('no'); }, delete: async () => false },
    handover({ meta: sharedMeta({ at: NOW - 11 * 60 * 1000, title: 'old' }) }),
    handover({ meta: 'not json' }),
  ]) {
    const w = world({ shared: true, now: NOW, caches });
    await settle();
    await settle();
    assert.equal(w.message(), 'Lost.');
    assert.equal(w.elements.purpose.value, '');
    if (caches.deleted) assert.equal(caches.deleted(), true);
  }
});

test('a visit without the marker deletes a stale hand-over and leaves a fresh one for its own page', async () => {
  const stale = handover({ meta: sharedMeta({ at: NOW - 11 * 60 * 1000 }) });
  world({ now: NOW, caches: stale });
  await settle();
  assert.equal(stale.deleted(), true);
  const fresh = handover({ meta: sharedMeta() });
  const w = world({ now: NOW, caches: fresh });
  await settle();
  assert.equal(fresh.deleted(), false);
  assert.equal(w.message(), null, 'no marker, no message');
});

test('nothing leaves the device: the script and what it imports never name a request, and none is made in any path above', async () => {
  const root = join(import.meta.dirname, '..', 'public');
  for (const file of ['scan.js', 'lib/qrbill.js', 'lib/handover.js']) {
    const code = readFileSync(join(root, file), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\bfetch\b|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\bimport\s*\(|\bcall\(|lib\/api\.js|form\.js|\beval\b|new Function|innerHTML|insertAdjacentHTML|outerHTML|document\.write/, file);
  }
  assert.doesNotMatch(readFileSync(join(root, 'scan.js'), 'utf8'), /from '\.\/lib\/(?!qrbill\.js|handover\.js)/, 'it imports no helper that talks to the server');
  // One full run through the camera, a photo and a share, with fetch and XMLHttpRequest that record any use.
  const w = world({ codes: () => [bill()], shared: true, now: NOW, caches: handover({ meta: sharedMeta({ file: { name: 'a.png', type: 'image/png', size: 1 } }), file: new Blob(['x']) }) });
  await open(w);
  await w.next();
  w.elements['scan-file'].files = [new Blob(['x'])];
  await w.elements['scan-file'].listeners.change();
  assert.deepEqual(w.fetches, []);
});
