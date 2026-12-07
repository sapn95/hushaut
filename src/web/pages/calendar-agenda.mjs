// The agenda: the next 60 days that have something in them, one heading per
// day. "Earlier" and "Later" are links 60 days either way.
import { t } from '../../i18n/index.mjs';
import { localDate } from '../../cal/zone.mjs';
import { appPage } from './layout.mjs';
import { button, empty } from './parts.mjs';
import { byDay, calendarHead, dayHead, dayList, hueMap, legend, shortsOf } from './calendar-parts.mjs';

/** How many days one page of the agenda covers. */
export const AGENDA_DAYS = 60;

/**
 * `from` and `to` bound the days shown (`to` is the last), `occurrences` are
 * the store's for them. `earlier` and `later` are the `from` of the
 * neighbouring pages, or null at the end of the calendar.
 */
export function agendaPage({ member, language, version, nav, base = '', timeZone, now, from, to, earlier, later, occurrences, members }) {
  const text = key => t(language, key);
  const shorts = shortsOf(members);
  const hues = hueMap(members);
  const days = byDay(occurrences, from, to);
  const today = localDate(now, timeZone);
  const sections = [...days.keys()].sort().map(day => `<section class="card cal-agenda-day">
${dayHead({ day, today, language })}
${dayList(days.get(day), { day, language, base, shorts, hues })}
</section>`);
  const list = sections.length
    ? sections.join('\n')
    : empty({ title: text('cal.agenda'), text: text('cal.empty_agenda'), action: button({ label: text('cal.new'), kind: 'primary', href: `${base}/calendar/new` }) });
  const links = [
    earlier ? button({ label: text('cal.earlier'), kind: 'secondary', href: `${base}/calendar/agenda?from=${earlier}` }) : '',
    later ? button({ label: text('cal.later'), kind: 'secondary', href: `${base}/calendar/agenda?from=${later}` }) : '',
  ].filter(Boolean).join('\n');
  return appPage({
    member,
    language,
    version,
    title: text('cal.agenda'),
    current: 'calendar',
    exact: false,
    header: { title: text('cal.title') },
    body: `${calendarHead({ view: 'agenda', day: from, language, base })}\n${sections.length ? `${legend({ members, hues, occurrences, language })}\n` : ''}${list}${links ? `\n<div class="btn-row">\n${links}\n</div>` : ''}`,
    nav,
  });
}
