// The month view. Every cell is a link to `?month=&day=`, so the page is
// complete without a script. A phone shows a number and up to three kind icons in a
// cell and the selected day's list below; a wide screen shows up to four
// chips in the cell. Both are in the markup, and the stylesheet picks one.
// A chip has the colour of its category and the initials of the people at its
// end. Routine entries (the household's weekly collections) are not chips but a
// small mark with a count in the corner of the day, and a day that is left out
// is a muted mark: the day panel has all of it in words.
import { t } from '../../i18n/index.mjs';
import { ROUTINE } from '../../cal/categories.mjs';
import { addDays, localDate } from '../../cal/zone.mjs';
import { partOn } from '../../cal/span.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { banner, bannerSlot, button, formAttrs } from './parts.mjs';
import { formatDate } from './dates.mjs';
import { dayDate, shiftMonth } from './expenses.mjs';
import { categoryIcon, categoryName, skipIcon } from './calendar-categories.mjs';
import { applyFilter, filterQuery, filterRow, parseFilter } from './calendar-filter.mjs';
import { extraLabel, extraMarks, extraPanel } from './calendar-chores.mjs';
import { badges, byDay, calendarHead, dayHead, dayList, gridOf, hueMap, namesOf, shortsOf, weekdays, weekNumber, weekSlots } from './calendar-parts.mjs';

/** How many event icons a cell shows on a phone, and how many lines of chips on a wide screen. */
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
 * One line of a cell for a wide screen: the category's icon, the start time,
 * the title and the people. An all-day event and one that spans days is a
 * filled bar, a timed one of a day a tint with a stripe. The pieces of a bar
 * carry the shape of their place (start, middle, end), and the first day of a
 * week row writes the title again. Anything left out here is in the day's
 * list, which has the words.
 */
function chip(slot, { day, col, people }) {
  if (!slot) return '<span class="cal-chip cal-spacer">&nbsp;</span>';
  const { o } = slot;
  const part = partOn(o, day);
  const bar = part.total > 1 || o.all_day;
  const titled = part.edge === 'single' || part.edge === 'start' || col === 0;
  // A bar that runs over several days writes its title over the pieces that follow it in the week row, which carry the same colour: `run` is how many.
  const run = bar && part.total > 1 ? Math.min(7 - col, part.total - part.index + 1) : 1;
  const classes = [
    'cal-chip', `cal-cat-${o.category}`, bar ? 'cal-bar' : 'cal-timed', `cal-${part.edge}`,
    // A bar that comes from the week before or goes on into the next one is cut square there, as a ribbon that runs off the page.
    col === 0 && part.edge !== 'start' && part.edge !== 'single' ? 'cal-from-before' : '',
    col === 6 && part.edge !== 'end' && part.edge !== 'single' ? 'cal-on-after' : '',
    titled && run > 1 ? `cal-run cal-run-${run}` : '',
    // The people stand on the last piece, so the title of a run that reaches it leaves them room.
    titled && run > 1 && o.members.length > 0 && part.index + run - 1 >= part.total ? 'cal-run-who' : '',
  ].filter(Boolean).join(' ');
  // The people stand at the end of the chip: for a bar of several days, on its last piece.
  const who = part.edge === 'single' || part.edge === 'end' ? badges(o, { ...people, hidden: true }) : '';
  if (!titled) return `<span class="${classes}">${who || '&nbsp;'}</span>`;
  const icon = `<span class="cal-chip-icon">${categoryIcon(o.category, 12)}</span>`;
  const time = WITH_TIME.has(part.kind) ? `<span class="cal-t">${esc(o.start_time)}</span>` : '';
  // A timed chip has the time and the people on a line of their own, so that the title below has the whole width of the cell.
  if (!bar) return `<span class="${classes}"><span class="cal-chip-head">${icon}${time}${who}</span><span class="cal-chip-text">${esc(o.title)}</span></span>`;
  return `<span class="${classes}"><span class="cal-chip-text">${icon}${time ? `${time} ` : ''}${esc(o.title)}</span>${who}</span>`;
}

