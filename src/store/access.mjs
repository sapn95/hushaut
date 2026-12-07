// The one store that is not bound to a household: who belongs where, and
// making a household. It never returns an address. It does not know
// `ALLOWED_EMAILS` either: the caller has decided that an address may start a
// household before it calls `createHousehold`.
import { monthOf, todayIn, cleanText, nextMemberId, writeOp } from './shared.mjs';
import { ValidationError } from './errors.mjs';
import { checkedEmail, validateMember } from './members.mjs';

export function createAccess(db, { timeZone }) {
  /**
   * `[{ household, name, member, role }]`, by household id, for every household
   * in which the address has an active member. `household` and `member` are
   * ids, `name` is the household's name.
   */
  function memberships(email) {
    const address = String(email).trim().toLowerCase();
    return db.all(
      `SELECT h.id AS household, h.name AS name, m.id AS member, m.role AS role
         FROM member_email e
         JOIN member m ON m.id = e.member_id AND m.household_id = e.household_id
         JOIN household h ON h.id = e.household_id
        WHERE e.email = ? AND m.active = 1
        ORDER BY h.id`,
      address,
    );
  }

  /**
   * The active member behind `email` in household `householdId` and the
   * household, or undefined (no such member, or an inactive one).
   */
  function membership(email, householdId) {
    if (!Number.isSafeInteger(householdId)) return undefined;
    const address = String(email).trim().toLowerCase();
    const row = db.get(
      `SELECT m.id, m.name, m.short, m.language, m.active, m.version, m.role, h.id AS household_id, h.name AS household_name,
              (SELECT p.etag FROM member_picture p WHERE p.member_id = m.id AND p.household_id = m.household_id) AS picture
         FROM member_email e
         JOIN member m ON m.id = e.member_id AND m.household_id = e.household_id
         JOIN household h ON h.id = e.household_id
        WHERE e.email = ? AND e.household_id = ? AND m.active = 1`,
      address, householdId,
    );
    if (!row) return undefined;
    return {
      member: { id: row.id, name: row.name, short: row.short, language: row.language, active: row.active, version: row.version, role: row.role, picture: row.picture },
      household: { id: row.household_id, name: row.household_name },
    };
  }

  /**
   * Starts a household for `email`: the household (both months are the month
   * of `now` in the zone), its first member as administrator with the address,
   * and two history rows with that member as the actor. One transaction.
   * Returns `{ household, member }` (ids). There is no limit on how many an
   * address may start.
   */
  function createHousehold({ email, household, name, short, language }, now) {
    const title = cleanText(household, 40);
    if (title === null) throw new ValidationError('household', 'error.household.name');
    const checked = validateMember({ name, short, language });
    if (!checked.ok) throw new ValidationError(checked.field, checked.error);
    const address = checkedEmail(email);
    const person = checked.value;
    return db.transaction(() => {
      const month = monthOf(todayIn(now, timeZone));
      const householdId = Number(db.run(
        'INSERT INTO household (name, start_month, open_month, created_at) VALUES (?, ?, ?, ?)',
        title, month, month, now.toISOString(),
      ).lastInsertRowid);
      const memberId = nextMemberId(db);
      db.run(
        "INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (?, ?, ?, ?, ?, 'admin', ?)",
        memberId, householdId, person.name, person.short, person.language, now.toISOString(),
      );
      db.run('INSERT INTO member_email (household_id, email, member_id) VALUES (?, ?, ?)', householdId, address, memberId);
      const ctx = { by: memberId, now };
      writeOp(db, householdId, ctx, { entity: 'household', entityId: householdId, action: 'create', after: { name: title } });
      writeOp(db, householdId, ctx, { entity: 'member', entityId: memberId, action: 'create', after: { ...person, active: 1, role: 'admin' } });
      return { household: householdId, member: memberId };
    });
  }

  return { memberships, membership, createHousehold };
}
