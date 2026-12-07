// The pages about the people: members, profile, start balance and privacy.
// All four are pages below "more": a back link, no date, the same frame.
import { formatAmount } from '../../../public/lib/money.js';
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { bannerSlot, banner, button, card, field, formAttrs, leader } from './parts.mjs';

/** The frame of a page below "more". */
function below({ member, language, version, nav, title, body, script }) {
  return appPage({ member, language, version, title, current: 'more', header: { title, back: '/more' }, body, script, nav });
}

/** The form attributes a script needs: the texts of form.js and the ones this page adds (`extra`, text keys by attribute name). */
function attrsFor(language, extra = {}) {
  const more = Object.entries(extra).map(([name, key]) => ` data-${name}="${esc(t(language, key))}"`).join('');
  return `${formAttrs(language)}${more}`;
}

const languageOptions = selected => [
  { value: 'de', label: 'Deutsch', selected: selected === 'de' },
  { value: 'en', label: 'English', selected: selected === 'en' },
];

/** A dialog that asks before something that cannot be undone. The form inside it carries the banner and the texts of form.js. */
function confirmDialog({ id, language, title, text, confirm, formData = '' }) {
  return `<dialog class="dialog" id="${esc(id)}" aria-labelledby="${esc(id)}-title">
<form id="${esc(id)}-form"${formData}${formAttrs(language)}>
<h2 class="dialog-title" id="${esc(id)}-title">${esc(title)}</h2>
<p>${esc(text)}</p>
${bannerSlot()}
<div class="dialog-actions">
<button type="button" class="btn btn-secondary" data-close="${esc(id)}">${esc(t(language, 'people.cancel'))}</button>
<button type="submit" class="btn btn-danger-fill">${esc(confirm)}</button>
</div>
</form>
</dialog>`;
}

/** Whether the page offers Remove: not yourself, nobody with a sign-in, nobody in the books. */
const canRemove = (m, me, used) => m.id !== me.id && m.addresses === 0 && !used.has(m.id);

/**
 * The members. `members` are the active ones (`list()` of the store),
 * `used` the ids of people who appear in a booking or in the start balance,
 * and a person with a sign-in address cannot be removed either: the page
 * offers Remove for neither. The store decides in the end and its refusal is
 * shown.
 */
export function membersPage({ member, language, version, nav, members, used }) {
  const text = (key, values) => t(language, key, values);
  const rows = members.map(m => {
    const mine = m.id === member.id;
    const removable = canRemove(m, member, used);
    const status = m.addresses > 0 ? text('members.signed_in') : text('members.not_signed_in');
    const remove = removable
      ? `<button type="button" class="btn btn-quiet" data-open="remove-${esc(m.id)}" aria-label="${esc(text('members.remove_label', { name: m.name }))}">${esc(text('members.remove'))}</button>`
      : '';
    return `<li class="person">
<span class="avatar" aria-hidden="true">${esc(m.short)}</span>
<span class="person-main"><span class="person-name">${esc(m.name)}${mine ? ` <span class="person-you">(${esc(text('members.you'))})</span>` : ''}</span><span class="person-meta"><span>${esc(text('members.short_label', { short: m.short }))}</span><span>${esc(status)}</span></span></span>
${remove}
</li>`;
  }).join('\n');
  const list = card({
    title: text('members.list_title'),
    body: `<ul class="people">\n${rows}\n</ul>${members.length < 2 ? `\n<p class="hint">${esc(text('members.alone'))}</p>` : ''}`,
  });
  const add = card({
    title: text('members.add_title'),
    body: `<p>${esc(text('members.add_intro'))}</p>
<form id="add"${formAttrs(language)}>
${field({ id: 'name', label: text('members.name'), extra: { required: true, maxlength: 40, autocomplete: 'off' } })}
${field({ id: 'short', label: text('members.short'), hint: text('members.short_hint'), extra: { required: true, minlength: 2, maxlength: 3, autocapitalize: 'characters', autocomplete: 'off', 'data-taken': members.map(m => m.short).join(',') } })}
${field({ id: 'language', label: text('members.language'), options: languageOptions(language) })}
${bannerSlot()}
${button({ label: text('members.add_submit'), type: 'submit' })}
</form>`,
  });
  const dialogs = members.filter(m => canRemove(m, member, used)).map(m => confirmDialog({
    id: `remove-${m.id}`,
    language,
    title: text('members.remove_title', { name: m.name }),
    text: text('members.remove_text', { name: m.name }),
    confirm: text('members.remove_confirm'),
    formData: ` data-remove="${esc(m.id)}"`,
  })).join('\n');
  return below({
    member, language, version, nav,
    title: text('members.title'),
    body: `<div class="page-cols">\n<div class="col">\n${list}\n</div>\n<div class="col">\n${add}\n</div>\n</div>\n${dialogs}`,
    script: 'members.js',
  });
}

