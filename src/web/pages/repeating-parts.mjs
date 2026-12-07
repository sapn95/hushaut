// The pieces the pages of repeating entries share with the expense form: how
// a schedule is said in words, and the card with its fields. They live apart
// from repeating.mjs because the expense form imports them and repeating.mjs
// imports the expense pages, so a single file would be a cycle.
import { INTERVALS, WEEKEND_RULES } from '../../../public/lib/repeat.js';
import { t } from '../../i18n/index.mjs';
import { card, field } from './parts.mjs';
import { esc } from './layout.mjs';

// Every key is written out in full: the i18n test finds a text by its literal
// key, so a key built from the interval would look unused.
const INTERVAL_KEYS = Object.freeze({
  1: 'repeating.interval_one',
  2: 'repeating.interval_two',
  3: 'repeating.interval_three',
  4: 'repeating.interval_four',
  6: 'repeating.interval_six',
  12: 'repeating.interval_twelve',
});

const SCHEDULE_KEYS = Object.freeze({
  1: 'repeating.sched_one',
  2: 'repeating.sched_two',
  3: 'repeating.sched_three',
  4: 'repeating.sched_four',
  6: 'repeating.sched_six',
  12: 'repeating.sched_twelve',
});

// Written out in full for the same reason as the intervals.
const WEEKEND_KEYS = Object.freeze({
  on: 'repeating.weekend_on',
  before: 'repeating.weekend_before',
  after: 'repeating.weekend_after',
});

/** What an entry does with a due day on a weekend, in words. */
export const weekendText = (entry, language) => t(language, WEEKEND_KEYS[entry.weekend ?? 'on']);

/** "Every month on day 1." for an entry. */
export const scheduleText = (entry, language) => t(language, SCHEDULE_KEYS[entry.interval_months], { day: entry.day_of_month });

/**
 * The card with the four schedule fields. `entry` is the stored entry for an
 * edit. Once a due day is booked the rhythm is locked (the store refuses to
 * change it), so its fields are switched off and the card says why. The last
 * day stays open: it is how an entry gets a planned end.
 */
export function scheduleCard({ language, entry, today }) {
  const text = key => t(language, key);
  const locked = Boolean(entry && entry.booked > 0);
  const off = locked ? { disabled: true } : {};
  const intervals = INTERVALS.map(n => ({ value: n, label: text(INTERVAL_KEYS[n]), selected: n === (entry?.interval_months ?? 1) }));
  const weekends = WEEKEND_RULES.map(rule => ({ value: rule, label: text(WEEKEND_KEYS[rule]), selected: rule === (entry?.weekend ?? 'on') }));
  return card({
    title: text('repeating.schedule_title'),
    body: `${field({ id: 'first_day', label: text('repeating.f_first_day'), type: 'date', value: entry?.first_day ?? today, hint: text('repeating.f_first_day_hint'), extra: { 'aria-required': 'true', ...off } })}
${field({ id: 'interval_months', label: text('repeating.f_interval'), options: intervals, extra: off })}
${field({ id: 'day_of_month', label: text('repeating.f_day_of_month'), type: 'number', value: entry ? entry.day_of_month : '', hint: text('repeating.f_day_of_month_hint'), extra: { min: 1, max: 31, inputmode: 'numeric', autocomplete: 'off', ...off } })}
${field({ id: 'weekend', label: text('repeating.f_weekend'), options: weekends, hint: text('repeating.f_weekend_hint') })}
${field({ id: 'last_day', label: text('repeating.f_last_day'), type: 'date', value: entry?.last_day ?? '', hint: text('repeating.f_last_day_hint') })}
<p class="hint" id="schedule-preview" data-today="${esc(today)}" data-text="${esc(text('repeating.preview'))}" data-lang="${esc(language)}" aria-live="polite" hidden></p>
${locked ? `<p class="hint">${esc(text('error.repeat.booked'))}</p>` : ''}`,
  });
}
