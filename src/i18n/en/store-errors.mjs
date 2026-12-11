// What the ledger refuses with: the texts for every key in ERROR_KEYS of
// src/store/errors.mjs that the other text files do not hold. A text says what
// to do. A test checks that no key of that list is left without one.
export default {
  // members
  'error.name_chars': 'The name must contain a letter or a digit, and no direction marks or invisible characters.',
  'error.name_taken': 'A person with this name exists already. Choose another name.',
  'error.member.has_sign_in': 'An administrator must remove the sign-in first, then this person can be removed.',
  'error.member.email': 'This address is not valid. Sign in with another address.',
  'error.member.has_bookings': 'This person appears in bookings or in the start balance and cannot be removed.',
  'error.household.name': 'Give the household a name of 1 to 40 characters.',
  'error.member.role': 'Choose a role: administrator or member.',
  'error.member.self': 'You cannot do this to yourself. Ask another administrator.',
  'error.admin.last': 'The household needs at least one active administrator with a sign-in. Make somebody else administrator first.',
  // every write that takes a version
  'error.version.missing': 'The version is missing. Reload the page and try again.',
  'error.version.stale': 'This was changed in the meantime. Reload the page and check the change.',
  // The refusals of an expense, a split and a settlement have their texts
  // with the pages that show them: expenses.mjs and money.mjs.
  // bookings in general
  'error.booking.client_id': 'The booking has no valid identifier. Reload the page and try again.',
  'error.booking.saved_before': 'This entry was already saved, with other values. Reload the page and check what is saved.',
  'error.day.invalid': 'Choose a date that exists.',
  'error.day.closed': 'This day is in a closed month. Choose a later day.',
  'error.day.future': 'This day is too far ahead. Choose today or an earlier day.',
  // start balance
  'error.start.month': 'Choose a month in the form YYYY-MM, for example 2026-12.',
  'error.start.balances': 'Enter an amount for each person. The amounts must be whole Rappen.',
  'error.start.sum': 'The amounts must add up to 0: what some owe, the others are owed.',
  'error.start.locked': 'A month has been closed already. To change the start month or the start balance, undo the close on the Month close page.',
  'error.start.future': 'The start month must not be after the current month.',
  'error.start.past': 'The start month must not be more than 24 months before the current month.',
  'error.start.after_booking': 'There are bookings before this month already. Choose the month of the first booking or an earlier one.',
  // reads
};
