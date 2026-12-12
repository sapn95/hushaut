// The receipt photo on the expense form (docs/adr/0013-receipt-photo.md). The
// browser does the scaling, so the server never decodes an image: the chosen
// file is drawn on a canvas at most 1600 pixels on the long side and written
// as JPEG, which drops the EXIF block with its location. The canvas is also the
// preview: the content-security-policy has no `blob:` in `img-src`, and a
// canvas needs none. What is sent is what the preview shows.
//
// The photo goes after the expense, in a request of its own: expense-form.js
// calls `form.afterSave({ id, version })` once the expense is saved, so a photo
// that fails never loses the expense. With a model set up (data-read on the
// box) a button asks the server to read the photo; the answer only fills the
// fields of the form, with `.value` and never as markup, and the person checks
// and saves.
import { call } from './lib/api.js';
import { fieldError } from './lib/form.js';
import { formatAmount } from './lib/money.js';

/** The longest side of the scaled photo, in pixels. The server accepts 2400. */
const MAX_SIDE = 1600;

/** What a photo should weigh after scaling: 600 KiB. The server's hard limit is 700 KiB. */
const TARGET_BYTES = 600 * 1024;

/** Tries in order: a share of the full size and a JPEG quality. The first that fits is used. */
const ATTEMPTS = [[1, 0.82], [1, 0.7], [1, 0.55], [0.75, 0.7], [0.5, 0.7]];

/** A photo upload on a slow mobile line may take longer than a form call. */
const UPLOAD_TIMEOUT_MS = 60_000;

const form = document.getElementById('expense-form');
const box = document.getElementById('receipt-box');
const byId = id => document.getElementById(id);

/** The base64 text of the scaled photo, or null while none is chosen. */
let photo = null;

/** The choice that is being scaled right now, or null. A save waits for it, so a photo the person chose is never dropped for being slow. */
let choosing = null;

/** The latest choice failed (too big, unreadable): the person was told, and a save then says the photo did not arrive. */
let chooseFailed = false;

/** The saved receipt is marked to go when the expense is saved. */
let removeSaved = false;

/**
 * The number of the latest choice. Scaling takes several asynchronous steps on
 * one shared canvas, so a slow older file could otherwise finish after a newer
 * one and be shown or sent in its place. Clearing counts as a choice too, and so
 * does a new reading: an answer for an older photo is dropped.
 */
let generation = 0;

/** The generation of the reading that is under way, or null. A new choice, or clearing, lets go of it: its answer is for another photo. */
let reading = null;

/** Gives the read button back, for a photo that was chosen or cleared while an older one was being read. */
function releaseRead() {
  reading = null;
  const button = byId('receipt-read');
  button?.removeAttribute('aria-disabled');
  button?.removeAttribute('aria-busy');
}

/** The bytes of a blob as base64, in pieces so that a long list of arguments does not break. */
async function base64Of(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/**
 * Shows `text` in the status line `id`, or hides the line for no text. A
 * failure is marked `data-state="error"`: the stylesheet gives it the error
 * colour and a sign, and it is announced at once (role alert) where a success
 * is polite.
 */
function say(id, text, { error = false } = {}) {
  const line = byId(id);
  if (!line) return;
  line.textContent = text ?? '';
  line.hidden = !text;
  if (error) line.dataset.state = 'error';
  else delete line.dataset.state;
  line.setAttribute('role', error ? 'alert' : 'status');
}

/** The bitmap of a file, turned the way the camera held it. A browser that does not know the option gets the plain call. */
async function bitmapOf(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return createImageBitmap(file);
  }
}

/**
 * Draws `file` on the canvas and returns it as a JPEG blob that fits
 * TARGET_BYTES, or null when no try fits. Returns undefined when a newer choice
 * has taken over: the canvas then belongs to that one and this call leaves it alone.
 */
async function scale(file, mine) {
  const canvas = byId('receipt-canvas');
  const bitmap = await bitmapOf(file);
  try {
    if (mine !== generation) return undefined;
    const ratio = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    for (const [share, quality] of ATTEMPTS) {
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio * share));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio * share));
      const context = canvas.getContext('2d');
      // A JPEG has no transparency, and a transparent PNG would turn black.
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (mine !== generation) return undefined;
      // A browser that cannot write JPEG answers with a PNG: nothing is sent then.
      if (!blob || blob.type !== 'image/jpeg') return null;
      if (blob.size <= TARGET_BYTES) return blob;
    }
    return null;
  } finally {
    bitmap.close?.();
  }
}

