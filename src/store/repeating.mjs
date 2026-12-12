// Repeating entries: the rent every month, a flatmate's standing order. An
// entry is not a booking. The app books each due day of it as an ordinary
// expense or settlement that links back by `repeating_id` and `due_day`, and
// SQL allows one such booking per entry and due day. Booking is idempotent: it
// looks at the rows first, and the unique index is the net under it.
import { MAX_AMOUNT } from '../../public/lib/money.js';
import { addMonths, dayFromNumber, dayNumber, isDay } from '../../public/lib/period.js';
import { bookingPeriod, checkPeriodOf, checkSchedule, dueBookings } from '../../public/lib/repeat.js';
import { computeShares, normalizeSplit } from '../../public/lib/split.js';
import { ConflictError, NotFoundError, ValidationError } from './errors.mjs';
import { CATEGORIES, loadExpense } from './expenses.mjs';
import { loadSettlement, WAYS } from './settlements.mjs';
import {
  checkContext, checkVersion, cleanText, insertShares, isActiveMember, parseOp, readStays, requireHousehold, requireId, requireVersion, todayIn, writeOp,
} from './shared.mjs';

const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/;

const COLUMNS = `id, kind, purpose, amount, category, paid_by, split, from_member, to_member, way, first_day, last_day,
  day_of_month, interval_months, weekend, period_of, approx, direct, paused, skip_before, ended_at, version, created_by, created_at`;

/** The schedule fields: they cannot change once a booking exists, or a new day of the month would book twice in one month. */
const SCHEDULE = ['first_day', 'day_of_month', 'interval_months'];

/** The status a page shows: running, paused, or ended (it stops on its last day). */
const statusOf = row => (row.ended_at ? 'ended' : row.paused ? 'paused' : 'active');

/** A stored row as a caller sees it, without the computed fields. */
function present(row) {
  return { ...row, split: row.split === null ? null : JSON.parse(row.split), status: statusOf(row) };
}

