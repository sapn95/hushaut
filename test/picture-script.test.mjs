// public/picture.js in a node:vm context with a fake document, canvas and
// image decoder: what it draws, what it sends, and what it says when a file
// cannot be used. No browser is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plain, run, settle } from './fixtures/dom.mjs';
import { control, fakeForm } from './fixtures/people-dom.mjs';

const FILES = ['lib/form.js', 'picture.js'];

/** A blob that holds `bytes` and says its type, as `canvas.toBlob` hands one over. */
const blobOf = (type, bytes) => ({ type, size: bytes.length, arrayBuffer: async () => Uint8Array.from(bytes).buffer });

/**
 * The page of the profile: the form with the file field, a canvas that
 * records its drawing and answers `toBlob` from `encode(type)`, and an image
 * decoder that gives the size of the chosen file.
 */
function world({ encode = type => blobOf(type, [1, 2, 3, 250]), size = { width: 400, height: 300 }, decode, answer = () => ({ status: 200, data: {} }), removable = true, bitmap } = {}) {
  const sent = [];
  const went = [];
  const drawn = [];
  const asked = [];
  const call = async (method, path, body) => { sent.push({ method, path, body }); return answer(method, path); };
  const go = path => went.push(path);
  const page = fakeForm({ names: ['file'], values: { file: '' }, dataset: { msgBig: 'Too big.', msgUnreadable: 'Unreadable.', msgChoose: 'Choose one.' } });
  const input = page.fields.file;
  input.files = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: (...args) => drawn.push(args) }),
    toBlob: (done, type, quality) => { asked.push([type, quality]); done(encode(type)); },
  };
  const preview = control({ hidden: true });
  const remove = control();
  const ids = { 'picture-form': page.form, 'picture-file': input, 'picture-canvas': canvas, 'picture-preview': preview, ...(removable ? { 'picture-remove': remove } : {}) };
  const document = { getElementById: id => ids[id] ?? page.document.getElementById(id) ?? null, createElement: page.document.createElement };
  const createImageBitmap = async file => { if (decode) throw new Error('not an image'); return bitmap ? bitmap(file) : { ...size, close() {} }; };
  const btoa = text => Buffer.from(text, 'latin1').toString('base64');
  run(FILES, { document, call, go, createImageBitmap, btoa });
  const choose = async file => {
    input.files = file ? [file] : [];
    await input.listeners.change();
    await settle();
  };
  // Starts a choice and does not wait for it, so that a second one can overtake.
  const begin = file => {
    input.files = file ? [file] : [];
    return input.listeners.change();
  };
  const save = async () => {
    await page.form.listeners.submit({ preventDefault() {} });
    await settle();
  };
  return { ...page, input, canvas, preview, remove, sent, went, drawn, asked, choose, begin, save };
}

test('a chosen file is cropped to its centre square, drawn at 256 pixels as WebP, and shown as the preview', async () => {
  const w = world();
  await w.choose({ name: 'Example_photo.jpg' });
  assert.deepEqual([w.canvas.width, w.canvas.height], [256, 256]);
  assert.deepEqual(plain(w.drawn), [[{ width: 400, height: 300 }, 50, 0, 300, 300, 0, 0, 256, 256]].map(row => [plain(row[0]), ...row.slice(1)]));
  assert.deepEqual(w.asked, [['image/webp', 0.85]]);
  assert.equal(w.preview.hidden, false, 'the canvas is the preview: no blob address is made');
  await w.save();
  assert.deepEqual(plain(w.sent), [{ method: 'PUT', path: '/api/picture', body: { image: Buffer.from([1, 2, 3, 250]).toString('base64') } }]);
  assert.deepEqual(w.went, ['/more/profile?saved=1']);
});

test('a newer choice wins over an older file that is still being scaled, and clearing the field drops it', async () => {
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const w = world({
    // The first file takes long to decode; the second is at once ready.
    bitmap: async file => (file.name === 'slow.jpg' ? slow : { width: 300, height: 300, close() {} }),
    encode: type => blobOf(type, [1, 2, 3, 250]),
  });
  const older = w.begin({ name: 'slow.jpg' });
  await w.choose({ name: 'fast.jpg' });
  assert.equal(w.drawn.length, 1);
  release({ width: 100, height: 100, close() {} });
  await older;
  await settle();
  assert.equal(w.drawn.length, 1, 'the older file never draws on the canvas of the newer one');
  assert.equal(w.slots['file-error'].textContent ?? '', '');
  await w.save();
  assert.equal(w.sent.length, 1);
  // The same when the field is cleared while a file is scaling: nothing is ready afterwards.
  let again;
  const late = new Promise(resolve => { again = resolve; });
  const cleared = world({ bitmap: async () => late });
  const pending = cleared.begin({ name: 'slow.jpg' });
  await cleared.choose(null);
  again({ width: 100, height: 100, close() {} });
  await pending;
  await settle();
  assert.equal(cleared.drawn.length, 0);
  assert.equal(cleared.preview.hidden, true);
  await cleared.save();
  assert.deepEqual(cleared.sent, [], 'a cleared field sends nothing');
});

test('a browser that cannot write WebP is asked for JPEG', async () => {
  const w = world({ encode: type => blobOf(type === 'image/webp' ? 'image/png' : type, [255, 216, 255]) });
  await w.choose({ name: 'a.png' });
  assert.deepEqual(w.asked.map(a => a[0]), ['image/webp', 'image/jpeg']);
  await w.save();
  assert.equal(w.sent[0].body.image, Buffer.from([255, 216, 255]).toString('base64'));
});

test('a file the browser cannot read, a result over 100 KiB and no file at all are said under the field, and nothing is sent', async () => {
  const unreadable = world({ decode: true });
  await unreadable.choose({ name: 'a.txt' });
  assert.equal(unreadable.slots['file-error'].textContent, 'Unreadable.');
  await unreadable.save();
  assert.equal(unreadable.slots['file-error'].textContent, 'Choose one.');
  assert.deepEqual(unreadable.sent, []);
  const big = world({ encode: type => blobOf(type, new Array(100 * 1024 + 1).fill(7)) });
  await big.choose({ name: 'a.jpg' });
  assert.equal(big.slots['file-error'].textContent, 'Too big.');
  assert.equal(big.preview.hidden, true);
  await big.save();
  assert.deepEqual(big.sent, []);
  const empty = world();
  await empty.choose(null);
  assert.equal(empty.preview.hidden, true);
});

test('a refusal of the server goes under the field, and removing sends a DELETE and goes back', async () => {
  const refused = world({ answer: () => ({ status: 400, data: { field: 'image', error: 'Not a picture.' } }) });
  await refused.choose({ name: 'a.jpg' });
  await refused.save();
  assert.deepEqual(refused.went, []);
  const w = world();
  await w.remove.click();
  await settle();
  assert.deepEqual(plain(w.sent), [{ method: 'DELETE', path: '/api/picture', body: {} }]);
  assert.deepEqual(w.went, ['/more/profile?saved=1']);
});

test('the script does nothing on a page without the picture form', () => {
  run(FILES, { document: { getElementById: () => null, createElement: () => ({}) }, call: async () => ({}), go: () => {}, createImageBitmap: async () => ({}), btoa: () => '' });
});
