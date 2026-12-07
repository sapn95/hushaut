// The schedule fields of a repeating entry as a form has them: reading them
// into the body the API takes, and checking them with the same function the
// server uses (`checkSchedule`), so that a person sees every refusal after one
// press of Save. No DOM of its own: the caller hands over a function that
// finds a field by id.
import { checkSchedule } from './repeat.js';

// The data attribute of a form that holds the text for each refusal.
const SCHEDULE_TEXTS = {
  'error.repeat.first_day': 'msgRepeatFirstDay',
  'error.repeat.last_day': 'msgRepeatLastDay',
  'error.repeat.day_of_month': 'msgRepeatDayOfMonth',
  'error.repeat.interval': 'msgRepeatInterval',
};

/**
 * What the four fields hold, as the body of a call: an empty last day is
 * null, an empty day of the month is null (the server takes the day of the
 * first day), and a day of the month that is not a whole number is NaN, which
 * `checkSchedule` refuses.
 */
export function readSchedule(find) {
  const last = find('last_day').value;
  const dayOfMonth = find('day_of_month').value.trim();
  return {
    first_day: find('first_day').value,
    last_day: last === '' ? null : last,
    day_of_month: dayOfMonth === '' ? null : /^[0-9]{1,2}$/.test(dayOfMonth) ? Number(dayOfMonth) : Number.NaN,
    interval_months: Number(find('interval_months').value),
  };
}

/** The refusal of a schedule as `[[field, text]]`, or an empty list. `texts` is the dataset of the form. */
export function scheduleProblems(schedule, texts) {
  const checked = checkSchedule(schedule);
  return checked.ok ? [] : [[checked.field, texts[SCHEDULE_TEXTS[checked.key]]]];
}