export function createRepeating(db, { householdId, timeZone }) {
  const load = id => {
    const row = db.get(`SELECT ${COLUMNS} FROM repeating WHERE id = ? AND household_id = ?`, id, householdId);
    return row ? present(row) : undefined;
  };

  /** The days that already hold a booking (a deleted one too), by kind. */
  const bookedDays = entry => db.all(
    `SELECT DISTINCT due_day FROM ${entry.kind} WHERE household_id = ? AND repeating_id = ? ORDER BY due_day`, householdId, entry.id,
  ).map(row => row.due_day);

  /**
   * The first day a booking of `entry` can be made on: the open month, or the
   * resume day. The first day of the entry is not in it: it bounds the nominal
   * due day (in `dueBookings`), and a weekend rule may book a due day on the
   * first day itself a day or two earlier.
   */
  function earliest(entry) {
    let lo = `${requireHousehold(db, householdId).open_month}-01`;
    if (entry.skip_before && entry.skip_before > lo) lo = entry.skip_before;
    return lo;
  }

  /**
   * The first day a due day may be booked from, by its own day. It reaches
   * back before the open month, to the day the entry was made, so that a due
   * day that fell in a month which has been closed since (a person was
   * inactive then, or the hourly run had not come yet) is not lost: it is
   * booked on the first open day, see `bookEntry`. A due day from before the
   * entry existed was never due, one from before the start month is in the
   * start balance, and one from before a resume or a change of the schedule
   * is dropped (`skip_before`, see `update`).
   */
  function bookFrom(entry) {
    const { open_month: openMonth, start_month: startMonth } = requireHousehold(db, householdId);
    const open = `${openMonth}-01`;
    const created = new Date(entry.created_at);
    // A row whose creation time does not read starts at the open month, as before this rule.
    const made = Number.isNaN(created.getTime()) ? open : todayIn(created, timeZone);
    let lo = made < open ? made : open;
    if (lo < `${startMonth}-01`) lo = `${startMonth}-01`;
    return entry.skip_before && entry.skip_before > lo ? entry.skip_before : lo;
  }

  /** The day an entry was ended on in the household's zone, or null. What fell due up to it was booked or reported then, and is not taken up again. */
  const endedOn = entry => (entry.ended_at ? todayIn(new Date(entry.ended_at), timeZone) : null);

  /**
   * The due days of an approximate entry that wait for their amount on `today`,
   * oldest first: `[{ due_day, day }]`. A due day waits when it is due (its
   * booking day, after the weekend rule, is not after today), has no row yet
   * and the entry is not paused. An ended entry keeps the days after the day it
   * ended on, up to its last day: it was ended with a future end date, and those
   * days still need their amount. Nothing is stored for it, so
   * a day that is never answered stays here, and cannot be listed twice.
   */
  function waitingDays(entry, today) {
    if (entry.kind !== 'expense' || !entry.approx || entry.paused) return [];
    const have = new Set(bookedDays(entry));
    const ended = endedOn(entry);
    return dueBookings(entry, bookFrom(entry), today).filter(b => !have.has(b.due_day) && !(ended && b.day <= ended));
  }

  /** The entry with what a page needs: how many days are booked, and the day of the next booking (after the weekend rule) that has none. */
  function withCounts(entry) {
    const booked = bookedDays(entry);
    let next = null;
    if (!entry.paused) {
      // A weekend rule books up to two days before the nominal first day, so the search starts three days early.
      const reach = dayFromNumber(dayNumber(entry.first_day) - 3);
      const open = earliest(entry);
      const lo = reach > open ? reach : open;
      // The search window ends at the last supported day, not in year 10000, which does not read as a day.
      const far = addMonths(lo.slice(0, 7), 25);
      next = dueBookings(entry, lo, far.length > 7 ? '9999-12-31' : `${far}-28`).find(b => !booked.includes(b.due_day))?.day ?? null;
    }
    return { ...entry, booked: booked.length, next_due: next };
  }

  /** The entry, ended ones included, or NotFoundError. */
  function get(id) {
    const entry = load(requireId(id));
    if (!entry) throw new NotFoundError();
    return withCounts(entry);
  }

  /** Every entry of the household, oldest first, with `booked` and `next_due`. */
  function list() {
    return db.all(`SELECT ${COLUMNS} FROM repeating WHERE household_id = ? ORDER BY id`, householdId).map(row => withCounts(present(row)));
  }

  /** A yes/no field of a template: absent, null, false and 0 are no; true and 1 are yes. */
  function flag(fields, field) {
    const value = fields[field];
    if (value === undefined || value === null || value === false || value === 0) return 0;
    if (value === true || value === 1) return 1;
    throw new ValidationError(field, 'error.repeat.flag');
  }

  /**
   * The fields of an expense or settlement entry, checked. `stored` is the row
   * an update changes: a person who is inactive now is accepted when the stored
   * entry already named them. Throws a ValidationError for the first wrong field.
   */
  function checkFields(kind, fields, stored) {
    const { amount } = fields;
    const named = (id, field) => stored && stored[field] === id;
    const out = { kind, purpose: '', category: null, paid_by: null, split: null, from_member: null, to_member: null, way: null, period_of: null, approx: 0, direct: 0 };
    const approx = flag(fields, 'approx');
    const direct = flag(fields, 'direct');
    if (kind === 'expense') {
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT) throw new ValidationError('amount', 'error.expense.amount');
      const purpose = cleanText(fields.purpose, 80);
      if (purpose === null) throw new ValidationError('purpose', 'error.expense.purpose');
      if (!CATEGORIES.includes(fields.category)) throw new ValidationError('category', 'error.expense.category');
      const split = normalizeSplit(fields.split);
      if (!split.ok) throw new ValidationError('split', split.key);
      // Each person pays their own part, so nobody pays for the others: the one who is booked as payer only takes the rounding leftover, and is the first of the people named.
      const paidBy = direct ? split.split.members[0] : fields.paid_by;
      if (!isActiveMember(db, householdId, paidBy) && !named(paidBy, 'paid_by')) throw new ValidationError('paid_by', 'error.expense.paid_by');
      // A typed amount cannot follow an estimate that changes with every bill.
      if (approx && split.split.mode === 'fixed') throw new ValidationError('split', 'error.repeat.approx_fixed');
      const computed = computeShares({ amount, paidBy, split: split.split });
      if (!computed.ok) throw new ValidationError('split', computed.key);
      for (const member of split.split.members) {
        if (!isActiveMember(db, householdId, member) && !stored?.split.members.includes(member)) throw new ValidationError('split', 'error.split.member');
      }
      // Which time each booking is for. Only an expense has one.
      const periodOf = checkPeriodOf(fields.period_of);
      if (!periodOf.ok) throw new ValidationError('period_of', periodOf.key);
      Object.assign(out, { purpose, category: fields.category, paid_by: paidBy, split: JSON.stringify(split.split), period_of: periodOf.value, approx, direct });
    } else {
      if (approx || direct) throw new ValidationError(approx ? 'approx' : 'direct', 'error.repeat.expense_only');
      const { from_member: from, to_member: to } = fields;
      if (!isActiveMember(db, householdId, from) && !named(from, 'from_member')) throw new ValidationError('from_member', 'error.settlement.from_member');
      if (!isActiveMember(db, householdId, to) && !named(to, 'to_member')) throw new ValidationError('to_member', 'error.settlement.to_member');
      if (from === to) throw new ValidationError('to_member', 'error.settlement.same_member');
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT) throw new ValidationError('amount', 'error.settlement.amount');
      if (!WAYS.includes(fields.way)) throw new ValidationError('way', 'error.settlement.way');
      // A label is optional here: "standing order of Mara".
      const label = fields.purpose === undefined || fields.purpose === '' ? '' : cleanText(fields.purpose, 80);
      if (label === null) throw new ValidationError('purpose', 'error.expense.purpose');
      Object.assign(out, { purpose: label, from_member: from, to_member: to, way: fields.way });
    }
    const schedule = checkSchedule(fields);
    if (!schedule.ok) throw new ValidationError(schedule.field, schedule.key);
    return { ...out, amount, ...schedule.schedule };
  }

  /** The fields of a stored entry in the shape `checkFields` reads. */
  const fieldsOf = entry => ({ ...entry });

  /**
   * Writes the expense bookings of one due day of an expense entry: one
   * expense, or for a direct entry one per person whose part is above zero,
   * each paid by that person for that person alone, so that the month view
   * counts them and the balance does not move. `day` is the day the rows are
   * dated. Returns `{ ids }`, or `{ key }` when the people of the entry are
   * not active any more or the split does not work out: nothing is written
   * then. The caller is inside a transaction and has checked that the due day
   * has no row. `author` is the person who entered the amount (`confirm`);
   * the clock books as the system, so it is null then.
   */
  function bookExpense(entry, dueDay, day, ctx, author = null) {
    const split = entry.split;
    const problem = !isActiveMember(db, householdId, entry.paid_by) ? 'error.expense.paid_by'
      : split.members.some(member => !isActiveMember(db, householdId, member)) ? 'error.split.member' : null;
    if (problem) return { key: problem };
    // The period this booking is for (rent paid ahead), and the stays that weigh it: read as they are on the day of booking, like a hand-made expense.
    // From the nominal month, not from the day the weekend rule moved the booking to.
    const period = bookingPeriod(dueDay, entry.period_of);
    const stays = period ? readStays(db, householdId, split.members) : undefined;
    // A direct entry first cuts the amount between the people, the period and the stays weighing it as for any expense, then each part is an expense of its own.
    const parts = entry.direct
      ? (() => {
        const cut = computeShares({ amount: entry.amount, paidBy: entry.paid_by, split, period, stays });
        return cut.ok ? cut.shares.filter(share => share.amount > 0).map(share => ({ member: share.member, amount: share.amount, paidBy: share.member, split: { mode: 'equal', members: [share.member] } })) : cut;
      })()
      : [{ member: 0, amount: entry.amount, paidBy: entry.paid_by, split }];
    if (!Array.isArray(parts)) return { key: parts.key };
    const rows = [];
    for (const part of parts) {
      const computed = computeShares({ amount: part.amount, paidBy: part.paidBy, split: part.split, period, stays });
      if (!computed.ok) return { key: computed.key };
      rows.push({ part, computed });
    }
    const ids = [];
    for (const { part, computed } of rows) {
      const { lastInsertRowid } = db.run(
        `INSERT INTO expense (household_id, amount, purpose, day, category, paid_by, split, period_from, period_to, repeating_id, due_day, repeat_part, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        householdId, part.amount, entry.purpose, day, entry.category, part.paidBy, JSON.stringify(part.split), period?.from ?? null, period?.to ?? null, entry.id, dueDay, part.member, author, ctx.now.toISOString(),
      );
      const id = Number(lastInsertRowid);
      insertShares(db, id, computed.shares, stays);
      writeOp(db, householdId, ctx, { entity: 'expense', entityId: id, action: 'create', after: loadExpense(db, householdId, id) });
      ids.push(id);
    }
    return { ids };
  }

  /**
   * Books the due days of one entry that are on or before `upTo`, and have no
   * row yet. The caller is inside a transaction and has checked that the
   * entry is not paused. A due day whose people are not active any more is
   * reported in `blocked` and tried again next time. An ended entry is the
   * exception: what was due up to the day it was ended was reported then, and
   * is not booked later, when the person comes back. Returns `{ booked, blocked }`.
   */
  function bookEntry(entry, upTo, ctx) {
    const booked = [];
    const blocked = [];
    const have = new Set(bookedDays(entry));
    const ended = endedOn(entry);
    // `dueDay` is the nominal day and the key of the booking; `day` is where the weekend rule puts it.
    const firstOpen = `${requireHousehold(db, householdId).open_month}-01`;
    for (const { due_day: dueDay, day: due } of dueBookings(entry, bookFrom(entry), upTo)) {
      if (have.has(dueDay) || (ended && due <= ended)) continue;
      const day = due < firstOpen ? firstOpen : due;
      if (entry.kind === 'expense') {
        // An approximate entry never books by itself: the due day waits until a person enters the amount (`confirm`).
        if (entry.approx) continue;
        const done = bookExpense(entry, dueDay, day, ctx);
        if (done.key) {
          blocked.push({ entry: entry.id, due_day: dueDay, key: done.key });
          continue;
        }
        for (const id of done.ids) booked.push({ entry: entry.id, kind: 'expense', id, due_day: dueDay });
      } else {
        if (!isActiveMember(db, householdId, entry.from_member) || !isActiveMember(db, householdId, entry.to_member)) {
          blocked.push({ entry: entry.id, due_day: dueDay, key: 'error.settlement.from_member' });
          continue;
        }
        const { lastInsertRowid } = db.run(
          `INSERT INTO settlement (household_id, from_member, to_member, amount, day, way, repeating_id, due_day, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
          householdId, entry.from_member, entry.to_member, entry.amount, day, entry.way, entry.id, dueDay, ctx.now.toISOString(),
        );
        const id = Number(lastInsertRowid);
        writeOp(db, householdId, ctx, { entity: 'settlement', entityId: id, action: 'create', after: loadSettlement(db, householdId, id) });
        booked.push({ entry: entry.id, kind: 'settlement', id, due_day: dueDay });
      }
    }
    return { booked, blocked };
  }

  /**
   * Books every due day on or before today (in the household's zone) that has
   * no booking, for every entry that is not paused: one run after a gap of
   * months catches the whole gap up, and a second run books nothing. Due days
   * before the open month are booked on its first day if the entry existed on
   * them (see `bookEntry`), those from before the entry or a resume are dropped. The rows are written by the system (`ctx.by` is null).
   * Returns `{ booked: [{ entry, kind, id, due_day }], blocked: [{ entry, due_day, key }] }`.
   */
  function bookDue(ctx) {
    checkContext(ctx, db, householdId);
    const today = todayIn(ctx.now, timeZone);
    return db.transaction(() => {
      const out = { booked: [], blocked: [] };
      for (const row of db.all(`SELECT ${COLUMNS} FROM repeating WHERE household_id = ? AND paused = 0 ORDER BY id`, householdId)) {
        const done = bookEntry(present(row), today, ctx);
        out.booked.push(...done.booked);
        out.blocked.push(...done.blocked);
      }
      return out;
    });
  }

  /**
   * Makes an entry. `input` is `{ client_id, kind, amount, first_day, ... }`:
   * for `expense` also `purpose, category, paid_by, split`, for `settlement`
   * `from_member, to_member, way` and an optional `purpose` label; optional
   * `last_day`, `day_of_month` (default: the day of `first_day`),
   * `interval_months` (1, 2, 3, 4, 6 or 12; default 1), `weekend` (`on`,
   * `before` or `after`: where a due day on a Saturday or Sunday is booked;
   * default `on`) and, for an expense,
   * `period_of` (`same` or `next`: the booking is for the calendar month of its
   * due day or the one after; absent or `none`: no period). Nothing is booked
   * here: the next `bookDue` does it. A repeat of the same `client_id` returns
   * the stored entry with `created: false`. Returns `{ entry, created }`.
   */
  function create(input, ctx) {
    checkContext(ctx, db, householdId);
    const clientId = input?.client_id;
    if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) throw new ValidationError('client_id', 'error.booking.client_id');
    if (!['expense', 'settlement'].includes(input.kind)) throw new ValidationError('kind', 'error.repeat.kind');
    return db.transaction(() => {
      const again = db.get('SELECT id FROM repeating WHERE household_id = ? AND created_by IS ? AND client_id = ?', householdId, ctx.by, clientId);
      if (again) return { entry: get(again.id), created: false };
      const f = checkFields(input.kind, input, null);
      const { lastInsertRowid } = db.run(
        `INSERT INTO repeating (household_id, kind, purpose, amount, category, paid_by, split, from_member, to_member, way,
                                first_day, last_day, day_of_month, interval_months, weekend, period_of, approx, direct, client_id, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        householdId, f.kind, f.purpose, f.amount, f.category, f.paid_by, f.split, f.from_member, f.to_member, f.way,
        f.first_day, f.last_day, f.day_of_month, f.interval_months, f.weekend, f.period_of, f.approx, f.direct, clientId, ctx.by, ctx.now.toISOString(),
      );
      const entry = get(Number(lastInsertRowid));
      writeOp(db, householdId, ctx, { entity: 'repeating', entityId: entry.id, action: 'create', after: load(entry.id) });
      return { entry, created: true };
    });
  }

  /** The stored entry for a change: version checked, and not ended. */
  function guard(id, version) {
    const stored = load(id);
    if (!stored) throw new NotFoundError();
    if (stored.ended_at) throw new ConflictError('id', 'error.repeat.ended');
    checkVersion(stored.version, version);
    return stored;
  }

  /**
   * Changes an entry. `input` is any of the fields of a create, plus
   * `version`; a field left out stays. The new values count for the due days
   * not yet booked: bookings already made are ordinary rows and stay as they
   * are. The schedule (`first_day`, `day_of_month`, `interval_months`) cannot
   * change once a due day is booked (ConflictError `error.repeat.booked`):
   * end the entry and make a new one. `kind` cannot change. Returns the entry.
   */
  function update(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = guard(id, version);
      if (input.kind !== undefined && input.kind !== stored.kind) throw new ValidationError('kind', 'error.repeat.kind');
      const f = checkFields(stored.kind, { ...fieldsOf(stored), ...input }, stored);
      const rescheduled = SCHEDULE.some(field => f[field] !== stored[field]);
      if (rescheduled && bookedDays(stored).length > 0) throw new ConflictError('first_day', 'error.repeat.booked');
      // A due day that waits for its amount is neither dropped by a new schedule nor booked by switching the estimate off.
      if ((rescheduled || (stored.approx && !f.approx)) && waitingDays(stored, todayIn(ctx.now, timeZone)).length > 0) throw new ConflictError('id', 'error.repeat.waiting');
      // An end date that lies before a waiting due day would make it vanish, and `confirm` would refuse it.
      if (f.last_day !== stored.last_day) {
        const today = todayIn(ctx.now, timeZone);
        if (waitingDays({ ...stored, last_day: f.last_day }, today).length < waitingDays(stored, today).length) throw new ConflictError('last_day', 'error.repeat.waiting_end');
      }
      // A new schedule is new from today: its due days in a closed month were never due while the entry existed, so they are dropped, not booked on the first open day.
      let skipBefore = stored.skip_before;
      const open = `${requireHousehold(db, householdId).open_month}-01`;
      if (rescheduled && (skipBefore === null || skipBefore < open)) skipBefore = open;
      db.run(
        `UPDATE repeating SET purpose = ?, amount = ?, category = ?, paid_by = ?, split = ?, from_member = ?, to_member = ?, way = ?,
                first_day = ?, last_day = ?, day_of_month = ?, interval_months = ?, weekend = ?, period_of = ?, approx = ?, direct = ?, skip_before = ?, version = version + 1
          WHERE id = ? AND household_id = ?`,
        f.purpose, f.amount, f.category, f.paid_by, f.split, f.from_member, f.to_member, f.way,
        f.first_day, f.last_day, f.day_of_month, f.interval_months, f.weekend, f.period_of, f.approx, f.direct, skipBefore, id, householdId,
      );
      const after = load(id);
      writeOp(db, householdId, ctx, { entity: 'repeating', entityId: id, action: 'update', before: stored, after });
      return get(id);
    });
  }

  /**
   * Stops booking and projecting. What fell due up to today is booked first, so
   * a due day from before the pause is not lost. `input` is `{ version }`.
   * Returns the entry with `blocked`, the due days that could not be booked
   * (an inactive person): `resume` drops them, so the caller is told.
   */
  function pause(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = guard(id, version);
      if (stored.paused) throw new ConflictError('id', 'error.repeat.paused');
      // A due day that waits for its amount would be dropped by the resume, so it has to be answered first.
      if (waitingDays(stored, todayIn(ctx.now, timeZone)).length > 0) throw new ConflictError('id', 'error.repeat.waiting');
      const { blocked } = bookEntry(stored, todayIn(ctx.now, timeZone), ctx);
      db.run('UPDATE repeating SET paused = 1, version = version + 1 WHERE id = ? AND household_id = ?', id, householdId);
      writeOp(db, householdId, ctx, { entity: 'repeating', entityId: id, action: 'pause', before: stored, after: load(id) });
      return { ...get(id), blocked };
    });
  }

  /**
   * Starts a paused entry again. The due days that passed while it was paused
   * are dropped (`skip_before` is today), not booked in a heap. `input` is `{ version }`.
   */
  function resume(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = guard(id, version);
      if (!stored.paused) throw new ConflictError('id', 'error.repeat.not_paused');
      db.run('UPDATE repeating SET paused = 0, skip_before = ?, version = version + 1 WHERE id = ? AND household_id = ?', todayIn(ctx.now, timeZone), id, householdId);
      writeOp(db, householdId, ctx, { entity: 'repeating', entityId: id, action: 'resume', before: stored, after: load(id) });
      return get(id);
    });
  }

  /**
   * Ends an entry for good: `input` is `{ version, day }`, the last day it may
   * fall due on (default: today). Due days up to that day (or today, if that is
   * earlier) that are still unbooked are booked first, unless the entry is
   * paused. An ended entry cannot be changed, paused or resumed. Returns the entry
   * with `blocked`, the due days that could not be booked (an inactive person)
   * and now never will be.
   */
  function end(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    return db.transaction(() => {
      const stored = guard(id, version);
      const today = todayIn(ctx.now, timeZone);
      const day = input.day === undefined || input.day === null || input.day === '' ? today : input.day;
      if (!isDay(day) || day < stored.first_day) throw new ValidationError('day', 'error.repeat.last_day');
      const last = stored.last_day && stored.last_day < day ? stored.last_day : day;
      // The same for an end: a waiting due day would never be asked for again.
      if (waitingDays(stored, today).length > 0) throw new ConflictError('id', 'error.repeat.waiting');
      // A due day that is blocked now is not retried once the entry is ended, so the caller is told which ones.
      const blocked = stored.paused ? [] : bookEntry({ ...stored, last_day: last }, today, ctx).blocked;
      db.run('UPDATE repeating SET last_day = ?, ended_at = ?, version = version + 1 WHERE id = ? AND household_id = ?', last, ctx.now.toISOString(), id, householdId);
      writeOp(db, householdId, ctx, { entity: 'repeating', entityId: id, action: 'end', before: stored, after: load(id) });
      return { ...get(id), blocked };
    });
  }

  /**
   * The approximate entries that wait for an amount on `now`, oldest due day
   * first: `[{ id, version, purpose, category, amount, direct, has_booked, due_day, day,
   * later }]`. One row per entry, for its oldest waiting due day, because that
   * is the one to answer first; `later` counts the due days behind it (the
   * entry was not answered for several periods), so nothing is dropped and
   * nothing piles up on the page. `amount` is the suggestion: the entry's
   * estimate, which is the amount of the last confirmation.
   */
  function waiting({ now }) {
    const today = todayIn(now, timeZone);
    const out = [];
    for (const row of db.all(`SELECT ${COLUMNS} FROM repeating WHERE household_id = ? AND approx = 1 AND paused = 0 ORDER BY id`, householdId)) {
      const entry = present(row);
      const days = waitingDays(entry, today);
      if (days.length === 0) continue;
      out.push({
        id: entry.id, version: entry.version, purpose: entry.purpose, category: entry.category, amount: entry.amount, direct: entry.direct === 1, has_booked: bookedDays(entry).length > 0,
        due_day: days[0].due_day, day: days[0].day, later: days.length - 1,
      });
    }
    return out.sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
  }

  /**
   * Books the oldest waiting due day of an approximate entry with the amount a
   * person entered. `input` is `{ version, due_day, amount }`. The booking is
   * dated on its due day (the first open day when that month is closed), and
   * the amount becomes the entry's estimate for the next one. A repeat for a
   * due day that has a booking returns it with `created: false` and writes
   * nothing, whoever entered it first. Any other day than the oldest waiting
   * one is a ConflictError (`error.repeat.not_waiting`). Returns `{ entry, booked,
   * created }`, `booked` being the expenses of the due day.
   */
  function confirm(id, input, ctx) {
    checkContext(ctx, db, householdId);
    requireId(id);
    const version = requireVersion(input);
    const dueDay = input.due_day;
    if (!isDay(dueDay)) throw new ValidationError('due_day', 'error.repeat.due_day');
    const { amount } = input;
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT) throw new ValidationError('amount', 'error.expense.amount');
    return db.transaction(() => {
      const stored = load(id);
      if (!stored) throw new NotFoundError();
      if (!stored.approx) throw new ConflictError('id', 'error.repeat.not_approx');
      const have = db.all('SELECT id FROM expense WHERE household_id = ? AND repeating_id = ? AND due_day = ? ORDER BY id', householdId, id, dueDay);
      if (have.length > 0) return { entry: get(id), booked: have.map(row => loadExpense(db, householdId, row.id)), created: false };
      checkVersion(stored.version, version);
      const next = waitingDays(stored, todayIn(ctx.now, timeZone))[0];
      if (!next || next.due_day !== dueDay) throw new ConflictError('due_day', 'error.repeat.not_waiting');
      const firstOpen = `${requireHousehold(db, householdId).open_month}-01`;
      const done = bookExpense({ ...stored, amount }, dueDay, next.day < firstOpen ? firstOpen : next.day, ctx, ctx.by);
      if (done.key) throw new ValidationError(done.key === 'error.expense.paid_by' ? 'paid_by' : 'split', done.key);
      db.run('UPDATE repeating SET amount = ?, version = version + 1 WHERE id = ? AND household_id = ?', amount, id, householdId);
      writeOp(db, householdId, ctx, { entity: 'repeating', entityId: id, action: 'confirm', before: stored, after: load(id) });
      return { entry: get(id), booked: done.ids.map(row => loadExpense(db, householdId, row)), created: true };
    });
  }

  /**
   * The due days of the entries that fall on a day from `from` to `to` (a window of at most 100 days, as the
   * calendar asks): `[{ day, due_day, id, kind, purpose, amount, approx, direct, from_member, to_member, state }]`.
   * `state` is `booked` (the due day has a row), `waiting` (approximate and due), `due` (still to come or about
   * to be booked). A paused entry, an ended one's days after its last day and a day before a resume are not due.
   */
  function dueOn({ from, to, now }) {
    if (!isDay(from) || !isDay(to) || to < from || dayNumber(to) - dayNumber(from) > 100) throw new ValidationError('from', 'error.ledger.month');
    const today = todayIn(now, timeZone);
    const out = [];
    for (const row of db.all(`SELECT ${COLUMNS} FROM repeating WHERE household_id = ? AND paused = 0 ORDER BY id`, householdId)) {
      const entry = present(row);
      // Days the booking never covers (before the entry existed, before the books began, before a resume, up to the day the entry was ended) are no due days. A day that has a row stays, wherever it lies.
      const floor = bookFrom(entry);
      const have = new Set(bookedDays(entry));
      const ended = endedOn(entry);
      for (const { due_day: dueDay, day } of dueBookings(entry, from, to)) {
        if (!have.has(dueDay) && (day < floor || (ended && day <= ended))) continue;
        const state = have.has(dueDay) ? 'booked' : entry.approx && day <= today ? 'waiting' : 'due';
        out.push({
          day, due_day: dueDay, id: entry.id, kind: entry.kind, purpose: entry.purpose, amount: entry.amount, approx: entry.approx === 1, direct: entry.direct === 1,
          from_member: entry.from_member, to_member: entry.to_member, state,
        });
      }
    }
    return out.sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
  }

  /** The bookings an entry made, oldest due day first: `[{ kind, id, due_day, deleted }]`. */
  function bookings(id) {
    const entry = load(requireId(id));
    if (!entry) throw new NotFoundError();
    const part = entry.kind === 'expense' ? ', repeat_part AS member' : ', 0 AS member';
    return db.all(
      `SELECT id, due_day, deleted_at IS NOT NULL AS deleted${part} FROM ${entry.kind} WHERE household_id = ? AND repeating_id = ? ORDER BY due_day, id`, householdId, id,
    ).map(row => ({ kind: entry.kind, id: row.id, due_day: row.due_day, deleted: row.deleted === 1, ...(row.member ? { member: row.member } : {}) }));
  }

  /** The history rows of an entry, oldest first, parsed. */
  function history(id) {
    get(id);
    return db.all("SELECT * FROM op WHERE household_id = ? AND entity = 'repeating' AND entity_id = ? ORDER BY id", householdId, id).map(parseOp);
  }

  return { create, update, pause, resume, end, bookDue, confirm, waiting, dueOn, get, list, bookings, history };
}