/** The profile of the person looking: their details, and "this is not me". `saved` shows the notice after a save. */
export function profilePage({ member, language, version, nav, saved = false }) {
  const text = (key, values) => t(language, key, values);
  const form = card({
    title: text('profile.form_title'),
    body: `<form id="profile" data-version="${esc(member.version)}" data-language="${esc(member.language)}"${attrsFor(language, { 'msg-stale': 'profile.stale' })}>
${field({ id: 'name', label: text('profile.name'), value: member.name, extra: { required: true, maxlength: 40, autocomplete: 'name' } })}
${field({ id: 'short', label: text('profile.short'), hint: text('profile.short_hint'), value: member.short, extra: { required: true, minlength: 2, maxlength: 3, autocapitalize: 'characters', autocomplete: 'off' } })}
${field({ id: 'language', label: text('profile.language'), options: languageOptions(member.language) })}
${bannerSlot()}
${button({ label: text('profile.save'), type: 'submit' })}
</form>`,
  });
  const notMe = card({
    title: text('profile.not_me_title'),
    body: `<p>${esc(text('profile.not_me_text'))}</p>\n${button({ label: text('profile.not_me'), kind: 'danger', extra: { 'data-open': 'detach' } })}`,
  });
  const dialog = confirmDialog({
    id: 'detach',
    language,
    title: text('profile.not_me_dialog_title', { name: member.name }),
    text: text('profile.not_me_dialog_text', { name: member.name }),
    confirm: text('profile.not_me_confirm'),
  });
  const notice = saved ? `${banner({ kind: 'info', text: text('profile.saved') })}\n` : '';
  return below({
    member, language, version, nav,
    title: text('profile.title'),
    body: `${notice}<div class="page-cols">\n<div class="col">\n${form}\n</div>\n<div class="col">\n${notMe}\n</div>\n</div>\n${dialog}`,
    script: 'profile.js',
  });
}

/** The balance of `id` in the start rows, 0 when there is none. */
const startOf = (start, id) => start.balances.find(row => row.member === id)?.amount ?? 0;

/**
 * The start month and the start balance. `members` are the people whose
 * balance is asked for, `start` is what `household.start()` returns, and
 * `locked` says a month has been closed since.
 */
export function startPage({ member, language, version, nav, members, start, locked }) {
  const text = (key, values) => t(language, key, values);
  const off = locked ? { disabled: true } : {};
  const monthCard = card({
    body: field({ id: 'start_month', label: text('start.month'), type: 'month', value: start.start_month, hint: text('start.month_hint'), extra: { required: true, pattern: '[0-9]{4}-[0-9]{2}', placeholder: 'YYYY-MM', ...off } }),
  });
  let balance;
  let mode;
  if (members.length === 2) {
    mode = 'two';
    const [a, b] = members;
    // Positive means the others owe that member. At 0 either person may be the debtor: the one who is not looking.
    const debtor = startOf(start, a.id) > 0 ? b : startOf(start, b.id) > 0 ? a : (a.id === member.id ? b : a);
    const owed = Math.max(Math.abs(startOf(start, a.id)), Math.abs(startOf(start, b.id)));
    balance = `<p>${esc(text('start.intro_two'))}</p>
${field({ id: 'amount', label: text('start.amount'), value: formatAmount(owed), extra: { inputmode: 'decimal', autocomplete: 'off', ...off } })}
${field({ id: 'debtor', label: text('start.who'), options: [a, b].map(m => ({ value: String(m.id), label: text('start.owes', { debtor: m.name, creditor: (m === a ? b : a).name }), selected: m === debtor })), extra: off })}`;
  } else if (members.length > 2) {
    mode = 'many';
    const fields = members.map(m => field({ id: `balance_${m.id}`, label: m.name, value: formatAmount(startOf(start, m.id)), extra: { autocomplete: 'off', ...off } })).join('\n');
    balance = `<p>${esc(text('start.intro_many'))}</p>
${fields}
<input type="hidden" id="balances" name="balances">
${leader({ label: text('start.sum'), valueHtml: '<span class="mono" id="start-sum" aria-live="polite">0.00</span>' })}
<p class="hint">${esc(text('start.sum_hint'))}</p>
<p class="field-error" id="balances-error" aria-live="polite" hidden></p>`;
  } else {
    mode = 'none';
    balance = `<p>${esc(text('start.alone'))}</p>\n${button({ label: text('start.members_link'), kind: 'secondary', href: '/more/members' })}`;
  }
  const balanceCard = card({ body: balance });
  const lock = locked ? banner({ kind: 'info', text: text('start.locked') }) : '';
  const actions = locked ? '' : `<div class="form-actions">${button({ label: text('start.save'), type: 'submit' })}</div>`;
  const form = `<form id="start" class="page-cols" data-mode="${mode}" data-members="${esc(members.map(m => m.id).join(','))}"${attrsFor(language, { 'msg-saved': 'start.saved', 'msg-invalid': 'start.amount_invalid' })}>
<div class="col">\n${monthCard}\n</div>
<div class="col">\n${balanceCard}\n</div>
<div class="span-all">\n${lock}\n${bannerSlot()}\n${actions}\n</div>
</form>`;
  return below({ member, language, version, nav, title: text('start.title'), body: form, script: 'start.js' });
}

/** What is stored, who sees it, where it lies and how to get it out. `hasExport` says the export page exists. */
export function privacyPage({ member, language, version, nav, hasExport }) {
  const text = key => t(language, key);
  const section = (title, body) => card({ title: text(title), body: `<p>${esc(text(body))}</p>` });
  const out = card({
    title: text('privacy.out_title'),
    body: `<p>${esc(text('privacy.out'))}</p>${hasExport ? `\n${button({ label: text('privacy.export_link'), kind: 'secondary', href: '/more/export' })}` : ''}`,
  });
  return below({
    member, language, version, nav,
    title: text('privacy.title'),
    body: `<div class="page-cols">\n<div class="col">\n${section('privacy.stored_title', 'privacy.stored')}\n${section('privacy.who_title', 'privacy.who')}\n</div>\n<div class="col">\n${section('privacy.where_title', 'privacy.where')}\n${out}\n</div>\n</div>`,
  });
}
