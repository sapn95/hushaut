// The people of one household. A member row is one person in one household;
// the same address may sit in the member rows of several. One person can sign
// in with more than one address (a work and a private GitHub address, say),
// so addresses live in a table of their own, always in lower case. Only
// `adminList` returns addresses, and only to an administrator.

import { isDay } from '../../public/lib/period.js';
import { ConflictError, NotFoundError, ValidationError } from './errors.mjs';
import { addWeeks } from '../cal/week.mjs';
import { localDate } from '../cal/zone.mjs';
import { leaveRotations } from './chores.mjs';
import { shownEtagSql } from './pictures.mjs';
import { checkContext, checkVersion, nextMemberId, requireAdmin, requireId, requireVersion, writeOp } from './shared.mjs';

/** Checked in code, not in the schema: the list may grow. */
export const ROLES = ['admin', 'member'];

// 0.1.1 imports the class from here, so it stays reachable under this name.
export { ConflictError };

// The bidi marks (the overrides are refused with the control characters) and the zero-width characters.
const INVISIBLE = /[\u061c\u200b-\u200f\u2060-\u2064\ufeff]/u;

// Two or three letters of the Latin script. The `v` flag allows the
// intersection of the script with the letters, which leaves out the Latin
// modifier signs that are no letters.
const SHORT_CODE = /^[\p{Script=Latin}&&\p{L}]{2,3}$/v;

/** A name as two people would compare it: composed, and in lower case. */
const nameKey = name => name.normalize('NFC').toLowerCase();

/**
 * Checks what a person typed on the welcome form. Returns
 * `{ ok: true, value }` with the cleaned values, or `{ ok: false, field, error }`
 * where `error` is the i18n key of the message.
 */
export function validateMember(input) {
  const name = typeof input?.name === 'string' ? input.name.normalize('NFC').trim() : '';
  // Control characters could break the line a name is shown in; the rest,
  // markup included, is shown escaped.
  if (!name || [...name].length > 40 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)) return { ok: false, field: 'name', error: 'error.name' };
  // The implicit direction marks and the zero-width characters would let two
  // names look alike. A name with no letter or digit shows nobody.
  if (INVISIBLE.test(name) || !/[\p{L}\p{N}]/u.test(name)) return { ok: false, field: 'name', error: 'error.name_chars' };
  // Upper-cased before it is counted: that is the form that is stored and shown.
  const short = typeof input.short === 'string' ? input.short.normalize('NFC').trim().toUpperCase() : '';
  // Latin letters only: a Cyrillic or Greek letter that looks like
  // a Latin one would make two codes look alike.
  if (!SHORT_CODE.test(short)) return { ok: false, field: 'short', error: 'error.short' };
  if (!['de', 'en'].includes(input.language)) return { ok: false, field: 'language', error: 'error.language' };
  return { ok: true, value: { name, short, language: input.language } };
}

/** Access hands over the address in whatever case the identity provider has it. */
const key = email => String(email).trim().toLowerCase();

/** What the history keeps of a person. Never an address. */
const snapshot = member => ({
  name: member.name, short: member.short, language: member.language, active: member.active, role: member.role,
  moved_in: member.moved_in ?? null, moved_out: member.moved_out ?? null,
});

/**
 * The stay a caller typed: `{ moved_in, moved_out }`, each a day, or null for
 * none (there from the start, still there). An empty string is none. A field
 * the caller left out (`undefined`) is taken from `kept`, so an old form that
 * knows nothing of stays does not wipe them. Throws a ValidationError.
 */
export function checkedStay(input, kept = { moved_in: null, moved_out: null }) {
  const read = field => {
    const value = input?.[field];
    if (value === undefined) return kept[field];
    if (value === null || value === '') return null;
    if (!isDay(value)) throw new ValidationError(field, 'error.member.stay_day');
    return value;
  };
  const stay = { moved_in: read('moved_in'), moved_out: read('moved_out') };
  if (stay.moved_in !== null && stay.moved_out !== null && stay.moved_out < stay.moved_in) throw new ValidationError('moved_out', 'error.member.stay_order');
  return stay;
}

