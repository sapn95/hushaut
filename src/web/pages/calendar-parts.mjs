// What the calendar pages share: the head with its two views, the day
// arithmetic of a month grid, the rows an occurrence is listed in, and how
// repetition and time are put into words.
import { t } from '../../i18n/index.mjs';
import { addDays } from '../../cal/zone.mjs';
import { daysBetween } from '../../cal/occurrences.mjs';
import { lastDay, partOn } from '../../cal/span.mjs';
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

/** The part kinds that start with a time of their own: the others are all day or continue from an earlier day. */
const STARTS_HERE = new Set(['range', 'overnight', 'from']);

/**
 * The occurrences by the days they are shown on, within `from` to `to`: a
 * `Map` from day to list. A multi-day occurrence is in the list of each day it
 * covers, an overnight one only in its start day's (see `lastDay`). Each list
 * is ordered as a day reads: what fills the day first, then by start time.
 */
export function byDay(occurrences, from, to) {
  const days = new Map();
  for (const o of occurrences) {
    const last = lastDay(o) < to ? lastDay(o) : to;
    for (let day = o.start_day > from ? o.start_day : from; day <= last; day = addDays(day, 1)) {
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(o);
    }
  }
  for (const [day, list] of days) {
    const key = o => (STARTS_HERE.has(partOn(o, day).kind) ? o.start_time : '');
    list.sort((a, b) => key(a).localeCompare(key(b)) || a.event_id - b.event_id);
  }
  return days;
}

/** The short code of each member of the household, by id. */
export const shortsOf = members => new Map(members.map(m => [m.id, m.short]));

/** The colours of the people, by hue name. The classes and variables are in app.css, in both themes. */
const HUES = ['blue', 'green', 'violet', 'teal', 'rose', 'olive'];

/**
 * The hue of each member of one household, by id. A member's id is global
 * across households, so the colour follows the place among this household's
 * members (inactive ones included, so that nobody's colour moves when somebody
 * is switched off). Up to six members never share a colour.
 */
export function hueMap(members) {
  return new Map([...members].sort((a, b) => a.id - b.id).map((m, i) => [m.id, HUES[i % HUES.length]]));
}

/** The hue of an occurrence: its member's when it concerns one person, else the neutral one for everybody. */
export const hueOf = (o, hues) => (o.members.length === 1 ? hues.get(o.members[0]) ?? 'neutral' : 'neutral');

/**
 * The time column of an occurrence on `day`, as words: "All day", "16:00-02:00"
 * (with the mark that it ends the next day), "from 16:00", "until 11:00". A
 * day in the middle of a long one reads as all day. `html` is built markup,
 * `text` the same without the mark.
 */
export function timeParts(o, day, language) {
  const part = partOn(o, day);
  const text = (key, values) => t(language, key, values);
  switch (part.kind) {
    case 'range':
      return { text: `${o.start_time}-${o.end_time}`, html: esc(`${o.start_time}-${o.end_time}`) };
    case 'overnight': {
      const range = `${o.start_time}-${o.end_time}`;
      return {
        text: `${range} ${text('cal.next_day_sr')}`,
        html: `${esc(range)}<span class="cal-next" aria-hidden="true">+1</span><span class="sr-only"> ${esc(text('cal.next_day_sr'))}</span>`,
      };
    }
    case 'from':
      return { text: text('cal.from_time', { time: o.start_time }), html: esc(text('cal.from_time', { time: o.start_time })) };
    case 'until':
      return { text: text('cal.until_time', { time: o.end_time }), html: esc(text('cal.until_time', { time: o.end_time })) };
    default:
      return { text: text('cal.all_day'), html: esc(text('cal.all_day')) };
  }
}

/** The time column of an occurrence on `day` as plain text. */
export const timeText = (o, day, language) => timeParts(o, day, language).text;

/** "Today", "Tomorrow", "Yesterday" for a day that is one, else an empty text. */
export function relativeLabel(day, today, language) {
  const key = { 0: 'cal.today', 1: 'cal.tomorrow', '-1': 'cal.yesterday' }[daysBetween(today, day)];
  return key ? t(language, key) : '';
}

/**
 * What each day of one week row shows, as lists of slots: a bar that spans
 * days keeps the same line on every day of the week it touches, with a
 * `null` where a day has none (so that the bar reads as one piece), and the
 * day's single-day events follow. `days` is `byDay`'s map, `weekStart` the
 * Monday. Returns a `Map` from day to `[{ o } | null]`.
 */
