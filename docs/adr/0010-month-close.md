# 10. The month close

## Context

The books have had an open month since 0.2.0: a booking before its first day is
refused, and the balance is the carry of the open month plus the bookings from
its first day on. Nothing moved the open month. 0.12.0 does.

## Decision

**Closing writes the carry and moves the month, in one transaction.** The
carry of the next month is the balance of every member at the end of the closed
month (source `close`, one row per member with a balance, the sum is 0), and `open_month`
moves forward by one. The balance at the end of a month counts the rows dated
before the first day of the next month only (`ledger.balances({ before })`): a
booking dated later, up to tomorrow, is not part of it. Only the open month can
be closed, and only once its last day is over in the household's zone.

**The month the page showed is the version.** Both writes quote it
(`{ month }`). A second click, a second tab and a replayed request name a
month that is not the open one any more and get a 409 with nothing written.

**A closed month answers 423.** A new booking, an edit that moves a booking in,
an edit, a delete or a restore in a closed month is a `LockedError`, which the
dispatcher answers with 423 and a text that says the month is closed. Before
0.12.0 this was a 400 (new, moved) and a 409 (stored). The SQL triggers of
migration 2 already refused a row dated before the open month. Migration 10
adds the two they left open: the shares of such an expense, and the carry rows
of a month before the open one. A close writes the carry of a month after the
open one and a reopen deletes the carry of the open month, so neither meets the
lock.

**A settlement entered late and a repeating booking due in a closed month are
dated on the first open day.** A payment typed in after its month was closed
happened, and the balance has to show it, so `settlements.create` moves its day
to the first open day (moving a settlement into a closed month is still
refused). The same rule holds for a repeating settlement and for a repeating
expense: the plan is silent on an expense, and dropping it would lose
money somebody owes. The key stays the nominal due day, so a day is never
booked twice, and the period of a rent paid ahead still comes from the nominal
month. A due day from before the entry was made is not booked, as before: the
bound reaches back to the day of its creation and no further. The close books
what is due first, so the carry holds it.

**Reopening the latest closed month needs a quiet open month.** It deletes the
carry rows with source `close` of the open month and moves `open_month` back.
It is refused when somebody entered a live booking dated in the open month or
after it. A booking of a repeating entry does not count, because nobody entered
it and it keeps its place, and a deleted one does not count, because nobody can
see it. A reopen with bookings in later months would keep the balance too, but
those months were used as closed books, and the plan says to refuse it.

**The balance does not change.** A close moves the starting point and nothing
else: the balance after it is the same number before it, after it and after a
reopen, on the overview, the statement, the settle-up, the export (its carry
rows and `open_month` are all a reader needs) and the year view. A test over
periods, a fixed split, repeating entries and settlements proves it.

## Consequences

- A client that handled 400 for a day in a closed month (nothing in this
  repository did) must handle 423. The page scripts show the answer's text for
  any status.
- The export carries `carry` and `household.open_month`. There is no import.
- The statement says "Startsaldo" in the first month and "Übertrag aus
  {month}" after a close, as its first line.
- A close writes a carry row only for a member with a balance. A member with no
  booking and a zero balance can still be removed, and one with a carry row
  cannot: the carry refers to them.