function clear() {
  generation += 1;
  releaseRead();
  photo = null;
  choosing = null;
  chooseFailed = false;
  byId('receipt-preview').hidden = true;
  if (byId('receipt-read-box')) byId('receipt-read-box').hidden = true;
  say('receipt-read-state', '');
  byId('receipt-file').value = '';
  const camera = byId('receipt-camera-file');
  if (camera) camera.value = '';
  form.querySelector('[name="receipt_file"]')?.removeAttribute('aria-invalid');
  const slot = byId('receipt-file-error');
  slot.textContent = '';
  slot.hidden = true;
  // The button that was pressed is hidden now: the keyboard goes on at the file field, not at the top of the page.
  byId('receipt-file').focus?.();
}

/** Starts a choice and remembers it, so that a save can wait for it. */
function choose(file) {
  const run = scaleChoice(file);
  choosing = run;
  return run.finally(() => { if (choosing === run) choosing = null; });
}

async function scaleChoice(file) {
  generation += 1;
  releaseRead();
  const mine = generation;
  chooseFailed = false;
  photo = null;
  byId('receipt-preview').hidden = true;
  if (byId('receipt-read-box')) byId('receipt-read-box').hidden = true;
  say('receipt-read-state', '');
  const slot = byId('receipt-file-error');
  slot.textContent = '';
  slot.hidden = true;
  if (!file) return;
  try {
    const blob = await scale(file, mine);
    if (blob === undefined) return;
    if (!blob) {
      chooseFailed = true;
      fieldError(form, 'receipt_file', box.dataset.msgBig);
      return;
    }
    const text = await base64Of(blob);
    if (mine !== generation) return;
    photo = text;
    byId('receipt-preview').hidden = false;
    if (byId('receipt-read-box')) byId('receipt-read-box').hidden = false;
  } catch {
    // A file the browser cannot read as an image, or a canvas it refuses. An older choice stays silent.
    if (mine === generation) {
      chooseFailed = true;
      fieldError(form, 'receipt_file', box.dataset.msgUnreadable);
    }
  }
}

/** The fields of the form a reading may fill, in the order the summary names them. */
const FILLED = [['amount', 'amount', 'msgFieldAmount'], ['day', 'day', 'msgFieldDay'], ['purpose', 'purpose', 'msgFieldPurpose']];

/** The fields the person typed in. A reading never replaces one of them. */
const typed = new Set();

/** True while this script writes into a field, so that its own `input` event is not taken for the person's. */
let filling = false;

/** The small "read from the photo" labels shown next to the fields a reading filled, by field id. */
const marks = new Map();

function unmark(id) {
  const mark = marks.get(id);
  if (!mark) return;
  mark.hidden = true;
  marks.delete(id);
}

/** Puts a label under a field that a reading filled, so that the person finds what changed without scrolling back through the form. */
function mark(id, field) {
  unmark(id);
  const holder = field.closest?.('.field');
  if (!holder) return;
  const label = document.createElement('p');
  label.className = 'hint read-mark';
  label.textContent = box.dataset.msgReadMark;
  holder.append(label);
  marks.set(id, label);
}

/** Writes into a field of the form the way a person would, so that the form's own script follows. */
function fill(id, value) {
  const field = byId(id);
  if (!field) return false;
  filling = true;
  try {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  } finally {
    filling = false;
  }
  mark(id, field);
  return true;
}

/**
 * Puts what the model read into the form, and says what it did. Only the three
 * values and a currency are looked at. A field the person typed in is left as
 * it is, and the line says so: the model may be wrong, or follow an instruction
 * printed on the receipt, and a typed value is never taken back without a word.
 */
function apply(values) {
  const done = [];
  const kept = [];
  let amountFilled = false;
  let first = null;
  for (const [key, id, text] of FILLED) {
    if (values?.[key] === undefined) continue;
    const value = key === 'amount' ? (Number.isSafeInteger(values.amount) ? formatAmount(values.amount) : null) : typeof values[key] === 'string' ? values[key] : null;
    if (value === null) continue;
    // A field the person emptied again is free to fill.
    if (typed.has(id) && byId(id).value !== '') {
      kept.push(box.dataset[text]);
    } else if (fill(id, value)) {
      done.push(box.dataset[text]);
      first ??= byId(id);
      if (key === 'amount') amountFilled = true;
    }
  }
  const lines = [];
  if (done.length) lines.push(box.dataset.msgReadDone.replace('{fields}', done.join(', ')));
  if (kept.length) lines.push(box.dataset.msgReadKept.replace('{fields}', kept.join(', ')));
  // The server drops the amount of a receipt in another currency; the page says that nothing was taken from the receipt (a typed amount stays).
  if (typeof values?.currency === 'string' && values.currency !== 'CHF' && !amountFilled) lines.push(box.dataset.msgReadCurrency.replace('{currency}', values.currency));
  say('receipt-read-state', lines.join(' '));
  // The note that a model read the values stays as long as the page does.
  byId('receipt-read-note').hidden = done.length === 0 && lines.length === 0;
  // The card is at the end of the form and the fields are higher up: bring the first one into view, without moving the focus (a keyboard would open on a phone).
  first?.scrollIntoView?.({ block: 'center' });
}

