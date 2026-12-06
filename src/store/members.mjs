// The people of the household. One person can sign in with more than one
// address (a work and a private GitHub address, say), so addresses live in a
// table of their own, always in lower case.

import { ConflictError, NotFoundError, ValidationError } from './errors.mjs';
import { checkContext, checkVersion, requireId, requireVersion, writeOp } from './shared.mjs';

// 0.1.1 imports the class from here, so it stays reachable under this name.
export { ConflictError };

/**
 * Checks what a person typed on the welcome form. Returns
 * `{ ok: true, value }` with the cleaned values, or `{ ok: false, field, error }`
 * where `error` is the i18n key of the message.
 */
export function validateMember(input) {
  const name = typeof input?.name === 'string' ? input.name.normalize('NFC').trim() : '';
  // Control characters and the bidi overrides could scramble the line a name
  // is shown in; the rest, markup included, is shown escaped.
  if (!name || [...name].length > 40 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)) return { ok: false, field: 'name', error: 'error.name' };
  // Upper-cased before it is counted: that is the form that is stored and shown.
  const short = typeof input.short === 'string' ? input.short.normalize('NFC').trim().toUpperCase() : '';
  if (!/^\p{L}{2,3}$/u.test(short)) return { ok: false, field: 'short', error: 'error.short' };
  if (!['de', 'en'].includes(input.language)) return { ok: false, field: 'language', error: 'error.language' };
  return { ok: true, value: { name, short, language: input.language } };
}

/** Access hands over the address in whatever case the identity provider has it. */
const key = email => String(email).trim().toLowerCase();

/** What the history keeps of a person. Never an address. */
const snapshot = member => ({ name: member.name, short: member.short, language: member.language, active: member.active });

const SELECT_MEMBER = `SELECT m.id, m.name, m.short, m.language, m.active, m.version,
                              (SELECT COUNT(*) FROM member_email e WHERE e.member_id = m.id) AS addresses
                         FROM member m`;

