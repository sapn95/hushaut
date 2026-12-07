import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, createMembers, validateMember } from '../src/store/members.mjs';
import { NOW, withLedger } from './fixtures/ledger.mjs';

/**
 * Runs `body` with the members store of household 1, which holds Luca as its
 * administrator (id 1, no address, written by SQL). `invite` is the way a
 * person with a sign-in gets in.
 */
const withMembers = body => withLedger(({ stores, db, ctx }) => body(stores.members, db, ctx(1)), { people: 1 });
const invite = (members, ctx, email, name, short, language = 'de') => members.invite({ email, name, short, language }, ctx);

test('an invited member is found by its address in any letter case', () => withMembers((members, _db, ctx) => {
  const created = invite(members, ctx, 'Noah@Example.COM', 'Noah', 'NO');
  assert.deepEqual(created, { id: 2, name: 'Noah', short: 'NO', language: 'de', active: 1, role: 'member', version: 1, addresses: 1, moved_in: null, moved_out: null, picture: null });
  for (const form of ['noah@example.com', 'NOAH@EXAMPLE.COM', ' Noah@example.com ']) assert.equal(members.findByEmail(form).id, 2, form);
  assert.equal(members.findByEmail('mara@example.com'), undefined);
  assert.equal(members.count(), 2);
}));

test('creation time is stored as an ISO instant', () => withMembers((members, db, ctx) => {
  invite(members, ctx, 'noah@example.com', 'Noah', 'NO');
  assert.equal(db.get('SELECT created_at FROM member WHERE id = 2').created_at, NOW.toISOString());
}));

test('a taken short code or an address that has a member is a conflict, and nothing is half written', () => withMembers((members, db, ctx) => {
  invite(members, ctx, 'noah@example.com', 'Noah', 'NO');
  assert.throws(() => invite(members, ctx, 'mara@example.com', 'Mara', 'NO', 'en'), err => err instanceof ConflictError && err.field === 'short');
  assert.throws(() => invite(members, ctx, 'NOAH@example.com', 'Noah again', 'NX'), err => err instanceof ConflictError && err.field === 'email');
  assert.equal(members.count(), 2);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_email').n, 1);
  assert.equal(invite(members, ctx, 'mara@example.com', 'Mara', 'MA', 'en').id, 3, 'ids go on after a refused attempt');
}));

test('a person can have a second address, and an address belongs to one person only', () => withMembers((members, _db, ctx) => {
  invite(members, ctx, 'noah@example.com', 'Noah', 'NO');
  const mara = invite(members, ctx, 'mara@example.com', 'Mara', 'MA', 'en');
  members.attach(2, 'Noah.Private@Example.com', ctx);
  assert.equal(members.findByEmail('noah.private@example.com').short, 'NO');
  assert.equal(members.findByEmail('noah@example.com').short, 'NO');
  assert.throws(() => members.attach(mara.id, 'noah.private@example.com', ctx), err => err instanceof ConflictError && err.field === 'email');
}));

test('validation trims, upper-cases the short code and counts characters, not bytes', () => {
  assert.deepEqual(validateMember({ name: '  Luca  ', short: ' lu ', language: 'de' }), { ok: true, value: { name: 'Luca', short: 'LU', language: 'de' } });
  assert.equal(validateMember({ name: 'x'.repeat(40), short: 'abc', language: 'en' }).ok, true);
  // A mathematical bold A is a letter and takes four bytes in UTF-8.
  assert.equal(validateMember({ name: '\u{1D400}'.repeat(40), short: 'abc', language: 'en' }).ok, true, '40 characters of 4 bytes each');
  assert.equal(validateMember({ name: '\u{1D400}'.repeat(41), short: 'abc', language: 'en' }).ok, false);
  assert.equal(validateMember({ name: 'Zo\u00eb', short: 'z\u00f6', language: 'de' }).value.short, 'Z\u00d6', 'letters beyond ASCII');
  assert.equal(validateMember({ name: 'Zoe\u0308', short: 'ab', language: 'de' }).value.name, 'Zo\u00eb', 'normalised');
  assert.equal(validateMember({ name: '<b>Luca</b>', short: 'lu', language: 'de' }).value.name, '<b>Luca</b>', 'markup is kept; it is escaped where shown');
});

