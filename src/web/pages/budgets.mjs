// The page of the budgets: one row per category with the amount that holds in
// the current month, what the month has cost so far and the average of the
// last three months as a hint for a sensible number. The month the new amounts
// hold from is a field of its own, so a raise in March can be entered in
// February and January keeps reading what it did.
import { formatAmount } from '../../../public/lib/money.js';
import { t } from '../../i18n/index.mjs';
import { localDate } from '../../cal/zone.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, bannerSlot, button, card, field, formAttrs } from './parts.mjs';
import { categoryText } from './expenses.mjs';
import { formatDate } from './dates.mjs';
import { dayDate } from './money.mjs';

/** The hint under one amount field: what the month cost, the average, and since when the budget holds. */
function hintFor(row, { language, timeZone }) {
  const text = (key, values) => t(language, key, values);
  const parts = [row.average === null
    ? text('budget.hint_new', { spent: formatAmount(row.spent) })
    : text('budget.hint', { spent: formatAmount(row.spent), average: formatAmount(row.average) })];
  if (row.from_month) parts.push(text('budget.since', { month: formatDate(dayDate(`${row.from_month}-15`), language, timeZone, 'month') }));
  return parts.join(' ');
}

/** The page. `stores` and `nav` come from the dispatcher; `saved` shows the notice after a save. */
export function budgetsPage({ member, language, version, timeZone, now, nav, stores, saved = false }) {
  const text = (key, values) => t(language, key, values);
  const month = localDate(now, timeZone).slice(0, 7);
  const rows = stores.budgets.view(month);
  const fields = rows.map(row => field({
    id: `amount_${row.category}`,
    label: categoryText(language, row.category),
    value: row.budget === null ? '' : formatAmount(row.budget),
    hint: hintFor(row, { language, timeZone }),
    extra: { inputmode: 'decimal', autocomplete: 'off', placeholder: text('budget.none'), 'data-version': String(row.version) },
  })).join('\n');
  const monthCard = card({
    body: `<p>${esc(text('budget.intro'))}</p>\n${field({
      id: 'month', label: text('budget.from'), type: 'month', value: month, hint: text('budget.from_hint'), extra: { required: true, pattern: '[0-9]{4}-[0-9]{2}', placeholder: 'YYYY-MM' },
    })}`,
  });
  const form = `<form id="budgets" class="page-cols" data-categories="${esc(rows.map(row => row.category).join(','))}"${formAttrs(language)} data-msg-invalid="${esc(text('budget.invalid'))}">
<div class="col">\n${monthCard}\n</div>
<div class="col">\n${card({ title: text('budget.title_rows'), body: fields })}\n</div>
<div class="span-all">\n${bannerSlot()}\n<div class="form-actions">${button({ label: text('budget.save'), type: 'submit' })}</div>\n</div>
</form>`;
  const notice = saved ? `${banner({ kind: 'info', text: text('budget.saved') })}\n` : '';
  return appPage({
    member,
    language,
    version,
    title: text('budget.title'),
    current: 'more',
    header: { title: text('budget.title'), back: '/' },
    body: `${notice}${form}`,
    script: 'budgets.js',
    nav,
  });
}