/**
 * An address as it is stored, or a ValidationError. A dot in the domain is
 * the least a mail address needs, and the identity provider sends one. A
 * non-string would be turned into text by key() and could pass as an address.
 */
export function checkedEmail(email) {
  if (typeof email !== 'string') throw new ValidationError('email', 'error.member.email');
  const address = key(email);
  if (address.length > 254 || !/^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/.test(address)) throw new ValidationError('email', 'error.member.email');
  return address;
}

const SELECT_MEMBER = `SELECT m.id, m.name, m.short, m.language, m.active, m.role, m.version, m.moved_in, m.moved_out,
                              (SELECT COUNT(*) FROM member_email e WHERE e.member_id = m.id) AS addresses,
                              ${shownEtagSql('m')} AS picture
                         FROM member m WHERE m.household_id = ?`;

/** Member access on top of the database module, bound to one household. */
export function createMembers(db, { householdId, timeZone = 'Europe/Zurich' }) {
  /** The member of this household behind an address, or undefined. */
  function findByEmail(email) {
    return db.get(
      `SELECT m.id, m.name, m.short, m.language, m.active, m.role,
              ${shownEtagSql('m')} AS picture
         FROM member m JOIN member_email e ON e.member_id = m.id
        WHERE e.household_id = ? AND m.household_id = ? AND e.email = ?`,
      householdId, householdId, key(email),
    );
  }

  /** One person with the number of addresses, or NotFoundError. */
  function get(id) {
    const member = db.get(`${SELECT_MEMBER} AND m.id = ?`, householdId, requireId(id));
    if (!member) throw new NotFoundError();
    return member;
  }

  /** Everybody, by id. `addresses` is a count: no address leaves through here. */
  function list() {
    return db.all(`${SELECT_MEMBER} ORDER BY m.id`, householdId);
  }

  /**
   * Everybody with their sign-in addresses: the one function that returns
   * addresses, for the administration page. Administrators only.
   */
  function adminList(ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    const addresses = new Map();
    for (const row of db.all('SELECT id, member_id, email FROM member_email WHERE household_id = ? ORDER BY id', householdId)) {
      if (!addresses.has(row.member_id)) addresses.set(row.member_id, []);
      addresses.get(row.member_id).push({ id: row.id, address: row.email });
    }
    return list().map(row => {
      const member = { ...row, signIns: addresses.get(row.id) ?? [] };
      // The count is for list(); here the addresses themselves are the answer.
      delete member.addresses;
      return member;
    });
  }

  /**
   * Refuses a name another member of this household has, whatever the case.
   * `exceptId` is the member being renamed. Called inside the transaction that
   * writes, and it looks at inactive members too: they are still shown in the
   * history.
   */
  function checkNameFree(name, exceptId = null) {
    const wanted = nameKey(name);
    for (const row of db.all('SELECT id, name FROM member WHERE household_id = ?', householdId)) {
      if (row.id !== exceptId && nameKey(row.name) === wanted) throw new ConflictError('name', 'error.name_taken');
    }
  }

  const checkShortFree = (short, exceptId = null) => {
    if (db.get('SELECT 1 AS taken FROM member WHERE household_id = ? AND short = ? AND id IS NOT ?', householdId, short, exceptId)) throw new ConflictError('short');
  };

  /** What a person typed, checked, or a ValidationError for the first wrong field. */
  function checkedInput(input, kept) {
    const checked = validateMember(input);
    if (!checked.ok) throw new ValidationError(checked.field, checked.error);
    return { ...checked.value, ...checkedStay(input, kept) };
  }

  /** A role from a caller: one of ROLES, or a ValidationError. */
  function checkedRole(role) {
    if (!ROLES.includes(role)) throw new ValidationError('role', 'error.member.role');
    return role;
  }

  /** Inserts a member and returns its id. The caller is inside a transaction. */
  function insertMember(value, role, ctx) {
    checkShortFree(value.short);
    checkNameFree(value.name);
    const id = nextMemberId(db);
    db.run(
      'INSERT INTO member (id, household_id, name, short, language, role, moved_in, moved_out, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, householdId, value.name, value.short, value.language, role, value.moved_in, value.moved_out, ctx.now.toISOString(),
    );
    return id;
  }

  /** Makes a person without an address. Administrators only. */
  function add(input, ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    const value = checkedInput(input);
    return db.transaction(() => {
      const id = insertMember(value, 'member', ctx);
      writeOp(db, householdId, ctx, { entity: 'member', entityId: id, action: 'add', after: snapshot({ ...value, active: 1, role: 'member' }) });
      return get(id);
    });
  }

  /**
   * Makes a person and the address they sign in with, in one transaction.
   * `role` defaults to `member`. The conflict on the address is about this
   * household only and says nothing of any other.
   */
  function invite(input, ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    const address = checkedEmail(input?.email);
    const value = checkedInput(input);
    const role = checkedRole(input.role ?? 'member');
    return db.transaction(() => {
      if (findByEmail(address)) throw new ConflictError('email');
      const id = insertMember(value, role, ctx);
      db.run('INSERT INTO member_email (household_id, email, member_id) VALUES (?, ?, ?)', householdId, address, id);
      writeOp(db, householdId, ctx, { entity: 'member', entityId: id, action: 'invite', after: snapshot({ ...value, active: 1, role }) });
      return get(id);
    });
  }

  /**
   * True when an active administrator who has a sign-in address exists. The
   * rule "never none" is checked on the state a write leaves behind, inside
   * its transaction.
   */
  const hasSignedInAdmin = () => db.get(
    `SELECT 1 AS found FROM member m
      WHERE m.household_id = ? AND m.active = 1 AND m.role = 'admin'
        AND EXISTS (SELECT 1 FROM member_email e WHERE e.member_id = m.id)`,
    householdId,
  ) !== undefined;

  /** Runs `change`, then refuses when it took away the last administrator who can sign in. */
  function keepAnAdmin(change) {
    const had = hasSignedInAdmin();
    const result = change();
    if (had && !hasSignedInAdmin()) throw new ConflictError('member', 'error.admin.last');
    return result;
  }

  /** Adds an address to an active member. A member who has one gets a second. */
  function attach(memberId, email, ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    const address = checkedEmail(email);
    return db.transaction(() => {
      const member = db.get('SELECT id, name, short, language, active, role FROM member WHERE household_id = ? AND id = ? AND active = 1', householdId, requireId(memberId));
      if (!member) throw new NotFoundError();
      if (findByEmail(address)) throw new ConflictError('email');
      const { lastInsertRowid } = db.run('INSERT INTO member_email (household_id, email, member_id) VALUES (?, ?, ?)', householdId, address, member.id);
      writeOp(db, householdId, ctx, { entity: 'member', entityId: member.id, action: 'attach', before: snapshot(member), after: snapshot(member) });
      return { id: Number(lastInsertRowid), member: member.id };
    });
  }

  /**
   * Deletes one address by its id. An administrator cannot remove their own
   * last one, and the household keeps an administrator who can sign in. With
   * a person's last address go what they could no longer switch off: their
   * push subscriptions and their calendar link.
   */
  function detach(signInId, ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    return db.transaction(() => {
      const row = db.get('SELECT id, member_id FROM member_email WHERE household_id = ? AND id = ?', householdId, requireId(signInId));
      if (!row) throw new NotFoundError();
      const member = get(row.member_id);
      if (member.id === ctx.by && member.addresses === 1) throw new ConflictError('member', 'error.member.self');
      keepAnAdmin(() => db.run('DELETE FROM member_email WHERE id = ? AND household_id = ?', row.id, householdId));
      if (get(member.id).addresses === 0) {
        // Without an address nobody can sign in to switch the messages off, and a message shows names and amounts: the browsers go with the last address.
        db.run('DELETE FROM push_subscription WHERE member_id = ? AND household_id = ?', member.id, householdId);
        // The calendar link goes for the same reason. It needs no sign-in, so it would go on answering, with everything entered from now on, and the person could not turn it off.
        db.run('DELETE FROM cal_feed WHERE member_id = ? AND household_id = ?', member.id, householdId);
      }
      writeOp(db, householdId, ctx, { entity: 'member', entityId: member.id, action: 'detach', before: snapshot(member), after: snapshot(member) });
      return { id: row.id, member: member.id };
    });
  }

  /**
   * Changes name, short code, language and stay (`moved_in`, `moved_out`: a
   * day, or empty for none; a field left out stays as it is). `version` is the one the caller
   * read. A person changes their own row; changing another needs an administrator.
   */
  function update(memberId, input, ctx) {
    checkContext(ctx, db, householdId);
    if (memberId !== ctx.by) requireAdmin(db, householdId, ctx.by);
    const version = requireVersion(input);
    return db.transaction(() => {
      const before = get(memberId);
      checkVersion(before.version, version);
      // Read after the stored row: a field left out keeps what is stored.
      const value = checkedInput(input, before);
      checkShortFree(value.short, before.id);
      checkNameFree(value.name, before.id);
      db.run(
        'UPDATE member SET name = ?, short = ?, language = ?, moved_in = ?, moved_out = ?, version = version + 1 WHERE id = ? AND household_id = ?',
        value.name, value.short, value.language, value.moved_in, value.moved_out, before.id, householdId,
      );
      writeOp(db, householdId, ctx, { entity: 'member', entityId: before.id, action: 'update', before: snapshot(before), after: snapshot({ ...value, active: before.active, role: before.role }) });
      return get(before.id);
    });
  }

  /** Changes the role. Administrators only; the last administrator who can sign in stays one. */
  function setRole(memberId, input, ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    const role = checkedRole(input?.role);
    const version = requireVersion(input);
    return db.transaction(() => {
      const before = get(memberId);
      checkVersion(before.version, version);
      keepAnAdmin(() => db.run('UPDATE member SET role = ?, version = version + 1 WHERE id = ? AND household_id = ?', role, before.id, householdId));
      writeOp(db, householdId, ctx, { entity: 'member', entityId: before.id, action: 'role', before: snapshot(before), after: snapshot({ ...before, role }) });
      return get(before.id);
    });
  }

  /**
   * Deactivates or reactivates. Administrators only, never oneself. The
   * addresses stay, so a reactivated person signs in again. A zero balance is
   * not asked for yet: that rule comes with moving out.
   */
  function setActive(memberId, input, ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    // The route reads a boolean from the body; anything else is its bug.
    if (typeof input?.active !== 'boolean') throw new TypeError('setActive needs `active`: true or false');
    const active = input.active ? 1 : 0;
    const version = requireVersion(input);
    return db.transaction(() => {
      const before = get(memberId);
      if (before.id === ctx.by) throw new ConflictError('member', 'error.member.self');
      checkVersion(before.version, version);
      keepAnAdmin(() => db.run('UPDATE member SET active = ?, version = version + 1 WHERE id = ? AND household_id = ?', active, before.id, householdId));
      // A person who is switched off leaves the chore rotations from next week on; the weeks up to then stay as they were (ADR 11).
      if (!active) {
        leaveRotations(db, householdId, before.id, addWeeks(localDate(ctx.now, timeZone), 1));
        // Somebody who has moved out gets no more messages, at once and not at the next send: their browsers go. The kinds they chose stay, for the day they are set active again.
        db.run('DELETE FROM push_subscription WHERE member_id = ? AND household_id = ?', before.id, householdId);
      }
      writeOp(db, householdId, ctx, { entity: 'member', entityId: before.id, action: 'active', before: snapshot(before), after: snapshot({ ...before, active }) });
      return get(before.id);
    });
  }

  /**
   * Deletes a person who has no sign-in address and nothing that refers to
   * them: no share, carry row, expense, settlement or event, and no history row
   * written by them about anything but themselves. Administrators only.
   */
  function remove(memberId, ctx) {
    checkContext(ctx, db, householdId);
    requireAdmin(db, householdId, ctx.by);
    return db.transaction(() => {
      const before = get(memberId);
      const id = before.id;
      if (id === ctx.by) throw new ConflictError('member', 'error.member.self');
      if (before.addresses > 0) throw new ConflictError('member', 'error.member.has_sign_in');
      const used = db.get(
        `SELECT
           EXISTS (SELECT 1 FROM share WHERE member_id = ?1)
        OR EXISTS (SELECT 1 FROM carry WHERE member_id = ?1)
        OR EXISTS (SELECT 1 FROM expense WHERE paid_by = ?1 OR created_by = ?1)
        OR EXISTS (SELECT 1 FROM settlement WHERE from_member = ?1 OR to_member = ?1 OR created_by = ?1)
        OR EXISTS (SELECT 1 FROM repeating WHERE paid_by = ?1 OR from_member = ?1 OR to_member = ?1 OR created_by = ?1)
        OR EXISTS (SELECT 1 FROM repeating r, json_each(r.split, '$.members') p WHERE r.household_id = ?2 AND p.value = ?1)
        OR EXISTS (SELECT 1 FROM event_member WHERE member_id = ?1)
        OR EXISTS (SELECT 1 FROM event WHERE created_by = ?1)
        OR EXISTS (SELECT 1 FROM chore_member WHERE member_id = ?1)
        OR EXISTS (SELECT 1 FROM chore WHERE created_by = ?1)
        OR EXISTS (SELECT 1 FROM chore_week WHERE done_by = ?1 OR handed_to = ?1 OR handed_by = ?1 OR skipped_by = ?1)
        OR EXISTS (SELECT 1 FROM waste WHERE created_by = ?1)
        OR EXISTS (SELECT 1 FROM household_note WHERE updated_by = ?1)
        OR EXISTS (SELECT 1 FROM household_split_default WHERE updated_by = ?1)
        OR EXISTS (SELECT 1 FROM op WHERE member_id = ?1 AND NOT (entity = 'member' AND entity_id = ?1) AND entity <> 'feed') AS used`,
        id, householdId,
      ).used;
      if (used) throw new ConflictError('member', 'error.member.has_bookings');
      // A feed alone does not keep a person: its link goes with them, and the
      // history rows about it (entity `feed`) are no booking either.
      db.run('DELETE FROM cal_feed WHERE member_id = ? AND household_id = ?', id, householdId);
      db.run('DELETE FROM push_subscription WHERE member_id = ? AND household_id = ?', id, householdId);
      db.run('DELETE FROM push_kind WHERE member_id = ? AND household_id = ?', id, householdId);
      db.run('DELETE FROM member_picture WHERE member_id = ? AND household_id = ?', id, householdId);
      db.run('DELETE FROM member_signin_picture WHERE member_id = ? AND household_id = ?', id, householdId);
      db.run('DELETE FROM member_account WHERE member_id = ? AND household_id = ?', id, householdId);
      db.run('DELETE FROM member WHERE id = ? AND household_id = ?', id, householdId);
      writeOp(db, householdId, ctx, { entity: 'member', entityId: id, action: 'remove', before: snapshot(before) });
      return { id };
    });
  }

  return {
    findByEmail, count: () => db.get('SELECT COUNT(*) AS n FROM member WHERE household_id = ?', householdId).n,
    get, list, adminList, add, invite, attach, detach, update, setRole, setActive, remove,
  };
}
