// The shopping list page. The server writes every item, so the page reads
// without a script; public/list.js adds, checks, edits and removes through the
// API and moves a checked item to the cart as the tap happens. The texts of an
// item are data, set into the page with esc() and, in the browser, with
// textContent. The CSP allows no inline script or style, so the behaviour
// reaches the script through data- attributes.
import { expenseHref, purposeOf } from '../../../public/lib/list.js';
import { t } from '../../i18n/index.mjs';
import { MAX_NOTE, MAX_TEXT } from '../../store/list.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { banner, button, card, field, formAttrs } from './parts.mjs';

const TICK = '<path d="m5 12 5 5 9-10"></path>';
const PENCIL = '<path d="M4 20h4L19 9l-4-4L4 16z"></path><path d="m13.5 6.5 4 4"></path>';
const CLOUD_OFF = '<path d="m3 3 18 18"></path><path d="M5.8 5.8A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.3-.2"></path><path d="M21.5 16.5A4.5 4.5 0 0 0 17.5 10h-1.8A7 7 0 0 0 10 5.1"></path>';
const BIN = '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"></path>';

/**
 * One row of the list. `done` rows sit in the cart. The note's span is always
 * there (hidden when empty), so that the script can fill a row the same way
 * whether the server or the script made it.
 */
function itemRow(item, language) {
  const text = key => t(language, key, { name: item.text });
  const note = `<span class="shop-note"${item.note ? '' : ' hidden'}>${esc(item.note)}</span>`;
  // Shown by the script while a change of this item waits on the device; the words are there, colour is never the only sign.
  const pending = `<span class="shop-pending" hidden>${esc(t(language, 'list.pending'))}</span>`;
  return `<li class="shop-item" data-id="${item.id}" data-version="${item.version}" data-text="${esc(item.text)}" data-note="${esc(item.note)}" data-done="${item.done ? 1 : 0}">
<button type="button" class="shop-tick" data-act="toggle" aria-pressed="${item.done}"><span class="shop-box" aria-hidden="true">${icon(TICK, 16)}</span><span class="shop-body"><span class="shop-text">${esc(item.text)}</span>${note}${pending}</span></button>
<button type="button" class="shop-tool" data-act="edit" aria-label="${esc(text('list.edit_item'))}">${icon(PENCIL, 20)}</button>
<button type="button" class="shop-tool" data-act="remove" aria-label="${esc(text('list.remove_item'))}">${icon(BIN, 20)}</button>
</li>`;
}

/** "Removed: Milk. Undo", made from the stored row, with what the undo needs in data attributes. */
function undoBox({ item, language }) {
  return `<div class="undo" id="undo-box" data-id="${item.id}" data-version="${item.version}"${formAttrs(language)}>
${banner({ kind: 'undo', text: t(language, 'list.removed', { name: item.text }), action: { label: t(language, 'list.undo'), id: 'undo' } })}
<div class="banner" data-banner role="alert" hidden></div>
</div>`;
}

/**
 * The page. `items` is what `stores.list.list()` returns, `suggestions` what
 * `suggestions()` returns, and `removed` the item just removed, when the
 * address says so (`?removed=<id>`), for the line that offers the undo.
 */
