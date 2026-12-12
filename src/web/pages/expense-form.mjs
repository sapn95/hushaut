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
import { scheduleCard } from './repeating-parts.mjs';
import { receiptFormCard } from './receipt-parts.mjs';
import { scanBox, scanCard } from './scan.mjs';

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
    // A period: what the script says about it, and the refusals it checks on its own.
    't-days-of': text('expenses.days_of'),
    'msg-period-incomplete': text('error.period.incomplete'),
    'msg-period-day': text('error.period.day'),
    'msg-period-order': text('error.period.order'),
    'msg-period-long': text('error.period.long'),
    // A repeating entry: the refusals of its schedule.
    'msg-repeat-first-day': text('error.repeat.first_day'),
    'msg-repeat-last-day': text('error.repeat.last_day'),
    'msg-repeat-day-of-month': text('error.repeat.day_of_month'),
    'msg-repeat-interval': text('error.repeat.interval'),
    'msg-repeat-weekend': text('error.repeat.weekend'),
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
  })}<p class="hint" id="days-${m.id}" hidden></p></div>`).join('\n');
  const owes = rows.map(m => `<li id="owes-${m.id}" hidden></li>`).join('');
  return `<div class="preview" aria-live="polite">
<p class="hint" id="preview-hint">${text('expenses.preview_hint')}</p>
${lines}
<ul class="owes">${owes}<li id="owes-none" hidden></li></ul>
</div>`;
}

/**
 * The period of an expense, as an optional group of the form: a checkbox, two
 * days, and the table of what the period means per month, which the script
 * fills. A fixed split may have a period too: the amounts are then for the
 * whole period, and the group says so under the box.
 */
function periodGroup({ language, expense, mode }) {
  const text = key => t(language, key);
  const on = Boolean(expense?.period);
  const fixed = mode === 'fixed';
  return `<fieldset class="period" id="period" name="period" aria-describedby="period-error">
<legend class="sr-only">${esc(text('expenses.f_period'))}</legend>
<div class="check"><input type="checkbox" id="period-on" name="period_on" aria-describedby="period-on-hint"${on ? ' checked' : ''}><label for="period-on">${esc(text('expenses.f_period'))}</label></div>
<p class="hint" id="period-on-hint">${esc(text('expenses.f_period_hint'))}</p>
<p class="hint" id="period-fixed-hint"${fixed ? '' : ' hidden'}>${esc(text('expenses.period_fixed_hint'))}</p>
<div id="period-fields"${on ? '' : ' hidden'}>
${field({ id: 'period_from', label: text('expenses.f_period_from'), type: 'date', value: expense?.period?.from ?? '' })}
${field({ id: 'period_to', label: text('expenses.f_period_to'), type: 'date', value: expense?.period?.to ?? '' })}
<div id="period-months" hidden>
<p class="eyebrow">${esc(text('expenses.period_months'))}</p>
<ul class="month-list" id="period-months-list" aria-live="polite"></ul>
</div>
</div>
<p class="field-error" id="period-error" aria-live="polite" hidden></p>
</fieldset>`;
}

/** The choice of a repeating expense: which time each of its bookings is for. */
function periodOfField({ language, expense }) {
  const text = key => t(language, key);
  const chosen = expense?.period_of ?? 'none';
  const options = [['none', 'repeating.period_of_none'], ['same', 'repeating.period_of_same'], ['next', 'repeating.period_of_next']]
    .map(([value, key]) => ({ value, label: text(key), selected: value === chosen }));
  return field({ id: 'period_of', label: text('repeating.f_period_of'), options, hint: text('repeating.f_period_of_hint') });
}

/**
 * The two choices of a fixed cost that the concept names: who pays, and
 * whether the amount is an estimate. "Each person pays directly" hides the
 * payer (the script does, and the store books each person as their own
 * payer); the sentence under the choice says what it does to the balance.
 */
function payerGroup({ language, expense, payers }) {
  const text = key => t(language, key);
  const direct = expense?.direct === 1;
  const options = [['one', 'repeating.pay_one'], ['direct', 'repeating.pay_direct']].map(([value, key]) => ({ value, label: text(key), selected: (value === 'direct') === direct }));
  return `${field({ id: 'pay', label: text('repeating.f_pay'), options, hint: text('repeating.f_pay_hint') })}