async function read() {
  const button = byId('receipt-read');
  // Not `disabled`: a disabled button that has the focus drops it, and the keyboard starts again at the top of the page.
  // A reading of an older photo does not count: choosing or clearing let go of it.
  if (photo === null || reading !== null) return;
  generation += 1;
  const mine = generation;
  reading = mine;
  button.setAttribute('aria-disabled', 'true');
  button.setAttribute('aria-busy', 'true');
  say('receipt-read-state', box.dataset.msgReading);
  const result = await call('POST', '/api/receipt/read', { image: photo }, { timeoutMs: Number(box.dataset.readTimeout) || 65_000 });
  // A newer choice, or clearing the photo, while the model was reading: its answer is for another photo, and the button belongs to whoever reads now.
  if (reading !== mine) return;
  releaseRead();
  if (result.status === 200 && result.data?.values) apply(result.data.values);
  else say('receipt-read-state', result.data?.error ?? box.dataset.msgReadNetwork, { error: true });
}

/**
 * Called by expense-form.js once the expense is saved: sends the photo, or
 * deletes the saved one that was marked, with the version the save answered.
 * Resolves with 'ok', 'failed' (also for a photo that was chosen but could not be scaled), or null when there is nothing to do. It never
 * throws and never loses the expense: a failure only changes the page that
 * follows.
 */
async function afterSave({ id, version }) {
  // A photo that is still being scaled is waited for: the person chose it, and a save must not drop it silently.
  // A choice made meanwhile replaces the one that was waited for, so the wait goes on until none is left.
  while (choosing !== null) {
    say('receipt-upload-state', box.dataset.msgUploading);
    const waited = choosing;
    await waited;
    // The finally of `choose` clears it too; this keeps the loop from ever spinning on a settled choice.
    if (choosing === waited) choosing = null;
  }
  // A photo that could not be scaled was reported at the field; the save says once more that it did not arrive.
  const lost = photo === null && chooseFailed;
  if (photo === null && !removeSaved) return lost ? 'failed' : null;
  say('receipt-upload-state', box.dataset.msgUploading);
  const result = photo !== null
    ? await call('PUT', `/api/expenses/${id}/receipt`, { image: photo, version }, { timeoutMs: UPLOAD_TIMEOUT_MS })
    : await call('DELETE', `/api/expenses/${id}/receipt`, { version }, { timeoutMs: UPLOAD_TIMEOUT_MS });
  return result.status === 200 && !lost ? 'ok' : 'failed';
}

/** The saved receipt of an edit: marked to go with the save, or kept. */
function markRemoval(on) {
  removeSaved = on;
  byId('receipt-remove-saved').hidden = on;
  byId('receipt-keep-saved').hidden = !on;
  byId('receipt-pending-remove').hidden = !on;
  // The stylesheet dims the saved photo while it is marked, so that it no longer looks kept.
  const current = byId('receipt-current');
  if (current) {
    if (on) current.dataset.removing = '1';
    else delete current.dataset.removing;
  }
  // The pressed button is hidden now: the focus goes to the one that takes its place.
  byId(on ? 'receipt-keep-saved' : 'receipt-remove-saved').focus?.();
}

if (form && box) {
  form.afterSave = afterSave;
  // What the person types is theirs: a reading does not replace it (see apply).
  for (const [, id] of FILLED) {
    byId(id)?.addEventListener('input', () => {
      if (filling) return;
      typed.add(id);
      unmark(id);
    });
  }
  byId('receipt-file').addEventListener('change', () => { void choose(byId('receipt-file').files[0]); });
  byId('receipt-clear').addEventListener('click', clear);
  // A camera button only where there is a touch screen. The plain field already offers the camera on a phone; this one asks for it first.
  const camera = byId('receipt-camera');
  if (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) {
    camera.hidden = false;
    camera.addEventListener('click', () => byId('receipt-camera-file').click());
    byId('receipt-camera-file').addEventListener('change', () => { void choose(byId('receipt-camera-file').files[0]); });
  }
  byId('receipt-read')?.addEventListener('click', () => { void read(); });
  byId('receipt-remove-saved')?.addEventListener('click', () => markRemoval(true));
  byId('receipt-keep-saved')?.addEventListener('click', () => markRemoval(false));
}
