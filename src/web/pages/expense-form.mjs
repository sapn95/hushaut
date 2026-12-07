// The form that books an expense and changes one. The server writes the
// whole form, every row and every sentence, with a start value; the script
// public/expense-form.js only reads the fields, works the preview out with
// the shared split module and sends the result. Nothing here needs a script
// to be readable, and nothing a person typed reaches the page unescaped.
import { formatAmount } from '../../../public/lib/money.js';
import { t } from '../../i18n/index.mjs';
import { CATEGORIES } from '../../store/expenses.mjs';
import { addDays, localDate } from '../../cal/zone.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, bannerSlot, button, card, field, leader, peoplePath } from './parts.mjs';
import { categoryText } from './expenses.mjs';

/** The texts the script shows, as the data attributes of the form (`data-msg-*` and `data-t-*`). */
function textAttrs(language) {
  const text = key => t(language, key);
  const pairs = {
    'msg-network': text('form.network'),
    // Own wording for these two: a booking that may or may not have been
    // saved needs to say so, and so does one that was not.
    'msg-timeout': text('expenses.msg_timeout'),
    'msg-server': text('expenses.msg_server'),
    'msg-expired': text('session.expired'),
    'msg-reload': text('session.reload'),
    'msg-stale': text('expenses.stale'),
    'msg-save-anyway': text('expenses.save_anyway'),
    'msg-percent-sum': text('expenses.warn_percent_sum'),
    'msg-fixed-over': text('expenses.warn_fixed_over'),
    'msg-members': text('expenses.warn_members'),
    // What a required field says when it is empty, the same words the server uses for it.
    'msg-amount': text('error.expense.amount'),
    'msg-purpose': text('error.expense.purpose'),
    'msg-paid-by': text('error.expense.paid_by'),
    'msg-day': text('error.day.invalid'),
    'msg-category': text('error.expense.category'),
    'msg-split': text('expenses.warn_split'),
    // Templates with {placeholders} that the script fills in.
    't-owes-you': text('expenses.owes_you'),
    't-you-owe': text('expenses.you_owe'),
    't-owes': text('expenses.owes'),
    't-nobody': text('expenses.nobody_owes'),
    't-rest': text('expenses.rest_value'),
  };
  return Object.entries(pairs).map(([name, value]) => ` data-${name}="${esc(value)}"`).join('');
}

/** `ids` share 100 percent as evenly as whole numbers allow, the first one taking what is left. */
function evenPercent(ids) {
  const base = Math.floor(100 / ids.length);
  return new Map(ids.map((id, i) => [id, i === 0 ? 100 - base * (ids.length - 1) : base]));
}

/** The people the form has a row for: the active ones, and anybody the stored expense already names. */
function formRows({ members, viewer, expense }) {
  const named = new Set(expense ? [...expense.split.members, expense.paid_by] : []);
  const rows = members.filter(m => m.active === 1 || named.has(m.id));
  // The person looking comes first, then the others by id: that row is the one with the slider.
  return [...rows.filter(m => m.id === viewer), ...rows.filter(m => m.id !== viewer)];
}

/** A person's name as the form shows it: marked when it is the viewer, and when the person has left the household. */
function shownName(m, { language, viewer }) {
  const label = m.active === 1 ? m.name : t(language, 'expenses.inactive', { name: m.name });
  return m.id === viewer ? t(language, 'expenses.name_you', { name: label }) : label;
}

/** One row of the split: who, and the control for each mode (the mode decides which one shows). */
function splitRow(m, { language, viewer, start, slider }) {
  const shown = shownName(m, { language, viewer });
  const id = m.id;
  return `<li class="split-row" id="row-${id}" data-name="${esc(m.name)}">
<span class="split-who"><input type="checkbox" id="part-${id}" name="part_${id}"${start.participants.has(id) ? ' checked' : ''}><label for="part-${id}">${esc(shown)}</label></span>
<span class="split-value">
<span class="split-percent"><input id="percent-${id}" name="percent_${id}" inputmode="numeric" autocomplete="off" aria-label="${esc(t(language, 'expenses.percent_of', { name: m.name }))}" value="${esc(start.percent.get(id) ?? 0)}"><span class="split-unit" aria-hidden="true">%</span></span>
<span class="split-fixed"><input id="fixed-${id}" name="fixed_${id}" inputmode="decimal" autocomplete="off" aria-label="${esc(t(language, 'expenses.fixed_of', { name: m.name }))}" value="${esc(start.fixed.get(id) ?? '')}"></span>
<span class="split-rest mono" id="rest-${id}" hidden></span>
</span>${slider && id === viewer ? `
<input class="split-slider" type="range" id="slider" min="0" max="100" step="1" value="${esc(start.percent.get(id) ?? 0)}" aria-label="${esc(t(language, 'expenses.slider_of', { name: m.name }))}">` : ''}
</li>`;
}

/** The preview: what each person carries, and who owes whom for this expense. */
function preview({ rows, language, viewer }) {
  const text = key => esc(t(language, key));
  const lines = rows.map(m => `<div class="preview-line" id="preview-${m.id}" hidden>${leader({
    label: m.id === viewer ? t(language, 'expenses.share_you') : t(language, 'expenses.share_other', { name: m.name }),
    valueHtml: `<span class="mono" id="share-${m.id}">\u2013</span>`,
  })}</div>`).join('\n');
  const owes = rows.map(m => `<li id="owes-${m.id}" hidden></li>`).join('');
  return `<div class="preview" aria-live="polite">
<p class="hint" id="preview-hint">${text('expenses.preview_hint')}</p>
${lines}
<ul class="owes">${owes}<li id="owes-none" hidden></li></ul>
</div>`;
}

