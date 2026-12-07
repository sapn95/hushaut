// The two pieces of the new-expense page that read a bill: the card with the
// buttons, above the form, and the read-only box under it. Both are written
// hidden or empty. public/scan.js decides what the browser can do (a camera,
// the BarcodeDetector) and fills them with textContent, so nothing read from
// a code ever becomes markup. The texts reach the script as data attributes.
import { t } from '../../i18n/index.mjs';
import { esc } from './layout.mjs';
import { banner, button, card } from './parts.mjs';

/** `data-msg-*` for each text the script says. Every key is written out where it is used, as the i18n test needs. */
function textAttrs(language) {
  const text = key => t(language, key);
  const pairs = {
    'msg-camera': text('scan.msg_camera'),
    'msg-image': text('scan.msg_image'),
    'msg-none': text('scan.msg_none'),
    'msg-lost': text('scan.msg_lost'),
    'msg-text-amount': text('scan.msg_text_amount'),
    'msg-read': text('scan.msg_read'),
    'msg-err-header': text('scan.err_header'),
    'msg-err-lines': text('scan.err_lines'),
    'msg-err-iban': text('scan.err_iban'),
    'msg-err-country': text('scan.err_country'),
    'msg-err-creditor': text('scan.err_creditor'),
    'msg-err-amount': text('scan.err_amount'),
    'msg-err-currency': text('scan.err_currency'),
    'msg-err-reference': text('scan.err_reference'),
    'msg-note-eur': text('scan.note_eur'),
    'msg-note-open': text('scan.note_open'),
    'msg-note-large': text('scan.note_large'),
  };
  return Object.entries(pairs).map(([name, value]) => ` data-${name}="${esc(value)}"`).join('');
}

/**
 * The card above the form. `shared` is the marker of the address: `1` when the
 * service worker took a shared item (the script collects it), `none` when
 * somebody shared without a worker (a line says what works), else null.
 */
export function scanCard({ language, shared = null }) {
  const text = key => t(language, key);
  const body = `<p class="hint">${esc(text('scan.intro'))}</p>
<div id="scan-buttons" class="scan-buttons" hidden>
${button({ label: text('scan.camera'), kind: 'secondary', id: 'scan-camera' })}
${button({ label: text('scan.photo'), kind: 'secondary', id: 'scan-photo' })}
</div>
<input type="file" id="scan-file" accept="image/*" hidden>
<p class="hint" id="scan-unsupported" hidden>${esc(text('scan.unsupported'))}</p>
<div id="scan-view" class="scan-view" hidden>
<video id="scan-video" class="scan-video" playsinline muted aria-label="${esc(text('scan.view'))}"></video>
${button({ label: text('scan.close'), kind: 'quiet', id: 'scan-close' })}
</div>
<div class="scan-shared" id="scan-shared" hidden>
<canvas id="scan-preview" class="scan-preview" role="img" aria-label="${esc(text('scan.preview'))}" hidden></canvas>
<p class="hint mono" id="scan-file-name"></p>
</div>
<p class="scan-message" id="scan-message" role="status" aria-live="polite" hidden></p>
${shared === 'none' ? banner({ kind: 'info', text: text('scan.share_none'), stack: true }) : ''}`;
  return `<div id="scan" class="scan"${shared === '1' ? ' data-shared="1"' : ''}${textAttrs(language)}>
${card({ title: text('scan.title'), body })}
</div>`;
}

/** The read-only box under the form: payee, IBAN and reference, to compare with the paper. Empty and hidden until a bill is read. */
export function scanBox({ language }) {
  const text = key => t(language, key);
  const row = (id, label) => `<div class="scan-row"><dt>${esc(label)}</dt><dd class="mono" id="${id}"></dd></div>`;
  return `<section class="card scan-box" id="scan-box" aria-label="${esc(text('scan.box_title'))}" hidden>
<h2 class="card-title">${esc(text('scan.box_title'))}</h2>
<dl class="scan-list">
${row('scan-creditor', text('scan.box_creditor'))}
${row('scan-iban', text('scan.box_iban'))}
${row('scan-reference', text('scan.box_reference'))}
</dl>
<p class="hint" id="scan-note" hidden></p>
<p class="hint">${esc(text('scan.box_hint'))}</p>
</section>`;
}