<div id="payer-field"${direct ? ' hidden' : ''}>${field({ id: 'paid_by', label: text('expenses.f_paid_by'), options: payers })}</div>`;
}

/** The checkbox that makes the amount of a fixed cost an estimate. */
function approxField({ language, expense }) {
  const text = key => t(language, key);
  return `<div class="check"><input type="checkbox" id="approx" name="approx" aria-describedby="approx-hint"${expense?.approx === 1 ? ' checked' : ''}><label for="approx">${esc(text('repeating.f_approx'))}</label></div>
<p class="hint" id="approx-hint">${esc(text('repeating.f_approx_hint'))}</p>`;
}

/**
 * The form itself, without the page around it. `expense` is the stored
 * expense for an edit, or undefined for a new one. `members` is every member
 * (`stores.members.list()`). With `repeating` the same form writes a
 * repeating expense: no day and no period, a schedule instead, and the call
 * goes to /api/repeating. `expense` is then the stored entry, which has the
 * same fields (purpose, amount, split) and an id and a version of its own.
 */
export function expenseFormHtml({ member, language, timeZone, now, members, openMonth, expense, repeating = false, base = '', prefill = null, receipt = null, receiptReader = null, defaultSplit = null, finish = [], source = null, scheduleStart = null, lockedPayer = false }) {
  const text = key => t(language, key);
  const viewer = member.id;
  const editing = Boolean(expense);
  const rows = formRows({ members, viewer, expense });
  const two = rows.length === 2;
  const today = localDate(now, timeZone);
  // A stored expense of somebody who has left cannot start a new fixed cost: the form then starts as a plain one.
  const active = new Set(rows.map(m => m.id));
  const usable = !editing && source && [...source.split.members, source.paid_by].every(id => active.has(id)) ? source : null;
  const basis = expense ?? usable;
  // A new form starts from the household's standard split when it is a percent one (equal is what the form does anyway).
  const standard = !basis && defaultSplit?.mode === 'percent' ? { mode: 'percent', members: defaultSplit.members, percent: defaultSplit.percent } : null;
  const split = basis?.split ?? standard ?? undefined;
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

  // The part of a direct fixed cost keeps its payer (the store refuses another one), so the field offers only that person.
  const payers = rows.filter(m => !lockedPayer || m.id === expense?.paid_by).map(m => ({ value: m.id, label: shownName(m, { language, viewer }), selected: m.id === (basis?.paid_by ?? viewer) }));
  const categories = [{ value: '', label: text('expenses.f_category_none'), selected: !basis && !prefill?.category }, ...CATEGORIES.map(c => ({ value: c, label: categoryText(language, c), selected: basis ? basis.category === c : prefill?.category === c }))];

  // The days of the dates a person may pick. A repeating entry has no day of its own: its schedule has the days.
  const dayFields = repeating
    ? ''
    : `\n${field({ id: 'day', label: text('expenses.f_day'), type: 'date', value: expense?.day ?? today, extra: { min: `${openMonth}-01`, max: addDays(today, 1), 'aria-required': 'true' } })}`;
  const left = card({
    body: `<div class="field">
