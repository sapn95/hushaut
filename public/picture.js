// The picture on the profile page. The browser does the scaling, so that the
// server never has to decode an image: the chosen file is cropped to a square
// from its centre, drawn at 256 pixels on a canvas, and sent as WebP or, where
// the browser cannot write WebP, as JPEG. The canvas is also the preview: the
// content-security-policy has no `blob:` in `img-src`, and drawing on a canvas
// needs none. What is sent is what the preview shows.
import { go } from './lib/api.js';
import { clearErrors, fieldError, report, send } from './lib/form.js';

/** The side of the picture, in pixels. */
const SIZE = 256;

/** What the server stores at most: 100 KiB. It checks again. */
const MAX_BYTES = 100 * 1024;

const form = document.getElementById('picture-form');
const input = document.getElementById('picture-file');
const canvas = document.getElementById('picture-canvas');

/** The base64 text of the scaled picture, or null while none is chosen. */
let ready = null;

/**
 * The number of the latest choice. Scaling takes several asynchronous steps on
 * one shared canvas, so a slow older file could otherwise finish after a newer
 * one and be shown or sent in its place. Every step checks that its own number
 * is still the latest, and clearing the field counts as a choice too.
 */
let generation = 0;

const toBlob = (type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));

/** The bytes of a blob as base64, in pieces so that a long list of arguments does not break. */
async function base64Of(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/**
 * Draws the centre square of `file` on the canvas and returns it as a blob of
 * at most MAX_BYTES, or null. Returns undefined when a newer choice has taken
 * over: the canvas then belongs to that one and this call must leave it alone.
 */
async function scale(file, mine) {
  const bitmap = await createImageBitmap(file);
  if (mine !== generation) {
    bitmap.close?.();
    return undefined;
  }
  const side = Math.min(bitmap.width, bitmap.height);
  canvas.width = SIZE;
  canvas.height = SIZE;
  canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
  bitmap.close?.();
  // A browser that cannot write WebP answers with a PNG for that request, and then JPEG is asked for.
  let blob = await toBlob('image/webp', 0.85);
  if (mine !== generation) return undefined;
  if (!blob || blob.type !== 'image/webp') {
    blob = await toBlob('image/jpeg', 0.88);
    if (mine !== generation) return undefined;
  }
  return blob && blob.size <= MAX_BYTES ? blob : null;
}

async function choose() {
  generation += 1;
  const mine = generation;
  clearErrors(form);
  ready = null;
  document.getElementById('picture-preview').hidden = true;
  const [file] = input.files;
  if (!file) return;
  try {
    const blob = await scale(file, mine);
    if (blob === undefined) return;
    if (!blob) {
      fieldError(form, 'file', form.dataset.msgBig);
      return;
    }
    const text = await base64Of(blob);
    if (mine !== generation) return;
    ready = text;
    document.getElementById('picture-preview').hidden = false;
  } catch {
    // A file the browser cannot read as an image, or a canvas it refuses. An older choice stays silent.
    if (mine === generation) fieldError(form, 'file', form.dataset.msgUnreadable);
  }
}

if (form) {
  input.addEventListener('change', () => { void choose(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (ready === null) {
      clearErrors(form);
      fieldError(form, 'file', form.dataset.msgChoose);
      return;
    }
    const result = await send(form, 'PUT', '/api/picture', { image: ready });
    if (result.busy) return;
    if (result.status === 200) go('/more/profile?saved=1');
    else report(form, result);
  });
  document.getElementById('picture-remove')?.addEventListener('click', async () => {
    const result = await send(form, 'DELETE', '/api/picture', {});
    if (result.busy) return;
    if (result.status === 200) go('/more/profile?saved=1');
    else report(form, result);
  });
}
