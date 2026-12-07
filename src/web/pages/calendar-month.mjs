// The month view. Every cell is a link to `?month=&day=`, so the page is
// complete without a script. A phone shows a number and up to three dots in a
// cell and the selected day's list below; a wide screen shows up to three
// titles in the cell. Both are in the markup, and the stylesheet picks one.
import { t } from '../../i18n/index.mjs';
import { addDays, localDate } from '../../cal/zone.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { banner, bannerSlot, button, card, formAttrs } from './parts.mjs';
import { formatDate } from './dates.mjs';
import { dayDate, shiftMonth } from './expenses.mjs';
import { byDay, calendarHead, dayHeading, dayList, gridOf, shortsOf, weekdays } from './calendar-parts.mjs';

/** How many dots and how many titles a cell shows. */
const DOTS = 3;
const CHIPS = 3;

/** The first and the last month the calendar has: the days an event may use. */
export const FIRST_MONTH = '2000-01';
export const LAST_MONTH = '2099-12';

/** "Deleted. Undo", made from the stored row, with what the undo needs in data attributes. */
function undoBox({ event, language, base }) {
  const next = `${base}/calendar?month=${event.start_day.slice(0, 7)}&day=${event.start_day}`;
  return `<div class="undo" id="undo-box" data-id="${event.id}" data-version="${event.version}" data-next="${esc(next)}"${formAttrs(language)}>
${banner({ kind: 'undo', text: t(language, 'cal.deleted'), action: { label: t(language, 'cal.undo'), id: 'undo' } })}
${bannerSlot()}
</div>`;
}

/** One cell of the grid. */
function cell(day, { month, today, selected, list, language, base }) {
  const label = t(language, 'cal.day_label', { date: formatDate(dayDate(day), language, 'UTC', 'full'), count: list.length });
  const classes = ['cal-cell', day.slice(0, 7) !== month ? 'cal-out' : '', day === today ? 'cal-today' : '', day === selected ? 'cal-selected' : ''].filter(Boolean).join(' ');
  const dots = list.slice(0, DOTS).map(o => `<span class="cal-dot${o.all_day ? ' cal-dot-open' : ''}"></span>`).join('');
  const chips = list.slice(0, CHIPS).map(o => `<span class="cal-chip">${esc(o.title)}</span>`).join('');
  const more = list.length > CHIPS ? `<span class="cal-more">${esc(t(language, 'cal.more_n', { n: list.length - CHIPS }))}</span>` : '';
  // The link goes to the day's own month, so that a dimmed day of the next month opens that month.
  return `<td><a class="${classes}" href="${esc(base)}/calendar?month=${day.slice(0, 7)}&amp;day=${day}" aria-label="${esc(label)}"${day === selected ? ' aria-current="date"' : ''}><span class="cal-num">${Number(day.slice(8))}</span><span class="cal-dots" aria-hidden="true">${dots}</span><span class="cal-chips" aria-hidden="true">${chips}${more}</span></a></td>`;
}

/** The month switch: a link each way, and a muted mark where the calendar ends. */
function monthSwitch({ month, label, language, base }) {
  const arrow = path => icon(`<path d="${path}"></path>`, 20);
  const link = (to, key, path) => (to
    ? `<a class="icon-btn" href="${esc(base)}/calendar?month=${to}" aria-label="${esc(t(language, key))}">${arrow(path)}</a>`
    : `<span class="icon-btn" aria-disabled="true" aria-hidden="true">${arrow(path)}</span>`);
  const prev = month > FIRST_MONTH ? shiftMonth(month, -1) : null;
  const next = month < LAST_MONTH ? shiftMonth(month, 1) : null;
  return `<div class="month-switch">${link(prev, 'cal.prev_month', 'm15 5-7 7 7 7')}<span class="month-label">${esc(label)}</span>${link(next, 'cal.next_month', 'm9 5 7 7-7 7')}</div>`;
}

/**
 * The page. `occurrences` are the store's, for the grid's days (clamped to the
 * days an event may use). `selected` is the day whose list is shown, `undone`
 * the event the person just deleted, or null.
 */
export function monthPage({ member, language, version, nav, timeZone, now, base = '', month, selected, occurrences, members, undone = null }) {
  const text = key => t(language, key);
  const grid = gridOf(month);
  const days = byDay(occurrences, grid.start, grid.end);
  const today = localDate(now, timeZone);
  const label = formatDate(dayDate(`${month}-15`), language, 'UTC', 'month');
  const shorts = shortsOf(members);
  const names = weekdays(language);
  const rows = [];
  for (let week = 0; week < grid.weeks; week += 1) {
    const cells = [];
    for (let i = 0; i < 7; i += 1) {
      const day = addDays(grid.start, week * 7 + i);
      cells.push(cell(day, { month, today, selected, list: days.get(day) ?? [], language, base }));
    }
    rows.push(`<tr>${cells.join('')}</tr>`);
  }
  const table = `<table class="cal-grid">
<caption class="sr-only">${esc(t(language, 'cal.grid_label', { month: label }))}</caption>
<thead><tr>${names.map(n => `<th scope="col">${esc(n)}</th>`).join('')}</tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>`;
  const todayLink = button({ label: text('cal.today'), kind: 'secondary', href: `${base}/calendar` });
  const list = card({
    title: dayHeading(selected, language),
    body: dayList(days.get(selected), { day: selected, language, base, shorts }),
  });
  const body = `${undone ? `${undoBox({ event: undone, language, base })}\n` : ''}${calendarHead({ view: 'month', day: selected, language, base })}
<div class="toolbar">${monthSwitch({ month, label, language, base })}${todayLink}</div>
<div class="cal-layout">
<div class="cal-table">${table}</div>
<div class="cal-day">${list}</div>
</div>`;
  return appPage({
    member,
    language,
    version,
    title: text('cal.title'),
    current: 'calendar',
    exact: true,
    header: { title: text('cal.title') },
    body,
    script: 'calendar-restore.js',
    nav,
  });
}
