// The agenda: the next 60 days that have something in them, one card per day
// with its date as a head that stays in view while the day's rows scroll.
// Days with nothing are not listed. "Earlier" and "Later" are links 60 days
// either way. The filter row above it is the one of the month view.
import { t } from '../../i18n/index.mjs';
import { localDate } from '../../cal/zone.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { button, empty } from './parts.mjs';
import { applyFilter, filterQuery, filterRow, isFiltered, parseFilter, withFilter } from './calendar-filter.mjs';
import { byDay, calendarHead, dayHead, dayList, hueMap, namesOf, shortsOf } from './calendar-parts.mjs';
import { fixedRows } from './calendar-chores.mjs';

/** How many days one page of the agenda covers. */
export const AGENDA_DAYS = 60;

/** A calendar page with a plus: what an empty agenda shows above its words. */
const EMPTY_ICON = icon('<rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4M12 13v4M10 15h4"></path>', 40);

/**
 * `from` and `to` bound the days shown (`to` is the last), `occurrences` are
 * the store's for them. `earlier` and `later` are the `from` of the
 * neighbouring pages, or null at the end of the calendar. `query` is the
 * page's query, for the filter.
 */
export function agendaPage({ member, language, version, nav, base = '', timeZone, now, from, to, earlier, later, occurrences, members, fixed = new Map(), query = new URLSearchParams() }) {
  const text = key => t(language, key);
  const people = { shorts: shortsOf(members), hues: hueMap(members), names: namesOf(members) };
  const filter = parseFilter(query, members);
  const days = byDay(applyFilter(occurrences, filter), from, to);
  const today = localDate(now, timeZone);
  const sections = [...new Set([...days.keys(), ...fixed.keys()])].sort().map(day => `<section class="card cal-agenda-day" aria-labelledby="day-${day}">
${dayHead({ day, today, language, id: `day-${day}` })}
${dayList(days.get(day), { day, language, base, ...people, quiet: fixed.has(day) })}
${fixed.has(day) ? fixedRows(fixed.get(day), { language, members, base }) : ''}
</section>`);
  const kept = filterQuery(filter);
  const reset = isFiltered(filter) ? button({ label: text('cal.filter_reset'), kind: 'secondary', href: `${base}/calendar/agenda?from=${from}` }) : '';
  const list = sections.length
    ? sections.join('\n')
    : `<div class="cal-empty-state">${EMPTY_ICON}${empty({ title: text('cal.empty_agenda_title'), text: text('cal.empty_agenda'), action: `${button({ label: text('cal.new'), kind: 'primary', href: `${base}/calendar/new` })}${reset}` })}</div>`;
  const links = [
    earlier ? button({ label: text('cal.earlier'), kind: 'secondary', href: withFilter(`${base}/calendar/agenda?from=${earlier}`, filter).replaceAll('&amp;', '&') }) : '',
    later ? button({ label: text('cal.later'), kind: 'secondary', href: withFilter(`${base}/calendar/agenda?from=${later}`, filter).replaceAll('&amp;', '&') }) : '',
  ].filter(Boolean).join('\n');
  const livePath = `${esc(base)}/calendar/agenda?from=${from}`;
  return appPage({
    member,
    language,
    version,
    title: text('cal.agenda'),
    current: 'calendar',
    exact: false,
    header: { title: text('cal.title') },
    body: `<div id="cal-live">
${calendarHead({ view: 'agenda', day: from, language, base, filter: kept })}
${filterRow({ path: livePath, filter, occurrences, members, hues: people.hues, language })}
<div class="cal-agenda">${list}</div>${links ? `\n<div class="btn-row">\n${links}\n</div>` : ''}
</div>`,
    script: 'calendar-filter.js',
    nav,
  });
}
