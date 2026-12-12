// The receipt photo on the expense pages: the card of the form (choose, preview,
// remove, and with a model the button that reads the photo) and the card of the
// expense page (the photo small, a tap shows it large, remove). The photo is an
// `<img>` of this site's own address; the preview before saving is a canvas, so
// `img-src` needs no `blob:` (docs/adr/0013-receipt-photo.md). public/receipt.js
// and public/receipt-detail.js fill and run them; the texts reach the scripts as
// data attributes, and nothing a model said is ever written into a page here.
import { t } from '../../i18n/index.mjs';
import { esc } from './layout.mjs';
import { banner, bannerSlot, button, card, formAttrs } from './parts.mjs';

/** The address of a receipt, with its digest so that a kept copy is never stale. */
export const receiptHref = ({ base, expense, receipt }) => `${base}/expenses/${expense.id}/receipt?v=${receipt.etag}`;

/** `data-msg-*` for each text the form script says. Every key is written out where it is used, as the i18n test needs. */
function formTexts(language) {
  const text = key => t(language, key);
  const pairs = {
    'msg-unreadable': text('receipt.f_unreadable'),
    'msg-big': text('receipt.f_big'),
    'msg-uploading': text('receipt.f_uploading'),
    'msg-read-network': text('receipt.read_network'),
    'msg-reading': text('receipt.reading'),
    'msg-read-done': text('receipt.read_done'),
    'msg-field-amount': text('receipt.read_field_amount'),
    'msg-field-day': text('receipt.read_field_day'),
    'msg-field-purpose': text('receipt.read_field_purpose'),
    'msg-read-currency': text('receipt.read_currency'),
    'msg-read-kept': text('receipt.read_kept'),
    'msg-read-mark': text('receipt.read_mark'),
  };
  return Object.entries(pairs).map(([name, value]) => ` data-${name}="${esc(value)}"`).join('');
}

/**
 * The card of the expense form. `expense` is the stored expense of an edit (or
 * undefined for a new one) and `receipt` its stored photo, if any. `reader` is
 * the receipt reader when reading is on and the form is a new expense, else
 * null: without it there is no button and no sentence about where the photo
 * goes. The camera button is written hidden and the script shows it on a touch
 * device.
 */
export function receiptFormCard({ language, expense, receipt, reader = null, base = '' }) {
  const text = key => esc(t(language, key));
  const current = expense && receipt
    ? `<div class="receipt-current" id="receipt-current">
<p class="eyebrow">${text('receipt.f_current')}</p>
<img class="receipt-thumb" src="${esc(receiptHref({ base, expense, receipt }))}" alt="${text('receipt.alt')}" width="${receipt.width}" height="${receipt.height}">
<p class="hint" id="receipt-pending-remove" hidden>${text('receipt.f_pending_remove')}</p>
<div class="btn-row">
${button({ label: t(language, 'receipt.f_remove_saved'), kind: 'danger', id: 'receipt-remove-saved' })}
${button({ label: t(language, 'receipt.f_undo_remove'), kind: 'quiet', id: 'receipt-keep-saved', extra: { hidden: true } })}
</div>
</div>
<p class="hint">${text('receipt.f_replace_hint')}</p>`
    : '';
  const read = reader
    ? `<p class="hint" id="receipt-where">${text('receipt.read_where')}</p>
<div class="receipt-read" id="receipt-read-box" hidden>
${button({ label: t(language, 'receipt.read'), kind: 'secondary', id: 'receipt-read' })}
</div>
<p class="receipt-state" id="receipt-read-state" role="status" aria-live="polite" hidden></p>
<div id="receipt-read-note" hidden>${banner({ kind: 'info', text: t(language, 'receipt.read_note'), stack: true })}</div>`
    : '';
  const body = `${current}
<div class="field">
<label for="receipt-file">${text('receipt.f_choose')}</label>
<input type="file" id="receipt-file" name="receipt_file" accept="image/*" aria-describedby="receipt-hint receipt-file-error">
<input type="file" id="receipt-camera-file" accept="image/*" capture="environment" hidden tabindex="-1" aria-hidden="true">
<p class="hint" id="receipt-hint">${text('receipt.f_intro')}</p>
<p class="field-error" id="receipt-file-error" aria-live="polite" hidden></p>
</div>
<div class="receipt-tools">
${button({ label: t(language, 'receipt.f_camera'), kind: 'secondary', id: 'receipt-camera', extra: { hidden: true } })}
</div>
<div class="receipt-preview" id="receipt-preview" hidden>
<canvas id="receipt-canvas" class="receipt-canvas" role="img" aria-label="${text('receipt.f_preview')}"></canvas>
${button({ label: t(language, 'receipt.f_clear'), kind: 'quiet', id: 'receipt-clear' })}
</div>
${read}
<p class="receipt-state" id="receipt-upload-state" role="status" aria-live="polite" hidden></p>`;
  return `<div id="receipt-box"${reader ? ` data-read="1" data-read-timeout="${reader.timeoutMs + 5000}"` : ''}${expense && receipt ? ' data-saved="1"' : ''}${formTexts(language)}>
${card({ title: t(language, 'receipt.f_title'), body })}
</div>`;
}

/**
 * The receipt on the expense page. `editable` is true for a live expense in an
 * open month, which is the only one whose receipt may be removed. A deleted
 * expense and one in a closed month still show the photo.
 */
export function receiptDetailCard({ language, expense, receipt, editable, base = '' }) {
  const text = key => esc(t(language, key));
  if (!receipt) {
    return editable ? card({ title: t(language, 'receipt.title'), body: `<p class="hint">${text('receipt.none')}</p>` }) : '';
  }
  const href = esc(receiptHref({ base, expense, receipt }));
  const remove = editable ? `\n<div class="btn-row">\n${button({ label: t(language, 'receipt.remove'), kind: 'danger', id: 'receipt-remove-open' })}\n</div>` : '';
  const body = `<button type="button" class="receipt-open" id="receipt-open" aria-label="${text('receipt.open')}"><img class="receipt-thumb" src="${href}" alt="${text('receipt.alt')}" width="${receipt.width}" height="${receipt.height}"></button>${remove}`;
  const viewer = `<dialog class="dialog receipt-dialog" id="receipt-dialog" aria-label="${text('receipt.title')}">
<img class="receipt-large" id="receipt-large" data-src="${href}" alt="${text('receipt.alt')}">
${button({ label: t(language, 'receipt.close'), kind: 'secondary', id: 'receipt-close' })}
</dialog>`;
  const confirm = editable ? `
<dialog class="dialog" id="receipt-remove-dialog" aria-labelledby="receipt-remove-title">
<form id="receipt-remove-form" data-id="${expense.id}" data-version="${expense.version}" data-next="${esc(base)}/expenses/${expense.id}?saved=1"${formAttrs(language)}>
<h2 class="dialog-title" id="receipt-remove-title">${text('receipt.remove_title')}</h2>
<p>${text('receipt.remove_text')}</p>
${bannerSlot()}
<div class="dialog-actions">
${button({ label: t(language, 'receipt.cancel'), kind: 'secondary', id: 'receipt-remove-cancel', extra: { autofocus: true } })}
${button({ label: t(language, 'receipt.remove'), kind: 'danger-fill', type: 'submit', id: 'receipt-remove-confirm' })}
</div>
</form>
</dialog>` : '';
  return `${card({ title: t(language, 'receipt.title'), body })}\n${viewer}${confirm}`;
}

/** The notice after a save whose photo did not arrive (`?receipt=failed`). */
export const uploadFailedNotice = language => banner({ kind: 'error', text: t(language, 'receipt.upload_failed') });
