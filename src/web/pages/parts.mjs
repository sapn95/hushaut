// The pieces pages are built from. Each takes plain text for what a person
// could have typed (and escapes it) and HTML only where the argument says so
// (`body`, `html`, `valueHtml`), so a page never has to think about escaping
// twice. The class names are the ones in public/app.css.
import { t } from '../../i18n/index.mjs';
import { esc } from './layout.mjs';

/**
 * Where a person goes to add somebody: the administration page for an
 * administrator, the read-only list of members for anybody else (who can only
 * see who is there and must ask an administrator). Without the household prefix.
 */
export const peoplePath = member => (member.role === 'admin' ? '/more/admin' : '/more/members');

/**
 * Attributes as a string, for a part that lets a page add some: `true` writes
 * the bare name, `false`, null and undefined write nothing. A name that could
 * carry a script or a style (`style`, `on...`) throws: the Content-Security-
 * Policy would refuse it anyway, and a quiet failure in the browser is worse.
 */
export function attrs(map = {}) {
  let out = '';
  for (const [name, value] of Object.entries(map)) {
    if (!/^[a-z][a-z0-9-]*$/.test(name) || name === 'style' || name.startsWith('on')) throw new Error(`attribute "${name}" is not allowed`);
    if (value === false || value === null || value === undefined) continue;
    out += value === true ? ` ${name}` : ` ${name}="${esc(value)}"`;
  }
  return out;
}

/** An element id, for a part that builds `<id>-hint` and `<id>-error` from it. */
function idOf(id) {
  if (!/^[a-z][a-z0-9_-]*$/.test(id)) throw new Error(`id "${id}" is not allowed`);
  return id;
}

/** The dashed line inside a receipt. */
export const rule = () => '<div class="rule" aria-hidden="true"></div>';

/**
 * The till receipt: pinned with an amber magnet, a head line (`label` left,
 * `meta` right), the paper with `body` (HTML), and the torn edge.
 */
export function receipt({ label, meta = '', body, ariaLabel = label }) {
  return `<section class="receipt" aria-label="${esc(ariaLabel)}">
<span class="pin" aria-hidden="true"></span>
<div class="paper">
<div class="receipt-head"><span>${esc(label)}</span><span>${esc(meta)}</span></div>
${body}
</div>
<div class="edge" aria-hidden="true"></div>
</section>`;
}

/** A white card with an optional heading (`level` 2 or 3). `body` is HTML. */
export function card({ title, body, level = 2, className = '' }) {
  const h = level === 3 ? 3 : 2;
  const heading = title ? `<h${h} class="card-title">${esc(title)}</h${h}>\n` : '';
  return `<section class="card${className ? ` ${esc(className)}` : ''}">
${heading}${body}
</section>`;
}

/**
 * A line with a label, dots and a value, as on a till receipt. `note` is a
 * second, quieter text after the label. `value` is text, `valueHtml` a
 * built piece such as `amount()`. The dots are decoration: a screen reader
 * skips them.
 */
export function leader({ label, note, value, valueHtml, strong = false }) {
  const end = valueHtml ?? `<span class="mono">${esc(value)}</span>`;
  return `<div class="leader${strong ? ' leader-strong' : ''}"><span class="leader-label">${esc(label)}</span>${note ? `<span class="leader-note">${esc(note)}</span>` : ''}<span class="dots" aria-hidden="true"></span>${end}</div>`;
}

/**
 * A form field: label, control, hint and an error slot. The control points at
 * both with aria-describedby, and the slot is always there (empty and hidden)
 * so that a script can fill it without building markup. `options`, a list of
 * `{ value, label, selected }`, makes a select. `extra` adds attributes to
 * the control (see `attrs`). An `error` marks the control invalid.
 */
