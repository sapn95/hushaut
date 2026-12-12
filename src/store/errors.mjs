// What a store function refuses with. The store holds no texts: each error
// carries an i18n key under `error.`, and the web layer picks the status and
// the text. The classes are the table in the build plan, section 5.3.
import { PERIOD_ERROR_KEYS } from '../../public/lib/period.js';
import { REPEAT_ERROR_KEYS } from '../../public/lib/repeat.js';
import { SPLIT_ERROR_KEYS } from '../../public/lib/split.js';

/** A value is wrong whatever the state of the data. The web layer answers 400. */
export class ValidationError extends Error {
  constructor(field, key) {
    super(`${field} is invalid`);
    this.field = field;
    this.key = key;
  }
}

// 0.1.1 passed only the field, and the web layer picked the text. The two
// keys it stood for are kept as the defaults, so `new ConflictError('short')`
// still means what it did.
const DEFAULT_CONFLICT_KEYS = { email: 'error.member_exists', short: 'error.short_taken' };

/** The data is in a state that refuses this write. The web layer answers 409. */
export class ConflictError extends Error {
  constructor(field, key = DEFAULT_CONFLICT_KEYS[field]) {
    // A conflict without a key would reach a person as no text at all.
    if (!key) throw new TypeError(`ConflictError(${field}) needs an i18n key`);
    super(`${field} is taken`);
    this.field = field;
    this.key = key;
  }
}

/**
 * The booking is in a month that has been closed. It is not a typing mistake
 * (400) and not a stale page (409): nothing the caller can change about the
 * request makes it work. The web layer answers 423.
 */
export class LockedError extends Error {
  constructor(field, key) {
    if (!key) throw new TypeError(`LockedError(${field}) needs an i18n key`);
    super(`${field} is in a closed month`);
    this.field = field;
    this.key = key;
  }
}

/** The version the caller edited is not the stored one any more. 409 with `current`. */
export class StaleError extends Error {
  constructor(current) {
    super('version is stale');
    this.field = 'version';
    this.key = 'error.version.stale';
    this.current = current;
  }
}

/** There is no such row, or no such active member. 404. */
export class NotFoundError extends Error {
  constructor() {
    super('not found');
  }
}

/** The caller is a member but not an administrator. 403. */
export class ForbiddenError extends Error {
  constructor() {
    super('forbidden');
    this.key = 'error.forbidden';
  }
}

/**
 * Every i18n key the store (and the shared split module) can answer with.
 * A test compares this list with the keys written in the sources, and the
 * text files of the web layer are tested against it for completeness.
 */
export const ERROR_KEYS = [...new Set([
  ...SPLIT_ERROR_KEYS,
  ...PERIOD_ERROR_KEYS,
  ...REPEAT_ERROR_KEYS,
  // members
  'error.name',
  'error.name_chars',
  'error.name_taken',
  'error.short',
  'error.language',
  'error.member.email',
  'error.member_exists',
  'error.short_taken',
  'error.member.has_bookings',
  'error.member.has_sign_in',
  'error.member.role',
  'error.member.self',
  'error.member.stay_day',
  'error.member.stay_order',
  'error.admin.last',
  'error.forbidden',
  // households
  'error.household.name',
  // every write that takes a version
  'error.version.missing',
  'error.version.stale',
  // expenses and settlements
  'error.booking.client_id',
  'error.booking.saved_before',
  'error.expense.purpose',
  'error.settlement.amount',
  'error.day.invalid',
  'error.day.closed',
  'error.day.future',
  'error.expense.category',
  'error.expense.deleted',
  'error.expense.not_deleted',
  'error.expense.locked',
  'error.expense.part_payer',
  'error.split.member',
  'error.settlement.from_member',
  'error.settlement.to_member',
  'error.settlement.way',
  'error.settlement.same_member',
  'error.settlement.deleted',
  'error.settlement.not_deleted',
  'error.settlement.locked',
  // pictures
  'error.picture.empty',
  'error.picture.size',
  'error.picture.type',
  'error.picture.switch',
  // the payee account of the QR bill
  'error.account.iban',
  'error.account.iban_country',
  'error.account.iban_qr',
  'error.account.name',
  'error.account.street',
  'error.account.number',
  'error.account.postal_code',
  'error.account.town',
  'error.account.country',
  'error.account.amount',
  'error.account.amount_over',
  'error.account.amount_cap',
  // receipt photos
  'error.receipt.empty',
  'error.receipt.size',
  'error.receipt.type',
  'error.receipt.unreadable',
  'error.receipt.dimensions',
  'error.receipt.quota',
  // events
  'error.event.title',
  'error.event.place',
  'error.event.note',
  'error.event.day',
  'error.event.span',
  'error.event.time',
  'error.event.time_order',
  'error.event.recurrence',
  'error.event.until',
  'error.event.repeat_span',
  'error.event.members',
  'error.event.window',
  'error.event.deleted',
  'error.event.not_deleted',
  'error.event.category',
  'error.event.reason',
  'error.event.skip_day',
  'error.event.skip_limit',
  'error.event.skipped',
  'error.event.not_skipped',
  // shopping list
  'error.list.text',
  'error.list.note',
  'error.list.finish',
  'error.list.removed',
  'error.list.not_removed',
  'error.list.exists',
  'error.list.full',
  // chores, waste collection and the household notes
  'error.chore.name',
  'error.chore.note',
  'error.chore.members',
  'error.chore.start',
  'error.chore.full',
  'error.chore.deleted',
  'error.chore.not_deleted',
  'error.chore.paused',
  'error.chore.not_paused',
  'error.chore.week',
  'error.chore.action',
  'error.chore.to',
  'error.chore.same',
  'error.chore.skipped',
  'error.chore.done',
  'error.chore.handed',
  'error.chore.future',
  'error.chore.nobody',
  'error.waste.kind',
  'error.waste.label',
  'error.waste.day',
  'error.waste.every',
  'error.waste.until',
  'error.waste.window',
  'error.waste.full',
  'error.waste.deleted',
  'error.waste.not_deleted',
  'error.notes.body',
  // Web Push
  'error.push.endpoint',
  'error.push.keys',
  'error.push.kinds',
  // start balance
  'error.start.month',
  'error.start.balances',
  'error.start.sum',
  'error.start.locked',
  'error.start.future',
  'error.start.past',
  'error.start.after_booking',
  // month close
  'error.close.month',
  'error.close.stale',
  'error.close.not_ended',
  'error.reopen.nothing',
  'error.reopen.booked',
  // repeating entries
  'error.repeat.kind',
  'error.repeat.ended',
  'error.repeat.paused',
  'error.repeat.not_paused',
  'error.repeat.booked',
  'error.repeat.flag',
  'error.repeat.approx_fixed',
  'error.repeat.expense_only',
  'error.repeat.waiting',
  'error.repeat.waiting_end',
  'error.repeat.not_approx',
  'error.repeat.not_waiting',
  'error.repeat.due_day',
  // the standard split
  'error.split_default.members',
  // budgets
  'error.budget.month',
  'error.budget.items',
  'error.budget.category',
  'error.budget.amount',
  // reads
  'error.ledger.month',
  'error.ledger.year',
])];
