// The expenses list, and the small helpers the form and the detail page
// share with it: who is who, how a category and an effect are shown.
import { formatAmount } from '../../../public/lib/money.js';
import { effectFor } from '../../../public/lib/split.js';
import { CATEGORIES } from '../../store/expenses.mjs';
import { t } from '../../i18n/index.mjs';
import { localDate } from '../../cal/zone.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { banner, bannerSlot, button, empty, formAttrs } from './parts.mjs';
import { formatDate } from './dates.mjs';

/** The days of the calendar are shown in UTC: a day has no time, so no zone may move it. */
const DAY_ZONE = 'UTC';

/** A calendar day (`YYYY-MM-DD`) as the date the pages format. Noon, so that no zone can move it. */
export const dayDate = day => new Date(`${day}T12:00:00Z`);

/** A day as a row or a full date, in the person's language. */
export const showDay = (day, language, form = 'row') => formatDate(dayDate(day), language, DAY_ZONE, form);

/** The month `YYYY-MM` before or after `month`. */
export function shiftMonth(month, by) {
  const [year, number] = month.split('-').map(Number);
  const index = year * 12 + (number - 1) + by;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/**
 * Who is who in this household, for the person looking: `nameOf(id)` is the
 * name, "You" for the viewer in a sentence that names an actor, and `known`
 * says whether the id is a member at all.
 */
export function people({ members, viewer, language }) {
  const byId = new Map(members.map(m => [m.id, m]));
  return {
    members,
    viewer,
    known: id => byId.has(id),
    name: id => byId.get(id)?.name ?? t(language, 'expenses.someone'),
    actor: id => (id === viewer ? t(language, 'expenses.you') : (byId.get(id)?.name ?? t(language, 'expenses.someone'))),
  };
}

/** The text of a category, or the key itself for one this release does not know (a gap stays visible). */
export const categoryText = (language, category) => t(language, `expenses.cat_${category}`);

/** What an expense does to `viewer`'s balance, in Rappen. */
export const effectOf = (expense, viewer) => effectFor(viewer, { amount: expense.amount, paidBy: expense.paid_by, shares: expense.shares });

/**
 * A signed amount for a screen and for a screen reader: the sign and the
 * number to the eye, a sentence ("Your balance rises by CHF 22.90") to the
 * reader, because a lone minus sign is not read well. `className` lets a
 * list cell carry its own class.
 */
export function effectHtml(effect, language, className = 'c-effect') {
  const tone = effect > 0 ? ' pos' : effect < 0 ? ' neg' : '';
  const shown = effect === 0 ? '0.00' : `${effect > 0 ? '+' : '−'}${formatAmount(Math.abs(effect))}`;
  const key = effect > 0 ? 'expenses.effect_up' : effect < 0 ? 'expenses.effect_down' : 'expenses.effect_none';
  const words = t(language, key, { amount: formatAmount(Math.abs(effect)) });
  return `<span class="${className}${tone}"><span aria-hidden="true">${esc(shown)}</span><span class="sr-only">${esc(words)}</span></span>`;
}

/** The text of a count of Rappen for the screen: `CHF` is spoken, not only shown. */
const chf = rappen => `<span class="sr-only">CHF </span>${esc(formatAmount(rappen))}`;

/** One row of the list: two lines on a phone, one table row from a wide list. Each value is an element of its own. */
function row(expense, { language, who, base }) {
  const by = expense.paid_by === who.viewer ? t(language, 'expenses.you_paid') : t(language, 'expenses.paid', { name: who.name(expense.paid_by) });
  const period = expense.period
    ? `<span class="c-period">${esc(t(language, 'expenses.period_line', { from: showDay(expense.period.from, language, 'full'), to: showDay(expense.period.to, language, 'full') }))}</span>`
    : '';
  const repeating = expense.repeating_id ? `<span class="c-repeat">${esc(t(language, 'repeating.badge'))}</span>` : '';
  return `<li class="row"><a class="row-link" href="${esc(base)}/expenses/${expense.id}">
<span class="c-purpose">${esc(expense.purpose)}</span>
<span class="c-meta"><span class="c-date">${esc(showDay(expense.day, language))}</span><span class="c-by">${esc(by)}</span><span class="c-category">${esc(categoryText(language, expense.category))}</span>${period}${repeating}</span>
<span class="c-amount">${chf(expense.amount)}</span>
${effectHtml(effectOf(expense, who.viewer), language)}
<span class="c-chev" aria-hidden="true">${icon('<path d="m9 5 7 7-7 7"></path>', 16)}</span>
</a></li>`;
}

/** The header row of the table form. It is drawn for the eye only: each row says what its values are. */
function headRow(language) {
  const text = key => esc(t(language, key));
  return `<li class="rows-head" aria-hidden="true"><span class="c-date">${text('expenses.col_date')}</span><span class="c-purpose">${text('expenses.col_purpose')}</span><span class="c-category">${text('expenses.col_category')}</span><span class="c-by">${text('expenses.col_by')}</span><span class="c-amount">${text('expenses.col_amount')}</span><span class="c-effect">${text('expenses.col_effect')}</span></li>`;
}

/** The address of the list for a month and a category. */
export const listPath = (month, category, base = '') => `${base}/expenses?month=${month}${category ? `&category=${category}` : ''}`;

/** The month switch: a link each way, and a muted mark where there is nowhere to go. */
function monthSwitch({ label, prev, next, category, language, base }) {
  const text = key => esc(t(language, key));
  const arrow = (path) => icon(`<path d="${path}"></path>`, 20);
  const link = (to, key, path) => (to
    ? `<a class="icon-btn" href="${esc(listPath(to, category, base))}" aria-label="${text(key)}">${arrow(path)}</a>`
    : `<span class="icon-btn" aria-disabled="true" aria-hidden="true">${arrow(path)}</span>`);
  return `<div class="month-switch">${link(prev, 'expenses.prev_month', 'm15 5-7 7 7 7')}<span class="month-label">${esc(label)}</span>${link(next, 'expenses.next_month', 'm9 5 7 7-7 7')}</div>`;
}

/**
 * The totals: all, what the viewer paid, what each of the others paid. With a
 * category chosen they cover only its rows, and each label says so: a total
 * that differs from the overview's would look like a mistake otherwise.
 */
function stats({ rows, who, language, category }) {
  const paid = new Map();
  for (const e of rows) paid.set(e.paid_by, (paid.get(e.paid_by) ?? 0) + e.amount);
  const total = rows.reduce((sum, e) => sum + e.amount, 0);
  const shown = who.members.filter(m => m.active === 1 || paid.has(m.id));
  const named = category ? categoryText(language, category) : null;
  const words = (plain, narrowed, values = {}) => (named ? t(language, narrowed, { ...values, category: named }) : t(language, plain, values));
  const cell = (label, value) => `<div class="stat"><span class="stat-label">${esc(label)}</span><span class="stat-value">${chf(value)}</span></div>`;
  return `<div class="stats" role="group" aria-label="${esc(t(language, 'expenses.title'))}">
${cell(words('expenses.stat_total', 'expenses.stat_total_in'), total)}
${cell(words('expenses.stat_you', 'expenses.stat_you_in'), paid.get(who.viewer) ?? 0)}
${shown.filter(m => m.id !== who.viewer).map(m => cell(words('expenses.stat_other', 'expenses.stat_other_in', { name: m.name }), paid.get(m.id) ?? 0)).join('\n')}
</div>`;
}

/** The category filter: "all" and one chip per category, as links, so that the filter is an address. */
function chips({ month, category, language, base }) {
  const chip = (value, label) => `<a class="chip" href="${esc(listPath(month, value, base))}"${value === category ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
  return `<div class="chips" role="group" aria-label="${esc(t(language, 'expenses.categories'))}">${chip(undefined, t(language, 'expenses.all'))}${CATEGORIES.map(c => chip(c, categoryText(language, c))).join('')}</div>`;
}

/**
 * What the list shows after a delete: "Deleted. Undo". The page holds what
 * the undo needs (the id, the version the delete made, where to go next) in
 * data attributes, and the script sends the restore.
 */
function undoBox({ expense, month, category, language, base }) {
  return `<div class="undo" id="undo-box" data-id="${expense.id}" data-version="${expense.version}" data-next="${esc(listPath(month, category, base))}"${formAttrs(language)}>
${banner({ kind: 'undo', text: t(language, 'expenses.deleted'), action: { label: t(language, 'expenses.undo'), id: 'undo' } })}
${bannerSlot()}
</div>`;
}

/**
 * The expenses page. `rows` are the live expenses of `month` (narrowed by
 * `category`), `months` says how far the switch may go, `undone` is the
 * expense the person just deleted, or null, and `saved` says that the person
 * has just saved an expense (`?saved=1`), which the page confirms.
 */
export function expensesPage({ member, language, version, nav, timeZone, now, month, category, rows, members, bounds, undone, saved = false, base = '' }) {
  const text = key => t(language, key);
  const who = people({ members, viewer: member.id, language });
  const label = formatDate(dayDate(`${month}-15`), language, DAY_ZONE, 'month');
  const today = localDate(now, timeZone).slice(0, 7);
  const last = [today, bounds.newest].filter(Boolean).sort().at(-1);
  const first = [bounds.start, bounds.oldest].filter(Boolean).sort()[0];
  const prev = month > first ? shiftMonth(month, -1) : null;
  const next = month < last ? shiftMonth(month, 1) : null;
  let list;
  if (rows.length) {
    list = `<ul class="rows" aria-label="${esc(t(language, 'expenses.list_label', { month: label }))}">\n${headRow(language)}\n${rows.map(r => row(r, { language, who, base })).join('\n')}\n</ul>`;
  } else if (category) {
    list = empty({
      title: text('expenses.empty_filter_title'),
      text: text('expenses.empty_filter_text'),
      action: button({ label: text('expenses.empty_filter_action'), kind: 'secondary', href: listPath(month, undefined, base) }),
    });
  } else {
    list = empty({
      title: text('expenses.empty_title'),
      text: text('expenses.empty_text'),
      action: button({ label: text('expenses.empty_action'), kind: 'primary', href: `${base}/expenses/new` }),
    });
  }
  const body = `${saved ? `${banner({ kind: 'info', text: text('expenses.saved') })}\n` : ''}${undone ? `${undoBox({ expense: undone, month, category, language, base })}\n` : ''}<div class="toolbar">
${monthSwitch({ label, prev, next, category, language, base })}
${stats({ rows, who, language, category })}
${chips({ month, category, language, base })}
<a class="toolbar-end" href="${esc(base)}/repeating">${esc(text('repeating.title'))}</a>
</div>
${list}`;
  return appPage({
    member,
    language,
    version,
    title: text('expenses.title'),
    current: 'expenses',
    exact: true,
    header: { title: text('expenses.title') },
    body,
    script: 'expenses.js',
    nav,
  });
}