/** The small marks of a day's corner: one for each routine kind with how many, and one for days that are left out. */
function marks({ routine, off, extra, language }) {
  const kinds = [...ROUTINE].filter(kind => routine.get(kind));
  const items = kinds.map(kind => `<span class="cal-mark cal-cat-${kind}">${categoryIcon(kind, 12)}<span class="cal-mark-n">${routine.get(kind)}</span></span>`);
  items.push(...extraMarks(extra, language));
  if (off > 0) items.push(`<span class="cal-mark cal-mark-off">${skipIcon(12)}</span>`);
  return items.length ? `<span class="cal-marks" aria-hidden="true">${items.join('')}</span>` : '';
}

/** One cell of the grid. */
function cell(day, { month, today, selected, list, slots, col, language, base, query, people, extra }) {
  const live = list.filter(o => !o.skipped);
  const off = list.length - live.length;
  const routine = new Map();
  for (const o of live) if (ROUTINE.has(o.category)) routine.set(o.category, (routine.get(o.category) ?? 0) + 1);
  const kindLabels = [...routine].map(([kind, n]) => t(language, 'cal.mark_label', { kind: categoryName(kind, language), n }));
  const label = [
    t(language, 'cal.day_label', { date: formatDate(dayDate(day), language, 'UTC', 'full'), count: live.length }),
    ...(kindLabels.length ? [kindLabels.join(', ')] : []),
    ...extraLabel(extra, language),
    ...(off ? [t(language, 'cal.day_skips', { n: off })] : []),
  ].join(', ');
  const classes = [
    'cal-cell', day.slice(0, 7) !== month ? 'cal-out' : '', col > 4 ? 'cal-weekend' : '', day === today ? 'cal-today' : '', day === selected ? 'cal-selected' : '', list.length === 0 && !extra ? 'cal-empty' : '',
  ].filter(Boolean).join(' ');
  const plain = live.filter(o => !ROUTINE.has(o.category));
  // A phone has no room for chips, so a day shows the icon of each kind, which is a shape and not a colour alone. From the fourth event on, two icons and the count of the rest stand there.
  const shown = plain.length > DOTS ? plain.slice(0, DOTS - 1) : plain;
  const dots = shown.map(o => `<span class="cal-dot cal-cat-${o.category}${o.all_day ? ' cal-dot-open' : ''}">${categoryIcon(o.category, 11)}</span>`).join('')
    + (plain.length > shown.length ? `<span class="cal-dots-n">+${plain.length - shown.length}</span>` : '');
  const chips = slots.slice(0, CHIPS).map(slot => chip(slot, { day, col, people })).join('');
  const hidden = slots.slice(CHIPS).filter(Boolean).length;
  const more = hidden > 0 ? `<span class="cal-more">${esc(t(language, 'cal.more_n', { n: hidden }))}</span>` : '';
  // The link goes to the day's own month, so that a dimmed day of the next month opens that month.
  return `<td><a class="${classes}" href="${esc(base)}/calendar?month=${day.slice(0, 7)}&amp;day=${day}${query ? `&amp;${query}` : ''}" aria-label="${esc(label)}"${day === selected ? ' aria-current="date"' : ''}><span class="cal-num">${Number(day.slice(8))}</span>${marks({ routine, off, extra, language })}<span class="cal-dots" aria-hidden="true">${dots}</span><span class="cal-chips" aria-hidden="true">${chips}${more}</span><span class="cal-add" aria-hidden="true">+</span></a></td>`;
}

/** Previous and next month with "Today" between them, as one group. A muted mark stands where the calendar ends. */
function monthNav({ month, language, base, query }) {
  const arrow = path => icon(`<path d="${path}"></path>`, 20);
  const href = to => `${esc(base)}/calendar${to ? `?month=${to}` : ''}${query ? `${to ? '&amp;' : '?'}${query}` : ''}`;
  const link = (to, key, path) => (to
    ? `<a class="icon-btn" href="${href(to)}" aria-label="${esc(t(language, key))}">${arrow(path)}</a>`
    : `<span class="icon-btn" aria-disabled="true" aria-hidden="true">${arrow(path)}</span>`);
  const prev = month > FIRST_MONTH ? shiftMonth(month, -1) : null;
  const next = month < LAST_MONTH ? shiftMonth(month, 1) : null;
  return `<div class="cal-nav" role="group" aria-label="${esc(t(language, 'cal.month_nav'))}">${link(prev, 'cal.prev_month', 'm15 5-7 7 7 7')}<a class="cal-today-link" href="${href(null)}">${esc(t(language, 'cal.today'))}</a>${link(next, 'cal.next_month', 'm9 5 7 7-7 7')}</div>`;
}

