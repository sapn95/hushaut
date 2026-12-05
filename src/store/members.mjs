// The people of the household. One person can sign in with more than one
// address (a work and a private GitHub address, say), so addresses live in a
// table of their own, always in lower case.

/** What a write ran into: `field` is 'email' or 'short'. */
export class ConflictError extends Error {
  constructor(field) {
    super(`${field} is taken`);
    this.field = field;
  }
}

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

  /**
   * Creates a member for `email`. The check and the writes share one
   * transaction, so two requests at once cannot both pass the check.
   * Throws ConflictError for an address that has a member or a taken short code.
   */
  function create({ email, name, short, language }, now = new Date()) {
    return db.transaction(() => {
      if (findByEmail(email)) throw new ConflictError('email');
      if (db.get('SELECT 1 AS taken FROM member WHERE short = ?', short)) throw new ConflictError('short');
      const { lastInsertRowid } = db.run(
        'INSERT INTO member (name, short, language, created_at) VALUES (?, ?, ?, ?)',
        name, short, language, now.toISOString(),
      );
      db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', key(email), lastInsertRowid);
      return findByEmail(email);
    });
  }

  /** Lets a second address sign in as an existing member. */
  function addEmail(memberId, email) {
    if (db.get('SELECT 1 AS taken FROM member_email WHERE email = ?', key(email))) throw new ConflictError('email');
    db.run('INSERT INTO member_email (email, member_id) VALUES (?, ?)', key(email), memberId);
  }

  return { findByEmail, create, addEmail, count: () => db.get('SELECT COUNT(*) AS n FROM member').n };
}