export function field({ id, name = id, label, type = 'text', value, hint, error, options, extra = {} }) {
  idOf(id);
  const describedBy = [hint ? `${id}-hint` : null, `${id}-error`].filter(Boolean).join(' ');
  const common = `id="${id}" name="${esc(name)}" aria-describedby="${describedBy}"${error ? ' aria-invalid="true"' : ''}${attrs(extra)}`;
  const control = options
    ? `<select ${common}>${options.map(o => `<option value="${esc(o.value)}"${o.selected ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`
    : `<input ${common} type="${esc(type)}"${value === undefined ? '' : ` value="${esc(value)}"`}>`;
  return `<div class="field">
<label for="${id}">${esc(label)}</label>
${control}
${hint ? `<p class="hint" id="${id}-hint">${esc(hint)}</p>\n` : ''}<p class="field-error" id="${id}-error" aria-live="polite"${error ? '' : ' hidden'}>${esc(error ?? '')}</p>
</div>`;
}

/**
 * A notice. `kind` is info, success, error or undo; `action` is `{ href, label }` for a link or `{ label, id }` for a button.
 * `stack` puts the action under the text on a phone, for a text long enough that a column beside the action would be narrow.
 */
export function banner({ kind = 'info', text, action, stack = false }) {
  if (!['info', 'success', 'error', 'undo'].includes(kind)) throw new Error(`banner kind "${kind}" is not known`);
  const act = !action ? '' : action.href
    ? `<a class="banner-action" href="${esc(action.href)}">${esc(action.label)}</a>`
    : `<button type="button" class="banner-action"${action.id ? ` id="${idOf(action.id)}"` : ''}>${esc(action.label)}</button>`;
  return `<div class="banner banner-${kind}${stack ? ' banner-stack' : ''}" role="${kind === 'error' ? 'alert' : 'status'}"><p class="banner-text">${esc(text)}</p>${act}</div>`;
}

/** The empty, hidden banner a form's script fills when a call fails (see public/lib/form.js). */
export const bannerSlot = () => '<div class="banner" data-banner role="alert" hidden></div>';

const KINDS = ['primary', 'secondary', 'danger', 'danger-fill', 'quiet'];

/** A button, or a link that looks like one when `href` is given. */
export function button({ label, kind = 'primary', type = 'button', href, id, block = false, extra = {} }) {
  if (!KINDS.includes(kind)) throw new Error(`button kind "${kind}" is not known`);
  const cls = `btn btn-${kind}${block ? ' btn-block' : ''}`;
  if (href) return `<a class="${cls}" href="${esc(href)}"${id ? ` id="${idOf(id)}"` : ''}${attrs(extra)}>${esc(label)}</a>`;
  return `<button class="${cls}" type="${type === 'submit' ? 'submit' : 'button'}"${id ? ` id="${idOf(id)}"` : ''}${attrs(extra)}>${esc(label)}</button>`;
}

/** What a list shows when there is nothing in it. `action` is HTML, usually a `button()`. */
export function empty({ title, text, action = '' }) {
  return `<div class="empty">
<h2 class="empty-title">${esc(title)}</h2>
<p>${esc(text)}</p>
${action}
</div>`;
}

/**
 * An amount in the mono face. `text` is the number already formatted (the
 * shared money module does that, in whole Rappen), without a sign. `sign` is
 * -1, 0 or 1: it picks the colour, and with `signed` (the default) writes the
 * sign in front, `+` or the minus sign U+2212, and gives a screen reader the
 * word, because a lone minus sign is not read well. `signed: false` colours the number
 * and leaves the sentence around it to say what it is.
 */
export function amount({ text, sign = 0, signed = true, language = 'de' }) {
  const tone = sign > 0 ? ' pos' : sign < 0 ? ' neg' : '';
  if (!sign || !signed) return `<span class="amount${tone}">${esc(text)}</span>`;
  const mark = sign > 0 ? '+' : '\u2212';
  const word = t(language, sign > 0 ? 'amount.plus' : 'amount.minus');
  return `<span class="amount${tone}"><span aria-hidden="true">${mark}${esc(text)}</span><span class="sr-only">${esc(word)} ${esc(text)}</span></span>`;
}

/** The texts a form's script shows, as data attributes of the `<form>`. */
export function formAttrs(language) {
  const texts = { network: 'form.network', timeout: 'form.timeout', server: 'form.server', expired: 'session.expired', reload: 'session.reload' };
  return Object.entries(texts).map(([name, key]) => ` data-msg-${name}="${esc(t(language, key))}"`).join('');
}
