// The month view. Every cell is a link to `?month=&day=`, so the page is
// complete without a script. A phone shows a number and up to three dots in a
// cell and the selected day's list below; a wide screen shows up to three
// titles in the cell. Both are in the markup, and the stylesheet picks one.
import { t } from '../../i18n/index.mjs';
import { addDays, localDate } from '../../cal/zone.mjs';
import { partOn } from '../../cal/span.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { banner, bannerSlot, button, formAttrs } from './parts.mjs';
import { formatDate } from './dates.mjs';
import { dayDate, shiftMonth } from './expenses.mjs';
import { byDay, calendarHead, dayHead, dayList, gridOf, hueMap, hueOf, legend, shortsOf, weekdays, weekSlots } from './calendar-parts.mjs';

/** How many dots a cell shows on a phone, and how many lines of titles on a wide screen. */
const DOTS = 3;
const CHIPS = 4;

/** The parts of a day that open with their own start time: the others go on from an earlier day. */
const WITH_TIME = new Set(['range', 'overnight', 'from']);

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

/**
 * One line of a cell for a wide screen: the start time and the title. An
 * all-day event and one that spans days is a filled bar, a timed one of a day a
 * tint with a stripe. The pieces of a bar carry the shape of their place (start,
 * middle, end), and the first day of a week row writes the title again.
 * Anything left out here is in the day's list, which has the words.
 */
function chip(slot, { day, col, hues }) {
  if (!slot) return '<span class="cal-chip cal-spacer">&nbsp;</span>';
  const { o } = slot;
  const part = partOn(o, day);
  const bar = part.total > 1 || o.all_day;
  const titled = part.edge === 'single' || part.edge === 'start' || col === 0;
  const classes = [
    'cal-chip', `cal-hue-${hueOf(o, hues)}`, bar ? 'cal-bar' : 'cal-timed', `cal-${part.edge}`,
    // A bar that comes from the week before or goes on into the next one is cut square there, as a ribbon that runs off the page.
    col === 0 && part.edge !== 'start' && part.edge !== 'single' ? 'cal-from-before' : '',
    col === 6 && part.edge !== 'end' && part.edge !== 'single' ? 'cal-on-after' : '',
  ].filter(Boolean).join(' ');
  const time = titled && WITH_TIME.has(part.kind) ? `<span class="cal-t">${esc(o.start_time)}</span> ` : '';
  return `<span class="${classes}">${titled ? `${time}${esc(o.title)}` : '&nbsp;'}</span>`;
}

/** One cell of the grid. */
function cell(day, { month, today, selected, list, slots, col, language, base, hues }) {
  const label = t(language, 'cal.day_label', { date: formatDate(dayDate(day), language, 'UTC', 'full'), count: list.length });
  const classes = [
    'cal-cell', day.slice(0, 7) !== month ? 'cal-out' : '', col > 4 ? 'cal-weekend' : '', day === today ? 'cal-today' : '', day === selected ? 'cal-selected' : '', list.length === 0 ? 'cal-empty' : '',
  ].filter(Boolean).join(' ');
  const dots = list.slice(0, DOTS).map(o => `<span class="cal-dot cal-hue-${hueOf(o, hues)}${o.all_day ? ' cal-dot-open' : ''}"></span>`).join('');
  const chips = slots.slice(0, CHIPS).map(slot => chip(slot, { day, col, hues })).join('');
  const hidden = slots.slice(CHIPS).filter(Boolean).length;
  const more = hidden > 0 ? `<span class="cal-more">${esc(t(language, 'cal.more_n', { n: hidden }))}</span>` : '';
  // The link goes to the day's own month, so that a dimmed day of the next month opens that month.
  return `<td><a class="${classes}" href="${esc(base)}/calendar?month=${day.slice(0, 7)}&amp;day=${day}" aria-label="${esc(label)}"${day === selected ? ' aria-current="date"' : ''}><span class="cal-num">${Number(day.slice(8))}</span><span class="cal-dots" aria-hidden="true">${dots}</span><span class="cal-chips" aria-hidden="true">${chips}${more}</span><span class="cal-add" aria-hidden="true">+</span></a></td>`;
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
  const hues = hueMap(members);
  const names = weekdays(language);
  const rows = [];
  for (let week = 0; week < grid.weeks; week += 1) {
    const cells = [];
    const monday = addDays(grid.start, week * 7);
    const slots = weekSlots(days, monday);
    for (let i = 0; i < 7; i += 1) {
      const day = addDays(monday, i);
      cells.push(cell(day, { month, today, selected, list: days.get(day) ?? [], slots: slots.get(day), col: i, language, base, hues }));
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
  const panel = `<section class="card cal-panel">
${dayHead({ day: selected, today, language })}
${dayList(days.get(selected), { day: selected, language, base, shorts, hues })}
${button({ label: text('cal.new_on_day'), kind: days.get(selected)?.length ? 'secondary' : 'primary', href: `${base}/calendar/new?day=${selected}`, block: true })}
</section>`;
  const body = `${undone ? `${undoBox({ event: undone, language, base })}\n` : ''}${calendarHead({ view: 'month', day: selected, language, base })}
<div class="toolbar">${monthSwitch({ month, label, language, base })}${todayLink}</div>
<div class="cal-layout">
<div class="cal-table"><div class="cal-frame">${table}</div>\n${legend({ members, hues, occurrences, language })}</div>
<div class="cal-day">${panel}</div>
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
    wide: true,
  });
}
