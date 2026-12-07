// What the calendar pages share: the head with its two views, the day
// arithmetic of a month grid, the rows an occurrence is listed in, and how
// repetition and time are put into words.
import { t } from '../../i18n/index.mjs';
import { addDays } from '../../cal/zone.mjs';
import { esc, icon } from './layout.mjs';
import { button } from './parts.mjs';
import { dayDate, showDay } from './expenses.mjs';

/** The days of a month grid: the Monday it starts on, how many weeks it has, and its last day. */
export function gridOf(month) {
  const first = `${month}-01`;
  const [year, number] = month.split('-').map(Number);
  // Monday is 0.
  const offset = (dayDate(first).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const weeks = Math.ceil((offset + length) / 7);
  const start = addDays(first, -offset);
  return { start, weeks, end: addDays(start, weeks * 7 - 1), first, last: `${month}-${String(length).padStart(2, '0')}` };
}

/** The short names of the seven weekdays, Monday first, in the person's language. */
export function weekdays(language) {
  // 2024-01-01 was a Monday. German abbreviations end in a full stop, which a column head does not need.
  const format = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'de-CH', { weekday: 'short', timeZone: 'UTC' });
  return Array.from({ length: 7 }, (_, i) => format.format(new Date(Date.UTC(2024, 0, 1 + i))).replace(/\.$/, ''));
}

/**
 * The occurrences by the days they touch, within `from` to `to`: a `Map` from
 * day to list. A multi-day occurrence is in the list of each day it covers.
 */
export function byDay(occurrences, from, to) {
  const days = new Map();
  for (const o of occurrences) {
    const last = o.end_day < to ? o.end_day : to;
    for (let day = o.start_day > from ? o.start_day : from; day <= last; day = addDays(day, 1)) {
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(o);
    }
  }
  return days;
}

/** The short code of each member of the household, by id. */
export const shortsOf = members => new Map(members.map(m => [m.id, m.short]));

/**
 * The time column of an occurrence on `day`: "All day", or the times. The
 * first day of a long one shows where it starts, the last where it ends, and
 * the days between them read as all day.
 */
export function timeText(o, day, language) {
  if (o.all_day) return t(language, 'cal.all_day');
  if (o.start_day === o.end_day) return `${o.start_time}-${o.end_time}`;
  if (day === o.start_day) return `${o.start_time}-`;
  if (day === o.end_day) return `-${o.end_time}`;
  return t(language, 'cal.all_day');
}

const REPEAT_KEYS = {
  weekly: 'cal.repeats_weekly',
  monthly: 'cal.repeats_monthly',
  yearly: 'cal.repeats_yearly',
};

/** The repetition of an event in words, or an empty text for one that does not repeat. */
export function repeatText(event, language) {
  const key = REPEAT_KEYS[event.recurrence];
  if (!key) return '';
  const base = t(language, key);
  return event.recur_until ? `${base} ${t(language, 'cal.repeats_until', { day: showDay(event.recur_until, language, 'full') })}` : base;
}

const REPEAT_LABELS = {
  none: 'cal.r_none',
  weekly: 'cal.r_weekly',
  monthly: 'cal.r_monthly',
  yearly: 'cal.r_yearly',
};

/** The repetition as the form's choice names it ("Every week until ..."), for a sentence that compares two. */
export function repeatLabel(event, language) {
  const base = t(language, REPEAT_LABELS[event.recurrence]);
  return event.recur_until ? `${base} ${t(language, 'cal.repeats_until', { day: showDay(event.recur_until, language, 'full') })}` : base;
}

const REPEAT_ICON = '<path d="M17 2l3 3-3 3M3 11V9a4 4 0 0 1 4-4h13M7 22l-3-3 3-3M21 13v2a4 4 0 0 1-4 4H4"></path>';

/** One row of a day's list: when, the title as a link, the place, and the short codes of the people it concerns. */
export function occurrenceRow(o, { day, language, base, shorts }) {
  const who = o.members.map(id => shorts.get(id)).filter(Boolean).join(', ');
  const repeats = o.recurrence !== 'none'
    ? `<span class="cal-repeat">${icon(REPEAT_ICON, 14)}<span class="sr-only">${esc(t(language, 'cal.repeats'))}</span></span>`
    : '';
  return `<li class="cal-row">
<span class="cal-time">${esc(timeText(o, day, language))}</span>
<span class="cal-main"><a class="cal-title" href="${esc(base)}/calendar/${o.event_id}">${esc(o.title)}</a>${repeats}${o.place ? `<span class="cal-meta">${esc(o.place)}</span>` : ''}</span>
${who ? `<span class="cal-who">${esc(who)}</span>` : ''}
</li>`;
}

/** The list of one day's rows, or the calm line that says there are none. */
export function dayList(list, { day, language, base, shorts }) {
  if (!list?.length) return `<p class="hint">${esc(t(language, 'cal.empty_day'))}</p>`;
  return `<ul class="cal-rows">\n${list.map(o => occurrenceRow(o, { day, language, base, shorts })).join('\n')}\n</ul>`;
}

/** The heading of a day, as a page header writes a date. */
export const dayHeading = (day, language) => showDay(day, language, 'header');

/**
 * The head of the month and agenda pages: the two views as a switch, "New
 * event" and the way to the subscription page. `view` is month or agenda,
 * `day` the day a new event starts on.
 */
export function calendarHead({ view, day, language, base }) {
  const tab = (name, key, href) => `<a class="chip" href="${esc(href)}"${view === name ? ' aria-current="true"' : ''}>${esc(t(language, key))}</a>`;
  return `<div class="cal-head">
<div class="chips" role="group" aria-label="${esc(t(language, 'cal.views'))}">${tab('month', 'cal.month', `${base}/calendar`)}${tab('agenda', 'cal.agenda', `${base}/calendar/agenda`)}</div>
<div class="cal-actions">
${button({ label: t(language, 'cal.feed_link'), kind: 'quiet', href: `${base}/calendar/feed` })}
${button({ label: t(language, 'cal.new'), kind: 'primary', href: `${base}/calendar/new${day ? `?day=${day}` : ''}` })}
</div>
</div>`;
}