/**
 * The form page. `expense` is the stored expense for an edit, or undefined
 * for a new one. `members` is every member (`stores.members.list()`).
 */
export function expenseFormPage({ member, language, version, nav, timeZone, now, members, openMonth, expense, base = '' }) {
  const text = key => t(language, key);
  const viewer = member.id;
  const editing = Boolean(expense);
  const rows = formRows({ members, viewer, expense });
  const two = rows.length === 2;
  const today = localDate(now, timeZone);
  const split = expense?.split;
  const mode = split?.mode ?? 'equal';
  const participants = new Set(split ? split.members : rows.map(m => m.id));
  const percent = split?.mode === 'percent'
    ? new Map(rows.map(m => [m.id, split.percent[String(m.id)] ?? 0]))
    : (() => {
      const even = evenPercent(rows.filter(m => participants.has(m.id)).map(m => m.id));
      return new Map(rows.map(m => [m.id, even.get(m.id) ?? 0]));
    })();
  const fixed = new Map(split?.mode === 'fixed' ? Object.entries(split.fixed).map(([id, amount]) => [Number(id), formatAmount(amount)]) : []);
  const start = { participants, percent, fixed };

  const payers = rows.map(m => ({ value: m.id, label: shownName(m, { language, viewer }), selected: m.id === (expense?.paid_by ?? viewer) }));
  const categories = [{ value: '', label: text('expenses.f_category_none'), selected: !expense }, ...CATEGORIES.map(c => ({ value: c, label: categoryText(language, c), selected: expense?.category === c }))];

  const left = card({
    body: `<div class="field">
<label for="amount">${esc(text('expenses.f_amount'))}</label>
<div class="amount-input"><span class="amount-unit" aria-hidden="true">CHF</span><input class="input-amount" id="amount" name="amount" inputmode="decimal" autocomplete="off" aria-describedby="amount-hint amount-error" placeholder="0.00" aria-required="true" value="${esc(expense ? formatAmount(expense.amount) : '')}"></div>
<p class="hint" id="amount-hint">${esc(`${text('expenses.f_amount_hint')} ${text('form.amount_hint')}`)}</p>
<p class="field-error" id="amount-error" aria-live="polite" hidden></p>
</div>
${field({ id: 'purpose', label: text('expenses.f_purpose'), value: expense?.purpose ?? '', extra: { maxlength: 80, autocomplete: 'off', 'aria-required': 'true' } })}
${field({ id: 'paid_by', label: text('expenses.f_paid_by'), options: payers })}
${field({ id: 'day', label: text('expenses.f_day'), type: 'date', value: expense?.day ?? today, extra: { min: `${openMonth}-01`, max: addDays(today, 1), 'aria-required': 'true' } })}
${field({ id: 'category', label: text('expenses.f_category'), options: categories, extra: { 'aria-required': 'true' } })}`,
  });

  const modes = ['equal', 'percent', 'fixed'].map(m => `<button type="button" id="mode-${m}" aria-pressed="${m === mode}">${esc(text(`expenses.mode_${m}`))}</button>`).join('');
  const right = card({
    title: text('expenses.f_split'),
    body: `<fieldset class="split" id="split" name="split" data-mode="${mode}" aria-describedby="split-error">
<legend class="sr-only">${esc(text('expenses.f_split'))}</legend>
<div class="segmented" role="group" aria-label="${esc(text('expenses.f_split'))}">${modes}</div>
<ul class="split-rows">
${rows.map(m => splitRow(m, { language, viewer, start, slider: two })).join('\n')}
</ul>
<p class="field-error" id="split-error" aria-live="polite" hidden></p>
${preview({ rows, language, viewer })}
</fieldset>`,
  });

  const form = `<form id="expense-form" class="expense-form" novalidate data-viewer="${viewer}" data-members="${rows.map(m => m.id).join(',')}"${editing ? ` data-id="${expense.id}" data-version="${expense.version}"` : ''}${split?.mode === 'fixed' ? ` data-rest="${split.rest}"` : ''}${textAttrs(language)}>
<div class="form-cols">
<div class="col">${left}</div>
<div class="col">${right}</div>
</div>
${bannerSlot()}
<div class="form-actions">
${button({ label: text('expenses.cancel'), kind: 'quiet', href: editing ? `${base}/expenses/${expense.id}` : `${base}/expenses` })}
${button({ label: text('expenses.save'), kind: 'primary', type: 'submit' })}
</div>
</form>`;
  return appPage({
    member,
    language,
    version,
    title: text(editing ? 'expenses.edit_title' : 'expenses.new_title'),
    current: editing ? 'expenses' : 'new',
    exact: !editing,
    header: { title: text(editing ? 'expenses.edit_title' : 'expenses.new_title'), back: editing ? `/expenses/${expense.id}` : '/expenses' },
    body: form,
    script: 'expense-form.js',
    nav,
  });
}

/** What /expenses/new shows when there is nobody to split with: a notice and the way to the people page, and no form. */
export function fewMembersPage({ member, language, version, nav, base = '' }) {
  const text = key => t(language, key);
  return appPage({
    member,
    language,
    version,
    title: text('expenses.new_title'),
    current: 'new',
    exact: true,
    header: { title: text('expenses.new_title'), back: '/expenses' },
    body: banner({ kind: 'info', text: text('expenses.few_members'), stack: true, action: { href: `${base}${peoplePath(member)}`, label: text('expenses.few_members_action') } }),
    nav,
  });
}
