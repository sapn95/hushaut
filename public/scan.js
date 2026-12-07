// Fills the new-expense form from a Swiss QR-bill: from the camera, from a
// photo, or from a picture another app shared to hushaut. It only writes into
// the fields and fires their `input` event, so the form's own script keeps the
// preview current; the person looks at the result and saves. Nothing is booked
// here, and nothing leaves the device: this file makes no request at all. The
// image and the code are read by the browser's own BarcodeDetector, and what
// they say is put on the page with textContent, never as markup.
import { groupIban, groupReference, amountInText, formFill, parseQrBill, sharedPurpose } from './lib/qrbill.js';
import { sweepHandover, takeHandover } from './lib/handover.js';

const root = document.getElementById('scan');
const byId = id => document.getElementById(id);
const text = root?.dataset ?? {};

/** How often the camera picture is looked at for a code, in milliseconds. */
const LOOK_EVERY_MS = 250;
/** The width of the preview of a shared picture, in pixels. */
const PREVIEW_WIDTH = 160;

let detector = null;
let stream = null;
let timer = null;
// Counts starts and stops of the camera, so that an answer of getUserMedia that arrives after a stop is dropped and its tracks are stopped.
let session = 0;

/** Says something under the buttons, or nothing. */
function say(message) {
  const slot = byId('scan-message');
  slot.textContent = message ?? '';
  slot.hidden = !message;
}

/** The sentence for the reason a code is no bill. */
function refusal(reason) {
  const key = `msgErr${reason[0].toUpperCase()}${reason.slice(1)}`;
  return text[key] ?? text.msgErrHeader;
}

/** Whether this browser can read QR codes: the detector is there and lists the format. */
async function canRead() {
  if (typeof BarcodeDetector === 'undefined') return false;
  try {
    return (await BarcodeDetector.getSupportedFormats()).includes('qr_code');
  } catch {
    return false;
  }
}

/** Sets a field and tells the form's script, which listens for `input`. */
function setField(id, value) {
  const field = byId(id);
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Puts a read bill into the form and the box under it. The category and the split stay as the form has them. */
function apply(bill) {
  const day = byId('day');
  const fill = formFill(bill, { today: day.defaultValue });
  // Always written, also when empty, so a bill with no usable amount does not leave the amount of an earlier scan in the form.
  setField('amount', fill.amount);
  setField('purpose', fill.purpose);
  // The day the form offered when it was written is today, in the household's zone.
  setField('day', fill.day);
  byId('scan-creditor').textContent = bill.creditor.name;
  byId('scan-iban').textContent = groupIban(bill.iban);
  byId('scan-reference').textContent = groupReference(bill.referenceType, bill.reference) || '\u2013';
  const note = byId('scan-note');
  const noteText = fill.note ? text[`msgNote${fill.note[0].toUpperCase()}${fill.note.slice(1)}`] : '';
  note.textContent = noteText;
  note.hidden = !noteText;
  byId('scan-box').hidden = false;
  say(text.msgRead);
}

/**
 * Looks through what the detector found. The first code that is a bill is
 * applied and true is returned. A code that is none is said so, and the
 * search goes on, so a camera looking at another code does not stop.
 */
function offer(codes) {
  let refused = null;
  for (const code of codes) {
    const result = parseQrBill(typeof code.rawValue === 'string' ? code.rawValue : '');
    if (result.ok) {
      apply(result.bill);
      return true;
    }
    refused ??= result.reason;
  }
  if (refused) say(refusal(refused));
  return false;
}

/** Stops the camera: the tracks, the picture and the loop. Safe to call at any time. */
function stopCamera() {
  session += 1;
  clearTimeout(timer);
  timer = null;
  if (stream) for (const track of stream.getTracks()) track.stop();
  stream = null;
  const video = byId('scan-video');
  if (video) video.srcObject = null;
  const view = byId('scan-view');
  if (view) view.hidden = true;
}

async function look(mine) {
  if (mine !== session) return;
  const video = byId('scan-video');
  try {
    if (video.readyState >= 2) {
      const codes = await detector.detect(video);
      // The camera may have been closed or restarted while the detector worked: that result is not for this session.
      if (mine !== session) return;
      if (offer(codes)) {
        stopCamera();
        return;
      }
    }
  } catch {
    // A frame that cannot be read is skipped; the next one may be fine.
  }
  if (mine === session) timer = setTimeout(() => look(mine), LOOK_EVERY_MS);
}

async function startCamera() {
  stopCamera();
  say(null);
  const mine = session;
  let opened;
  try {
    opened = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
  } catch {
    say(text.msgCamera);
    return;
  }
  if (mine !== session) {
    for (const track of opened.getTracks()) track.stop();
    return;
  }
  stream = opened;
  const video = byId('scan-video');
  video.srcObject = stream;
  byId('scan-view').hidden = false;
  try {
    await video.play();
  } catch {
    // Autoplay may be refused until the person taps again; the view stays and the loop waits for frames.
  }
  look(mine);
}

/** Reads a picture file: a photo the person chose, or a picture shared to the app. Returns the bitmap's code result: true when a bill was found. */
async function readImage(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    say(text.msgImage);
    return { found: false, bitmap: null };
  }
  let found = false;
  try {
    const codes = detector ? await detector.detect(bitmap) : [];
    found = offer(codes);
    if (!found && codes.length === 0 && detector) say(text.msgNone);
  } catch {
    say(text.msgNone);
  }
  return { found, bitmap };
}

