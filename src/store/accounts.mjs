// The payee account of a member: the IBAN, the holder and an address, which
// the QR bill on the settle page is written from (docs/adr/0016). It is the
// most sensitive thing the app keeps besides the household notes, so the rules
// are narrow and live in this one file:
//
// - Only the person writes or removes their own account. No administrator
//   does, and no call takes a member id to write for.
// - Only the owner reads it whole, for their own settings page (`own`). It is
//   in no list, no JSON read, no export, no log line and no history text.
//   The history says that an account was set, changed or removed, and
//   nothing else.
// - Somebody else gets it only through `open`/`bill`: a member of the same
//   household who owes that person money now. No other reason opens it, and
//   a person who has no account, is not owed, is no longer active, or is in
//   another household all get the same NotFoundError.
//
// The account is stored in the clear in `member_account`, so the dump holds
// it. The dump is the database, as for the pictures and the notes.
import { MAX_AMOUNT } from '../../public/lib/money.js';
import { checkAccount } from '../../public/lib/qrbill.js';
import { ForbiddenError, NotFoundError, ValidationError } from './errors.mjs';
import { checkContext, checkVersion, isActiveMember, requireId, writeOp } from './shared.mjs';

/** The fields of a stored row as the account the bill is made from. */
const accountOf = row => ({
  iban: row.iban,
  name: row.name,
  street: row.street,
  number: row.house_number,
  postalCode: row.postal_code,
  town: row.town,
  country: row.country,
});

export function createAccounts(db, { householdId, ledger }) {
  /** The version the caller edited: a whole number from 0 (nothing saved yet), or a ValidationError. */
  function sentVersion(input) {
    const version = input?.version;
    if (!Number.isSafeInteger(version) || version < 0) throw new ValidationError('version', 'error.version.missing');
    return version;
  }

  const versionOf = memberId => db.get('SELECT account_version AS version FROM member WHERE id = ? AND household_id = ?', memberId, householdId).version;
  const rowOf = memberId => db.get(
    `SELECT iban, name, street, house_number, postal_code, town, country FROM member_account WHERE household_id = ? AND member_id = ?`,
    householdId, memberId,
  );

  /** The writing person, or a ForbiddenError for the system: nobody writes an account but its owner. */
  function owner(ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null) throw new ForbiddenError();
    return ctx.by;
  }

  /**
   * The account of the person in `ctx`, for their own settings page:
   * `{ account, version }`, `account` null when they have none. There is no
   * way to name another member here.
   */
  function own(ctx) {
    const me = owner(ctx);
    const row = rowOf(me);
    return { account: row ? accountOf(row) : null, version: versionOf(me) };
  }

  /**
   * Sets or replaces the account of the person writing. `input` is `{
   * version, iban, name, street, number, postal_code, town, country }`;
   * `version` is the one the page read (0 while there is none). Every field is
   * checked by `checkAccount` (a ValidationError on the field, with an
   * `error.account.*` key from `checkAccount`). Saving what is stored writes nothing. Returns
   * `{ version, changed }`.
   */
  function set(input, ctx) {
    const me = owner(ctx);
    const sent = sentVersion(input);
    const checked = checkAccount(input);
    if (!checked.ok) throw new ValidationError(checked.field, checked.key);
    const a = checked.account;
    return db.transaction(() => {
      checkVersion(versionOf(me), sent);
      const had = rowOf(me);
      if (had && JSON.stringify(accountOf(had)) === JSON.stringify(a)) return { version: sent, changed: false };
      db.run(
        `INSERT INTO member_account (household_id, member_id, iban, name, street, house_number, postal_code, town, country, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (household_id, member_id) DO UPDATE SET iban = excluded.iban, name = excluded.name, street = excluded.street,
           house_number = excluded.house_number, postal_code = excluded.postal_code, town = excluded.town, country = excluded.country, updated_at = excluded.updated_at`,
        householdId, me, a.iban, a.name, a.street, a.number, a.postalCode, a.town, a.country, ctx.now.toISOString(),
      );
      db.run('UPDATE member SET account_version = account_version + 1 WHERE id = ? AND household_id = ?', me, householdId);
      // The row says that it was set or changed, and not to what.
      writeOp(db, householdId, ctx, { entity: 'member', entityId: me, action: had ? 'account_change' : 'account_set' });
      return { version: sent + 1, changed: true };
    });
  }

  /**
   * Removes the account of the person writing, for good: the bill is gone
   * with it at once. With none stored nothing is written. Returns `{ removed,
   * version }`.
   */
  function remove(input, ctx) {
    const me = owner(ctx);
    const sent = sentVersion(input);
    return db.transaction(() => {
      checkVersion(versionOf(me), sent);
      const { changes } = db.run('DELETE FROM member_account WHERE household_id = ? AND member_id = ?', householdId, me);
      if (changes === 0) return { removed: false, version: sent };
      db.run('UPDATE member SET account_version = account_version + 1 WHERE id = ? AND household_id = ?', me, householdId);
      writeOp(db, householdId, ctx, { entity: 'member', entityId: me, action: 'account_remove' });
      return { removed: true, version: sent + 1 };
    });
  }

  /**
   * What `debtor` may pay `creditor` by bill right now: `{ owed, account }`,
   * `owed` in whole Rappen. This is the one rule that lets a member see
   * somebody else's account: both are active members of this household, they
   * are two people, the creditor has an account, and the balance as of now
   * says that the debtor owes the creditor something. A closed month does not
   * matter: the balance is the one the settle page shows. Anything else is a
   * NotFoundError, the same one for every reason.
   */
  function open(creditor, debtor) {
    requireId(creditor);
    requireId(debtor);
    if (creditor === debtor || !isActiveMember(db, householdId, creditor) || !isActiveMember(db, householdId, debtor)) throw new NotFoundError();
    const owed = ledger.transfers().find(t => t.from === debtor && t.to === creditor)?.amount ?? 0;
    if (owed === 0) throw new NotFoundError();
    const row = rowOf(creditor);
    if (!row) throw new NotFoundError();
    return { owed, account: accountOf(row) };
  }

  /**
   * `open` with the amount of the bill: `amount` in whole Rappen, or null for
   * everything that is owed, up to `MAX_AMOUNT`. It can never be more than is
   * owed (`error.account.amount_over`), more than `MAX_AMOUNT`, the most one
   * settlement holds (`error.account.amount_cap`), or less than one Rappen
   * (`error.account.amount`), each a ValidationError on `amount`. Returns `{
   * owed, amount, account }`.
   */
  function bill({ creditor, debtor, amount = null }) {
    const { owed, account } = open(creditor, debtor);
    if (amount !== null && (!Number.isSafeInteger(amount) || amount < 1)) throw new ValidationError('amount', 'error.account.amount');
    if (amount !== null && amount > owed) throw new ValidationError('amount', 'error.account.amount_over');
    // One bill is never for more than one settlement may hold, so that what was paid can be recorded in one go.
    if (amount !== null && amount > MAX_AMOUNT) throw new ValidationError('amount', 'error.account.amount_cap');
    return { owed, amount: amount ?? Math.min(owed, MAX_AMOUNT), account };
  }

  /**
   * The ids of the people `debtor` can pay by QR bill now, without any of
   * their data: the settle page shows the button for them and nothing else.
   */
  function payableBy(debtor) {
    const ids = [];
    for (const { from, to } of ledger.transfers()) {
      if (from !== debtor) continue;
      try {
        open(to, debtor);
        ids.push(to);
      } catch (err) {
        if (!(err instanceof NotFoundError)) throw err;
      }
    }
    return ids;
  }

  return { own, set, remove, open, bill, payableBy };
}
