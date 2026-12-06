# 6. The ledger model

## Context

0.2.0 brings expenses, settlements and a balance. The two people who share a
flat will trust the app only if the balance is right after every edit, delete
and retry. The household is small, one process writes, and every release is
deployed at once, so a schema mistake is paid for in a migration on a live
database. Migration 2 is frozen once it ships.

## Decision

**The balance is always computed, never stored.** `ledger.balances()` adds up
the carry of the open month, what each person paid, their shares and their
settlements, over live rows from the first day of the open month. No table
holds a balance, so an edit, a delete or a restore cannot leave one behind
that disagrees with the rows. Only a start balance is stored as a carry row,
and from 0.5.0 the carry of a closed month, which is locked. `ledger.check()`
recomputes the sums and names any row that does not fit.

**A delete is soft.** It sets `deleted_at` and bumps the version. Money rows
are never removed, so a wrong delete can be undone with a restore that keeps
the id and the history. A restore meets the rules of a create again, so it
cannot bring a person who left back into the books.

**The people who take part are stored with the split.** The `split` column
holds the mode and the member ids, and `share` holds the amounts the server
computed. An edit years later sends back the stored participants. It does not
pull in whoever is active by then, and it does not drop somebody who has since
left. A payer or participant who is inactive is accepted on an edit only when
the stored row already had them.

**A create carries a client id.** The browser makes one id per form and sends
it again on a retry. A repeat by the same member returns the stored row and
writes nothing, so a double tap or an answer lost on the way cannot book
twice. The unique index is per author, so another member's identical id is
another booking. A NULL author, which is the system from 0.5.0, never
collides in an index, so the lookup in the write is the guard there. The id
never leaves the store: it is in no export, no history row and no answer.

**Growing lists are checked in code, not in CHECK constraints.** Category,
way, history action and carry source change with the releases, and SQLite
cannot alter a CHECK without rebuilding the table, which the migration runner
cannot do with foreign keys on. The stores hold the lists (`CATEGORIES`,
`WAYS`) and the tests pin them. The schema keeps only bounds that will hold
for good: a real calendar day, valid JSON, a size limit, `from <> to`. The new
tables are `STRICT`, so a float cannot be stored as an amount. `created_by`
may be NULL for the system, and an expense amount may become negative later.

**The history is append-only.** Every write puts one row in `op` in the same
transaction, with the whole row before and after, the shares and the parsed
split. Triggers refuse an UPDATE or DELETE on `op`. A trigger also refuses a
booking whose day lies before the first day of the open month, whether it is
an insert, an edit or a soft delete, so the lock holds even for a write that
skips the stores. `op.member_id` has no foreign key, so a person who is
removed can stay in the history. No address is ever written to it.

Writes check a `version` and answer with a stale error that names the stored
one. Dates follow the household's time zone, not UTC.

## Consequences

- A balance costs a query over the open month on every read. At this size
  that is a few milliseconds.
- A closed month, from 0.5.0, will need its carry stored. That one value is
  written once and the month is locked.
- A removed member's id can be reused by the next person added, because the
  `member` table of migration 1 has no AUTOINCREMENT. Old history rows by
  that id would then look like the new person's. Removal is refused while
  anything refers to the person, which keeps this rare.
- The stores know no texts. They throw errors that carry an i18n key, and
  `ERROR_KEYS` lists every key so the text files can be tested for completeness.
- A list that grows needs a test beside it, because the schema no longer
  catches a typo.
