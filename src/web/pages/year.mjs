// The year view: a table of the months of one year, and for each person what
// they owe (the cost they carry), what they paid and what was settled. A past
// month shows what was booked. A month still to come shows a projection, and
// says so three ways that do not rely on colour: a dashed border, the word in
// the first cell, and a star on the amounts that no booking backs yet.
import { formatAmount } from '../../../public/lib/money.js';
import { t } from '../../i18n/index.mjs';
import { formatDate } from './dates.mjs';
import { appPage, esc } from './layout.mjs';
import { card } from './parts.mjs';
import { dayDate } from './expenses.mjs';

const STATUS_KEYS = { past: 'year.status_past', current: 'year.status_current', future: 'year.status_future' };

/** An amount cell. `planned` is the part of it that no booking backs: it gets a star and a word for a screen reader. */
function amountCell(value, planned, language) {
  if (value === 0) return '<td class="num"><span class="muted">\u2013</span></td>';
  const star = planned > 0 ? `<span aria-hidden="true">*</span><span class="sr-only"> ${esc(t(language, 'year.planned_word'))}</span>` : '';
  return `<td class="num${planned > 0 ? ' is-planned' : ''}">${esc(formatAmount(value))}${star}</td>`;
}

/** The cell of settlements: what the person sent, or what they received, in words. */
function transferCell(row, language) {
  const parts = [];
  if (row.sent > 0) parts.push(t(language, 'year.sent', { amount: formatAmount(row.sent) }));
  if (row.received > 0) parts.push(t(language, 'year.received', { amount: formatAmount(row.received) }));
  if (!parts.length) return '<td class="num"><span class="muted">\u2013</span></td>';
  const planned = row.planned.sent > 0 || row.planned.received > 0;
  return `<td class="num${planned ? ' is-planned' : ''}">${esc(parts.join(', '))}${planned ? `<span aria-hidden="true">*</span><span class="sr-only"> ${esc(t(language, 'year.planned_word'))}</span>` : ''}</td>`;
}

/** The three cells of one person in one row. */
const cells = (row, language) => `${amountCell(row.owed, row.planned.owed, language)}${amountCell(row.paid, row.planned.paid, language)}${transferCell(row, language)}`;

/**
 * The page. `view` is what `ledger.yearView` returns, `members` every member
 * (a person who is not in the view is skipped), `bounds` the years the switch
 * may go to.
 */
export function yearPage({ member, language, version, nav, view, members, base = '' }) {
  const text = (key, values) => t(language, key, values);
  const ids = view.members.map(row => row.member);
  const nameOf = id => members.find(m => m.id === id)?.name ?? text('home.someone');
  const head = `<tr><th scope="col" rowspan="2" class="sticky">${esc(text('year.col_month'))}</th>${ids.map(id => `<th scope="colgroup" colspan="3" class="group">${esc(nameOf(id))}</th>`).join('')}</tr>
<tr>${ids.map(() => ['year.owed', 'year.paid', 'year.transfers'].map(key => `<th scope="col" class="num">${esc(text(key))}</th>`).join('')).join('')}</tr>`;
  const body = view.months.map(month => {
    const label = formatDate(dayDate(`${month.month}-15`), language, 'UTC', 'month');
    const byMember = new Map(month.members.map(row => [row.member, row]));
    const status = text(STATUS_KEYS[month.status]);
    return `<tr class="month-${esc(month.status)}"${month.status === 'current' ? ' aria-current="date"' : ''}>
<th scope="row" class="sticky"><span class="month-name">${esc(label)}</span><span class="month-status">${esc(status)}</span></th>${ids.map(id => cells(byMember.get(id), language)).join('')}
</tr>`;
  }).join('\n');
  const totals = new Map(view.members.map(row => [row.member, row]));
  const foot = `<tr><th scope="row" class="sticky">${esc(text('year.total', { year: view.year }))}</th>${ids.map(id => cells(totals.get(id), language)).join('')}</tr>`;
  const table = `<div class="table-scroll" role="region" tabindex="0" aria-label="${esc(text('year.scroll_label'))}">
<table class="year-table">
<caption class="sr-only">${esc(text('year.caption', { year: view.year }))}</caption>
<thead>
${head}
</thead>
<tbody>
${body}
</tbody>
<tfoot>
${foot}
</tfoot>
</table>
</div>`;
  const link = (year, key, enabled) => (enabled
    ? `<a class="btn btn-secondary" href="${esc(base)}/year?year=${year}">${esc(text(key))}</a>`
    : `<span class="btn btn-secondary" aria-disabled="true">${esc(text(key))}</span>`);
  const switcher = `<div class="year-switch">${link(view.year - 1, 'year.prev', view.year > 2000)}<span class="month-label">${esc(view.year)}</span>${link(view.year + 1, 'year.next', view.year < 2099)}</div>`;
  return appPage({
    member,
    language,
    version,
    title: text('year.title'),
    current: 'more',
    header: { title: text('year.title'), back: '/more' },
    body: `<p class="hint">${esc(text('year.intro'))}</p>
${switcher}
${card({ body: `${table}\n<p class="hint">${esc(text('year.legend'))}</p>` })}
<p><a href="${esc(base)}/repeating">${esc(text('year.repeating_link'))}</a></p>`,
    nav,
  });
}