<label for="amount">${esc(text('expenses.f_amount'))}</label>
<div class="amount-input"><span class="amount-unit" aria-hidden="true">CHF</span><input class="input-amount" id="amount" name="amount" inputmode="decimal" autocomplete="off" aria-describedby="amount-hint amount-error" placeholder="0.00" aria-required="true" value="${esc(basis ? formatAmount(basis.amount) : '')}"></div>
<p class="hint" id="amount-hint">${esc(`${text('expenses.f_amount_hint')} ${text('form.amount_hint')}`)}</p>
<p class="field-error" id="amount-error" aria-live="polite" hidden></p>
</div>
${field({ id: 'purpose', label: text('expenses.f_purpose'), value: basis?.purpose ?? prefill?.purpose ?? '', extra: { maxlength: 80, autocomplete: 'off', 'aria-required': 'true' } })}
${repeating ? payerGroup({ language, expense, payers }) : field({ id: 'paid_by', label: text('expenses.f_paid_by'), options: payers })}${dayFields}
${field({ id: 'category', label: text('expenses.f_category'), options: categories, extra: { 'aria-required': 'true' } })}
${repeating ? `${periodOfField({ language, expense })}\n${approxField({ language, expense })}` : periodGroup({ language, expense, mode })}`,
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
  const schedule = repeating ? scheduleCard({ language, entry: expense ?? scheduleStart, today }) : '';
  // A repeating entry is not a purchase: it has no receipt. With `receiptReader` (a new expense, reading on) the card also has the button that reads the photo.
  const photo = repeating ? '' : receiptFormCard({ language, expense, receipt, reader: editing ? null : receiptReader, base });
  // The stays of every member, for the share of a period: written as data, read once by the script.
  const stays = Object.fromEntries(members.map(m => [String(m.id), { moved_in: m.moved_in ?? null, moved_out: m.moved_out ?? null }]));
  const cancel = repeating ? `${base}/repeating${editing ? `/${expense.id}` : ''}` : editing ? `${base}/expenses/${expense.id}` : `${base}/expenses`;
  return `<form id="expense-form" class="expense-form" novalidate data-viewer="${viewer}" data-members="${rows.map(m => m.id).join(',')}" data-lang="${esc(language)}" data-stays="${esc(JSON.stringify(stays))}"${repeating ? ' data-repeating="expense"' : ''}${!repeating && !editing && finish.length > 0 ? ` data-finish="${esc(finish.join(','))}"` : ''}${editing ? ` data-id="${expense.id}" data-version="${expense.version}"` : ''}${split?.mode === 'fixed' ? ` data-rest="${split.rest}"` : ''}${textAttrs(language)}>
<div class="form-cols">
<div class="col">${left}${schedule}</div>
<div class="col">${right}${photo}</div>
</div>
${bannerSlot()}
<div class="form-actions">
${button({ label: text('expenses.cancel'), kind: 'quiet', href: cancel })}
${button({ label: text('expenses.save'), kind: 'primary', type: 'submit' })}
</div>
</form>`;
}

/**
 * The form page. `expense` is the stored expense for an edit, or undefined
 * for a new one. `members` is every member (`stores.members.list()`).
 * `prefill` is `{ purpose, category }` for a new expense that starts filled
 * (the shopping list does that), and is ignored on an edit.
 */
export function expenseFormPage({ member, language, version, nav, timeZone, now, members, openMonth, expense, base = '', shared = null, prefill = null, receipt = null, receiptReader = null, defaultSplit = null, finish = [], lockedPayer = false }) {
  const editing = Boolean(expense);
  const title = t(language, editing ? 'expenses.edit_title' : 'expenses.new_title');
  return appPage({
    member,
    language,
    version,
    title,
    current: editing ? 'expenses' : 'new',
    exact: !editing,
    header: { title, back: editing ? `/expenses/${expense.id}` : '/expenses' },
    // A new expense can be filled from a bill: the buttons above the form, the read-only box under it, and a script of its own that only writes into the form's fields.
    body: editing
      ? expenseFormHtml({ member, language, timeZone, now, members, openMonth, expense, base, receipt, lockedPayer })
      : `${scanCard({ language, shared })}\n${expenseFormHtml({ member, language, timeZone, now, members, openMonth, expense, base, prefill, receiptReader, defaultSplit, finish })}\n${scanBox({ language })}`,
    // The receipt script, like the scan script, runs after the form's own and only talks to it through the form element.
    script: editing ? ['expense-form.js', 'receipt.js'] : ['expense-form.js', 'scan.js', 'receipt.js'],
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