/**
 * The page. `occurrences` are the store's, for the grid's days (clamped to the
 * days an event may use). `selected` is the day whose list is shown, `undone`
 * the event the person just deleted, or null. `query` is the page's query, for
 * the filter.
 */
export function monthPage({ member, language, version, nav, timeZone, now, base = '', month, selected, occurrences, members, undone = null, query = new URLSearchParams(), extras = new Map() }) {
  const text = key => t(language, key);
  const grid = gridOf(month);
  const filter = parseFilter(query, members);
  const days = byDay(applyFilter(occurrences, filter), grid.start, grid.end);
  const today = localDate(now, timeZone);
  const label = formatDate(dayDate(`${month}-15`), language, 'UTC', 'month');
  const people = { shorts: shortsOf(members), hues: hueMap(members), names: namesOf(members) };
  const names = weekdays(language);
  const kept = filterQuery(filter);
  const rows = [];
  for (let week = 0; week < grid.weeks; week += 1) {
    const cells = [];
    const monday = addDays(grid.start, week * 7);
    // The grid's lines hold what is not routine and not left out: those are the marks of the corner.
    const drawn = new Map(Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map(day => [day, (days.get(day) ?? []).filter(o => !o.skipped && !ROUTINE.has(o.category))]));
    const slots = weekSlots(drawn, monday);
    for (let i = 0; i < 7; i += 1) {
      const day = addDays(monday, i);
      cells.push(cell(day, { month, today, selected, list: days.get(day) ?? [], slots: slots.get(day), col: i, language, base, query: kept, people, extra: extras.get(day) }));
    }
    rows.push(`<tr><th class="cal-wk" scope="row"><span class="sr-only">${esc(t(language, 'cal.week_n', { n: weekNumber(monday) }))}</span><span aria-hidden="true">${weekNumber(monday)}</span></th>${cells.join('')}</tr>`);
  }
  const table = `<table class="cal-grid">
<caption class="sr-only">${esc(t(language, 'cal.grid_label', { month: label }))}</caption>
<thead><tr><th class="cal-wk" scope="col"><span class="sr-only">${esc(text('cal.week'))}</span><span aria-hidden="true">${esc(text('cal.week'))}</span></th>${names.map(n => `<th scope="col">${esc(n)}</th>`).join('')}</tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>`;
  const day = days.get(selected);
  const panel = `<section class="card cal-panel">
${dayHead({ day: selected, today, language })}
${dayList(day, { day: selected, language, base, ...people, quiet: Boolean(extras.get(selected)) })}
${extraPanel(extras.get(selected), { language, member, members, timeZone, base })}
${button({ label: text('cal.new_on_day'), kind: day?.some(o => !o.skipped) ? 'secondary' : 'primary', href: `${base}/calendar/new?day=${selected}`, block: true, extra: { 'aria-label': t(language, 'cal.new_on_day_label', { date: formatDate(dayDate(selected), language, 'UTC', 'header') }) } })}
</section>`;
  const livePath = `${esc(base)}/calendar?month=${month}&amp;day=${selected}`;
  const body = `${undone ? `${undoBox({ event: undone, language, base })}\n` : ''}<div id="cal-live">
${calendarHead({ view: 'month', day: selected, language, base, filter: kept })}
<div class="toolbar cal-titlerow"><span class="month-label">${esc(label)}</span>${monthNav({ month, language, base, query: kept })}</div>
<div class="cal-layout">
<div class="cal-table">${filterRow({ path: livePath, filter, occurrences, members, hues: people.hues, language })}<div class="cal-frame">${table}</div></div>
<div class="cal-day">${panel}</div>
</div>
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
    script: ['calendar-restore.js', 'calendar-filter.js'],
    nav,
    wide: true,
  });
}