/** Draws a small copy of the picture. A canvas needs neither blob: nor data: in the content security policy. */
function preview(bitmap) {
  const canvas = byId('scan-preview');
  const scale = Math.min(1, PREVIEW_WIDTH / bitmap.width);
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  canvas.hidden = false;
}

/** Fills what the shared words allow when no bill was read: a purpose, and an amount only when one is clearly named. */
function fillFromWords({ title, text: words }) {
  const purpose = sharedPurpose({ title, text: words });
  if (purpose && byId('purpose').value === '') setField('purpose', purpose);
  const rappen = amountInText(`${title}\n${words}`);
  if (rappen !== null && byId('amount').value === '') {
    setField('amount', `${Math.trunc(rappen / 100)}.${String(rappen % 100).padStart(2, '0')}`);
    return true;
  }
  return false;
}

/** The shared item the worker kept: preview or file name, the code if there is one, else the words. */
async function takeShared() {
  const item = await takeHandover(caches, Date.now());
  if (!item) {
    say(text.msgLost);
    return;
  }
  byId('scan-shared').hidden = false;
  let found = false;
  if (item.file) {
    byId('scan-file-name').textContent = item.file.name;
    if (item.file.type.startsWith('image/')) {
      const read = await readImage(item.file.blob);
      found = read.found;
      if (read.bitmap) {
        try { preview(read.bitmap); } catch { /* the file name stays */ }
        read.bitmap.close?.();
      }
    }
  }
  if (found) return;
  const typed = fillFromWords(item);
  // With no reader the page already says so; with a reader that found nothing, this is the message.
  if (typed) say(text.msgTextAmount);
  else if (detector || !item.file?.type.startsWith('image/')) say(text.msgNone);
}

async function start() {
  // A hand-over that nobody opened is deleted on any visit of this page.
  if (root.dataset.shared !== '1') await sweepHandover(caches, Date.now());
  if (await canRead()) {
    detector = new BarcodeDetector({ formats: ['qr_code'] });
    byId('scan-buttons').hidden = false;
    // A photo needs no camera, so the camera button goes alone when there is none.
    if (!navigator.mediaDevices?.getUserMedia) byId('scan-camera').hidden = true;
  } else {
    byId('scan-unsupported').hidden = false;
  }
  if (root.dataset.shared === '1') await takeShared();
}

if (root) {
  byId('scan-camera').addEventListener('click', () => { void startCamera(); });
  byId('scan-close').addEventListener('click', stopCamera);
  byId('scan-photo').addEventListener('click', () => byId('scan-file').click());
  byId('scan-file').addEventListener('change', async () => {
    const file = byId('scan-file').files[0];
    byId('scan-file').value = '';
    if (!file) return;
    say(null);
    const read = await readImage(file);
    read.bitmap?.close?.();
  });
  // The camera must not stay on in a page that is hidden or left.
  window.addEventListener('pagehide', stopCamera);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stopCamera(); });
  void start();
}