test('validation names the field and the message key', () => {
  const field = input => { const r = validateMember(input); return r.ok ? null : [r.field, r.error]; };
  const ok = { name: 'Luca', short: 'LU', language: 'de' };
  assert.deepEqual(field({ ...ok, name: '' }), ['name', 'error.name']);
  assert.deepEqual(field({ ...ok, name: 'a\tb' }), ['name', 'error.name']);
  assert.deepEqual(field({ ...ok, name: 'a‮b' }), ['name', 'error.name'], 'a right-to-left override');
  assert.deepEqual(field({ ...ok, short: 'L' }), ['short', 'error.short']);
  assert.deepEqual(field({ ...ok, short: 'LUCA' }), ['short', 'error.short']);
  assert.deepEqual(field({ ...ok, short: 'L-' }), ['short', 'error.short']);
  assert.deepEqual(field({ ...ok, language: 'it' }), ['language', 'error.language']);
  assert.deepEqual(field(null), ['name', 'error.name']);
  assert.deepEqual(field('text'), ['name', 'error.name']);
});

test('a name holds a letter or a digit, and no direction mark or zero-width character', () => {
  const result = name => { const r = validateMember({ name, short: 'LU', language: 'de' }); return r.ok ? null : [r.field, r.error]; };
  for (const name of ['\u{1F600}', '...', '- -', '\u00b7']) assert.deepEqual(result(name), ['name', 'error.name_chars'], JSON.stringify(name));
  // The marks that U+202A to U+202E do not cover, and the zero-width characters.
  for (const mark of ['\u200e', '\u200f', '\u061c', '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff']) {
    assert.deepEqual(result(`Lu${mark}ca`), ['name', 'error.name_chars'], `U+${mark.codePointAt(0).toString(16)}`);
  }
  assert.equal(result('R2'), null, 'a digit is enough next to other characters');
  assert.equal(result('7'), null, 'a digit alone is a name');
  assert.equal(result('\u{1F600} Luca'), null, 'a symbol next to a letter stays');
});

test('a short code is two or three Latin letters', () => {
  const result = short => validateMember({ name: 'Luca', short, language: 'de' }).ok;
  for (const ok of ['LU', 'l\u00fc', 'abc', '\u00c5\u00d8']) assert.equal(result(ok), true, ok);
  // Cyrillic \u0410 and Greek \u0391 look like a Latin A, a Han character is no Latin letter at all, and the Roman numeral \u2160 is in the Latin script but no letter.
  for (const bad of ['\u0410B', 'A\u0391', '\u4e2d\u6587', '\u2160B', 'A-', 'A\u200b', 'A1', '123']) assert.equal(result(bad), false, JSON.stringify(bad));
});

test('a short code typed in decomposed form (NFD) is stored composed', () => {
  const decomposed = 'zo\u0308';
  assert.notEqual(decomposed, decomposed.normalize('NFC'));
  assert.deepEqual(validateMember({ name: 'Zoe', short: decomposed, language: 'de' }), { ok: true, value: { name: 'Zoe', short: 'Z\u00d6', language: 'de' } });
});

test('a name with one code point of each bidi control range is refused', () => {
  const ranges = [['\u202a', '\u202e'], ['\u2066', '\u2069']];
  for (const [first, last] of ranges) {
    for (let code = first.codePointAt(0); code <= last.codePointAt(0); code += 1) {
      const result = validateMember({ name: `a${String.fromCodePoint(code)}b`, short: 'lu', language: 'de' });
      assert.deepEqual([result.ok, result.field, result.error], [false, 'name', 'error.name'], `U+${code.toString(16)}`);
    }
  }
  assert.equal(validateMember({ name: 'a\u2065b', short: 'lu', language: 'de' }).ok, true, 'U+2065 sits between the ranges and is not one of them');
  assert.equal(validateMember({ name: 'a\u202fb', short: 'lu', language: 'de' }).ok, true, 'U+202F, a narrow space, follows the first range');
});

test('inviting a member is all or nothing: a failure on the second insert leaves no first row', () => withMembers((members, db, ctx) => {
  const failing = createMembers({ ...db, run: (sql, ...params) => {
    if (sql.includes('INSERT INTO member_email')) throw new Error('disk full');
    return db.run(sql, ...params);
  } }, { householdId: 1 });
  assert.throws(() => invite(failing, ctx, 'noah@example.com', 'Noah', 'NO'), /disk full/);
  assert.equal(members.count(), 1, 'the member row was rolled back');
  assert.equal(members.findByEmail('noah@example.com'), undefined);
  assert.equal(invite(members, ctx, 'noah@example.com', 'Noah', 'NO').short, 'NO', 'the short code is free again');
}));
