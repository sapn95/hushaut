// The schedule fields of a repeating entry as a form has them: reading them
// into the body the API takes, and checking them with the same function the
// server uses (`checkSchedule`), so that a person sees every refusal after one
// press of Save. No DOM of its own: the caller hands over a function that
// finds a field by id.
import { checkSchedule, dueBookings } from './repeat.js';

// The data attribute of a form that holds the text for each refusal.
const SCHEDULE_TEXTS = {
  'error.repeat.first_day': 'msgRepeatFirstDay',
  'error.repeat.last_day': 'msgRepeatLastDay',
  'error.repeat.day_of_month': 'msgRepeatDayOfMonth',
  'error.repeat.interval': 'msgRepeatInterval',
  'error.repeat.weekend': 'msgRepeatWeekend',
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
    weekend: find('weekend').value,
  };
}

/** The refusal of a schedule as `[[field, text]]`, or an empty list. `texts` is the dataset of the form. */
export function scheduleProblems(schedule, texts) {
  const checked = checkSchedule(schedule);
  return checked.ok ? [] : [[checked.field, texts[SCHEDULE_TEXTS[checked.key]]]];
}

/**
 * Writes the next bookings of the schedule the fields hold into the element
 * `schedule-preview`, in the form's language, so that a person sees what a
 * weekend rule does before saving. It uses `dueBookings`, the function the
 * store books with. A schedule that does not check, or has no booking left in
 * the coming two years, leaves the element hidden. `count` is how many days.
 */
export function showSchedulePreview(find, count = 3) {
  const slot = find('schedule-preview');
  if (!slot) return;
  const checked = checkSchedule(readSchedule(find));
  const today = slot.dataset.today;
  const horizon = `${String(Number(today.slice(0, 4)) + 2).padStart(4, '0')}${today.slice(4)}`;
  const found = checked.ok ? dueBookings(checked.schedule, today, horizon).slice(0, count) : [];
  const format = new Intl.DateTimeFormat(slot.dataset.lang, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  slot.textContent = found.length ? slot.dataset.text.replace('{days}', found.map(b => format.format(new Date(`${b.day}T12:00:00Z`))).join(', ')) : '';
  slot.hidden = found.length === 0;
}
