// The texts of the refusals the event store gives. The texts of the calendar
// pages live with the pages.
export default {
  'error.event.title': 'Write a title of 1 to 80 characters.',
  'error.event.place': 'The place may have up to 80 characters.',
  'error.event.note': 'The note may have up to 200 characters.',
  'error.event.day': 'Give real days between 2000 and 2099, for example 2026-04-05.',
  'error.event.span': 'The last day must not be before the first, and an event lasts at most 62 days after its first day.',
  'error.event.time': 'Give both times as hours and minutes, for example 18:30, or neither for an all-day event.',
  'error.event.time_order': 'On a single day the end must be after the start.',
  'error.event.recurrence': 'Choose none, weekly, monthly or yearly.',
  'error.event.until': 'The last repetition must be a real day on or after the first day, and only a repeating event has one.',
  'error.event.repeat_span': 'A repeating event lasts at most 7 days, so that it does not overlap its next turn.',
  'error.event.members': 'Choose each person at most once, up to 12, from those who are in the household.',
  'error.event.window': 'Ask for at most 62 days at a time, and the first day must not be after the last.',
  'error.event.deleted': 'This event is deleted. Restore it first.',
  'error.event.not_deleted': 'This event is not deleted.',
  'error.event.category': 'Choose one of the kinds: appointment, going out, household, city, holiday or other.',
  'error.event.reason': 'The reason may have up to 40 characters.',
  'error.event.skip_day': 'Only a day on which a repeating event comes round can be left out.',
  'error.event.skip_limit': 'An event can have at most 400 left-out days.',
  'error.event.skipped': 'This day is already left out.',
  'error.event.not_skipped': 'This day is not left out.',
};