export function listPage({ member, language, version, nav, base = '', items, suggestions, removed = null }) {
  const text = key => t(language, key);
  const open = items.filter(item => !item.done);
  const done = items.filter(item => item.done);
  const addForm = `<form id="list-add" novalidate${formAttrs(language)}>
${field({ id: 'text', label: text('list.f_text'), extra: { maxlength: MAX_TEXT, autocomplete: 'off', enterkeyhint: 'done', list: 'list-suggestions', 'aria-required': 'true' } })}
<datalist id="list-suggestions">${suggestions.map(s => `<option value="${esc(s)}"></option>`).join('')}</datalist>
<details class="shop-more" id="list-note-more">
<summary>${esc(text('list.note_toggle'))}</summary>
${field({ id: 'note', label: text('list.f_note'), extra: { maxlength: MAX_NOTE, autocomplete: 'off' } })}
</details>
<div data-banner class="banner" role="alert" hidden></div>
<div class="form-actions">${button({ label: text('list.add'), type: 'submit' })}</div>
</form>`;
  // The edit form is a card of its own, apart from the add form, and shown only while an item is edited.
  const editForm = `<form id="list-edit" class="card" novalidate hidden aria-labelledby="list-edit-title"${formAttrs(language)}>
<h2 class="card-title" id="list-edit-title">${esc(text('list.edit_title'))}</h2>
${field({ id: 'edit_text', name: 'text', label: text('list.f_text'), extra: { maxlength: MAX_TEXT, autocomplete: 'off', 'aria-required': 'true' } })}
${field({ id: 'edit_note', name: 'note', label: text('list.f_note'), extra: { maxlength: MAX_NOTE, autocomplete: 'off' } })}
<div data-banner class="banner" role="alert" hidden></div>
<div class="form-actions">
${button({ label: text('list.cancel'), kind: 'quiet', id: 'list-edit-cancel' })}
${button({ label: text('list.save'), type: 'submit' })}
</div>
</form>`;
  const openCard = card({
    title: text('list.open_title'),
    body: `<p class="hint" id="list-empty"${open.length ? ' hidden' : ''}>${esc(text('list.empty'))}</p>
<ul class="shop-items" id="list-open" aria-label="${esc(text('list.open_label'))}">${open.map(item => itemRow(item, language)).join('\n')}</ul>`,
  });
  const purpose = purposeOf(done.map(item => item.text));
  const doneCard = card({
    title: text('list.done_title'),
    body: `<ul class="shop-items shop-done" id="list-done" aria-label="${esc(text('list.done_label'))}">${done.map(item => itemRow(item, language)).join('\n')}</ul>
<div class="btn-row">
${button({ label: text('list.finish'), kind: 'primary', href: `${base}${expenseHref(purpose, done.map(item => item.id))}`, id: 'list-expense' })}
${button({ label: text('list.clear_done'), kind: 'secondary', id: 'list-clear' })}
</div>
<p class="hint" id="list-finish-hint">${esc(text('list.finish_hint'))}</p>`,
  });
  // The status line and the row template sit outside the grid, so that neither takes a cell.
  // One small box says what the device holds (role="status", so a screen reader hears each change); the script fills the text, and adds the sentence about what needs a connection while that is locked. The controls it locks point to it with aria-describedby.
  const sync = `<p class="sync-line" id="list-sync" role="status" hidden>${icon(CLOUD_OFF, 20)}<span id="list-sync-text"></span></p>
<p class="hint" id="list-dropped" role="status" hidden></p>`;
  const body = `${removed ? `${undoBox({ item: removed, language })}\n` : ''}<p class="sr-only" id="list-status" role="status" aria-live="polite"></p>
<template id="list-row">${itemRow({ id: 0, version: 1, text: '', note: '', done: false }, language)}</template>
${sync}
<div class="page-cols" id="list-root" data-base="${esc(base)}" data-member="${esc(member.id)}" data-msg-edit="${esc(t(language, 'list.edit_item', { name: '{name}' }))}" data-msg-remove="${esc(t(language, 'list.remove_item', { name: '{name}' }))}" data-msg-added="${esc(t(language, 'list.added', { name: '{name}' }))}" data-msg-saved="${esc(t(language, 'list.saved', { name: '{name}' }))}" data-msg-cart="${esc(t(language, 'list.in_cart', { name: '{name}' }))}" data-msg-open="${esc(t(language, 'list.to_buy', { name: '{name}' }))}" data-msg-online-only="${esc(text('list.online_only'))}" data-msg-offline="${esc(text('list.sync_offline'))}" data-msg-waiting-one="${esc(text('list.sync_waiting_one'))}" data-msg-waiting="${esc(t(language, 'list.sync_waiting', { count: '{count}' }))}" data-msg-sending="${esc(text('list.sync_sending'))}" data-msg-sent="${esc(text('list.sync_done'))}" data-msg-denied="${esc(text('list.sync_denied'))}" data-msg-dropped="${esc(t(language, 'list.sync_dropped', { names: '{names}' }))}" data-msg-invalid="${esc(t(language, 'error.list.text'))}" data-msg-full="${esc(text('list.sync_full'))}" data-msg-unavailable="${esc(text('list.sync_unavailable'))}">
<div class="col">
${card({ title: text('list.add_title'), body: addForm })}
${editForm}
</div>
<div class="col">
${openCard}
<div id="list-done-wrap"${done.length ? '' : ' hidden'}>
${doneCard}
</div>
</div>
</div>`;
  return appPage({
    member,
    language,
    version,
    title: text('list.title'),
    current: 'more',
    header: { title: text('list.title'), back: '/more' },
    body,
    script: 'list.js',
    nav,
  });
}