export function weekSlots(days, weekStart) {
  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const bars = [];
  for (const day of week) {
    for (const o of days.get(day) ?? []) if (lastDay(o) > o.start_day && !bars.includes(o)) bars.push(o);
  }
  // Longest first within a start day, so the short ones fill the gaps below.
  bars.sort((a, b) => a.start_day.localeCompare(b.start_day) || daysBetween(b.start_day, lastDay(b)) - daysBetween(a.start_day, lastDay(a)));
  const lines = [];
  const lineOf = new Map();
  for (const o of bars) {
    const first = Math.max(0, daysBetween(weekStart, o.start_day));
    const last = Math.min(6, daysBetween(weekStart, lastDay(o)));
    let line = lines.findIndex(end => end < first);
    if (line < 0) line = lines.length;
    lines[line] = last;
    lineOf.set(o, line);
  }
  const slots = new Map();
  for (const day of week) {
    const list = days.get(day) ?? [];
    const placed = [];
    for (const o of list) if (lineOf.has(o)) placed[lineOf.get(o)] = { o };
    // A line below the last bar of the day is not kept: `placed` ends at the day's last bar.
    slots.set(day, [...Array.from(placed, slot => slot ?? null), ...list.filter(o => !lineOf.has(o)).map(o => ({ o }))]);
  }
  return slots;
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
export function occurrenceRow(o, { day, language, base, shorts, hues }) {
  const who = o.members.map(id => shorts.get(id)).filter(Boolean).join(', ');
  const part = partOn(o, day);
  const repeats = o.recurrence !== 'none'
    ? `<span class="cal-repeat">${icon(REPEAT_ICON, 14)}<span class="sr-only">${esc(t(language, 'cal.repeats'))}</span></span>`
    : '';
  const count = part.total > 1 ? `<span class="cal-meta">${esc(t(language, 'cal.day_of', { n: part.index, total: part.total }))}</span>` : '';
  return `<li class="cal-row cal-hue-${hueOf(o, hues)}">
<span class="cal-time">${timeParts(o, day, language).html}</span>
<span class="cal-main"><a class="cal-title" href="${esc(base)}/calendar/${o.event_id}">${esc(o.title)}</a>${repeats}${o.place ? `<span class="cal-meta cal-place">${esc(o.place)}</span>` : ''}${count}</span>
${who ? `<span class="cal-who">${esc(who)}</span>` : ''}
</li>`;
}

/** The list of one day's rows, or the calm line that says there are none. */
export function dayList(list, { day, language, base, shorts, hues }) {
  if (!list?.length) return `<p class="hint">${esc(t(language, 'cal.empty_day'))}</p>`;
  return `<ul class="cal-rows">\n${list.map(o => occurrenceRow(o, { day, language, base, shorts, hues })).join('\n')}\n</ul>`;
}

/** The heading of a day, as a page header writes a date. */
export const dayHeading = (day, language) => showDay(day, language, 'header');

/** The head of a day's card: "Today" or "Tomorrow" above the date where it is one, and nothing above any other. */
export function dayHead({ day, today, language, level = 2 }) {
  const word = relativeLabel(day, today, language);
  return `<div class="cal-day-head">${word ? `<span class="cal-rel">${esc(word)}</span>` : ''}<h${level} class="cal-day-title">${esc(dayHeading(day, language))}</h${level}></div>`;
}

/**
 * Who has which colour, as names: the colour alone never says it. A member who
 * is switched off is listed only while an occurrence shown still carries
 * their colour.
 */
export function legend({ members, hues, occurrences = [], language }) {
  const item = (hue, name) => `<li class="cal-hue-${hue}"><span class="cal-swatch" aria-hidden="true"></span>${esc(name)}</li>`;
  const shown = new Set(occurrences.filter(o => o.members.length === 1).map(o => o.members[0]));
  const people = members.filter(m => m.active || shown.has(m.id)).map(m => item(hues.get(m.id), `${m.short} ${m.name}`));
  return `<ul class="cal-legend" aria-label="${esc(t(language, 'cal.legend'))}">${people.join('')}${item('neutral', t(language, 'cal.everyone'))}</ul>`;
}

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