/** Member access on top of the database module. */
export function createMembers(db) {
  /** The member behind an Access address, or undefined. */
  function findByEmail(email) {
    return db.get(
      `SELECT m.id, m.name, m.short, m.language, m.active
         FROM member m JOIN member_email e ON e.member_id = m.id
        WHERE e.email = ?`,
      key(email),
    );
  }

  /** One person with the number of addresses, or NotFoundError. */
  function get(id) {
    const member = db.get(`${SELECT_MEMBER} WHERE m.id = ?`, requireId(id));
    if (!member) throw new NotFoundError();
    return member;
  }

  /** Everybody, by id. `addresses` is a count: no address leaves the store. */
  function list() {
    return db.all(`${SELECT_MEMBER} ORDER BY m.id`);
  }

  /**
   * The id for a new member: one above every id a member has or ever had.
   * SQLite hands the highest id out again once its row is deleted, and a
   * removed person stays in the history by their id. A new person with that
   * id would inherit what the removed one did. Called inside the transaction
   * that inserts.
   */
  function nextId() {
    return db.get(
      `SELECT 1 + MAX(
         COALESCE((SELECT MAX(id) FROM member), 0),
         COALESCE((SELECT MAX(entity_id) FROM op WHERE entity = 'member'), 0),
         COALESCE((SELECT MAX(member_id) FROM op), 0)
       ) AS id`,
    ).id;
  }

  /**
   * Creates a member for `email`, the "I am new" path. The check and the writes
   * share one transaction, so two requests at once cannot both pass the check.
   * Throws ConflictError for an address that has a member or a taken short code.
   */
  function create({ email, name, short, language }, now = new Date()) {
    return db.transaction(() => {
      if (findByEmail(email)) throw new ConflictError('email');
      if (db.get('SELECT 1 AS taken FROM member WHERE short = ?', short)) throw new ConflictError('short');
      const { lastInsertRowid } = db.run(
        'INSERT INTO member (id, name, short, language, created_at) VALUES (?, ?, ?, ?, ?)',
        nextId(), name, short, language, now.toISOString(),
      );
      db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', key(email), lastInsertRowid);
      // A person who signs themselves up is their own actor.
      const id = Number(lastInsertRowid);
      writeOp(db, { by: id, now }, { entity: 'member', entityId: id, action: 'create', after: snapshot({ name, short, language, active: 1 }) });
      return findByEmail(email);
    });
  }

  /** Lets a second address sign in as an existing member. */
  function addEmail(memberId, email) {
    if (db.get('SELECT 1 AS taken FROM member_email WHERE email = ?', key(email))) throw new ConflictError('email');
    db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', key(email), memberId);
  }

  /** What a person typed, checked, or a ValidationError for the first wrong field. */
  function checkedInput(input) {
    const checked = validateMember(input);
    if (!checked.ok) throw new ValidationError(checked.field, checked.error);
    return checked.value;
  }

  /** Makes a person without an address, whom somebody can claim later. */
  function add(input, ctx) {
    checkContext(ctx, db);
    const value = checkedInput(input);
    return db.transaction(() => {
      if (db.get('SELECT 1 AS taken FROM member WHERE short = ?', value.short)) throw new ConflictError('short');
      const { lastInsertRowid } = db.run(
        'INSERT INTO member (id, name, short, language, created_at) VALUES (?, ?, ?, ?, ?)',
        nextId(), value.name, value.short, value.language, ctx.now.toISOString(),
      );
      const id = Number(lastInsertRowid);
      writeOp(db, ctx, { entity: 'member', entityId: id, action: 'add', after: snapshot({ ...value, active: 1 }) });
      return get(id);
    });
  }

  /** Binds `email` to an active member, who may have addresses already. */
  function claim(memberId, email, ctx) {
    checkContext(ctx, db);
    // A non-string would be turned into text by key() and could pass as an address.
    if (typeof email !== 'string') throw new ValidationError('email', 'error.member.email');
    const address = key(email);
    // A dot in the domain is the least a mail address needs, and the identity provider sends one.
    if (address.length > 254 || !/^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/.test(address)) throw new ValidationError('email', 'error.member.email');
    return db.transaction(() => {
      const member = db.get('SELECT id, name, short, language, active FROM member WHERE id = ? AND active = 1', requireId(memberId));
      if (!member) throw new NotFoundError();
      if (findByEmail(address)) throw new ConflictError('email');
      db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', address, member.id);
      writeOp(db, ctx, { entity: 'member', entityId: member.id, action: 'claim', before: snapshot(member), after: snapshot(member) });
      return get(member.id);
    });
  }

  /** Removes one address. The member stays and can be claimed again. */
  function detach(email, ctx) {
    checkContext(ctx, db);
    return db.transaction(() => {
      const member = findByEmail(email);
      if (!member) throw new NotFoundError();
      db.run('DELETE FROM member_email WHERE email = ?', key(email));
      writeOp(db, ctx, { entity: 'member', entityId: member.id, action: 'detach', before: snapshot(member), after: snapshot(member) });
      return get(member.id);
    });
  }

  /** Changes name, short code and language. `version` is the one the caller read. */
  function update(memberId, input, ctx) {
    checkContext(ctx, db);
    const version = requireVersion(input);
    const value = checkedInput(input);
    return db.transaction(() => {
      const before = get(memberId);
      checkVersion(before.version, version);
      if (db.get('SELECT 1 AS taken FROM member WHERE short = ? AND id <> ?', value.short, before.id)) throw new ConflictError('short');
      db.run('UPDATE member SET name = ?, short = ?, language = ?, version = version + 1 WHERE id = ?', value.name, value.short, value.language, before.id);
      writeOp(db, ctx, { entity: 'member', entityId: before.id, action: 'update', before: snapshot(before), after: snapshot({ ...value, active: before.active }) });
      return get(before.id);
    });
  }

  /**
   * Deletes a person and their addresses when nothing refers to them: no
   * share, carry row, expense or settlement, and no history row written by
   * them about anything but themselves.
   */
  function remove(memberId, ctx) {
    checkContext(ctx, db);
    return db.transaction(() => {
      const before = get(memberId);
      const id = before.id;
      const used = db.get(
        `SELECT
           EXISTS (SELECT 1 FROM share WHERE member_id = ?1)
        OR EXISTS (SELECT 1 FROM carry WHERE member_id = ?1)
        OR EXISTS (SELECT 1 FROM expense WHERE paid_by = ?1 OR created_by = ?1)
        OR EXISTS (SELECT 1 FROM settlement WHERE from_member = ?1 OR to_member = ?1 OR created_by = ?1)
        OR EXISTS (SELECT 1 FROM op WHERE member_id = ?1 AND NOT (entity = 'member' AND entity_id = ?1)) AS used`,
        id,
      ).used;
      if (used) throw new ConflictError('member', 'error.member.has_bookings');
      db.run('DELETE FROM member_email WHERE member_id = ?', id);
      db.run('DELETE FROM member WHERE id = ?', id);
      writeOp(db, ctx, { entity: 'member', entityId: id, action: 'remove', before: snapshot(before) });
      return { id };
    });
  }

  return { findByEmail, create, addEmail, count: () => db.get('SELECT COUNT(*) AS n FROM member').n, get, list, add, claim, detach, update, remove };
}
