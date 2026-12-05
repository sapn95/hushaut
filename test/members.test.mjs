import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { ConflictError, createMembers, validateMember } from '../src/store/members.mjs';

/** Runs `body` with a members store on a fresh database. */
async function withMembers(body) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-members-'));
  const db = openDatabase(dir);
  try {
    await body(createMembers(db), db);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a created member is found by its address in any letter case', () => withMembers(members => {
  const created = members.create({ email: 'Luca@Example.COM', name: 'Luca', short: 'LU', language: 'de' }, new Date('2026-12-05T10:00:00Z'));
  assert.deepEqual(created, { id: 1, name: 'Luca', short: 'LU', language: 'de', active: 1 });
  for (const form of ['luca@example.com', 'LUCA@EXAMPLE.COM', ' Luca@example.com ']) assert.equal(members.findByEmail(form).id, 1, form);
  assert.equal(members.findByEmail('mara@example.com'), undefined);
  assert.equal(members.count(), 1);
}));

test('creation time is stored as an ISO instant', () => withMembers((members, db) => {
  members.create({ email: 'luca@example.com', name: 'Luca', short: 'LU', language: 'de' }, new Date('2026-12-05T10:00:00Z'));
  assert.equal(db.get('SELECT created_at FROM member').created_at, '2026-12-05T10:00:00.000Z');
}));

test('a taken short code or an address that has a member is a conflict, and nothing is half written', () => withMembers((members, db) => {
  members.create({ email: 'luca@example.com', name: 'Luca', short: 'LU', language: 'de' });
  assert.throws(() => members.create({ email: 'mara@example.com', name: 'Mara', short: 'LU', language: 'en' }), err => err instanceof ConflictError && err.field === 'short');
  assert.throws(() => members.create({ email: 'LUCA@example.com', name: 'Luca again', short: 'LX', language: 'de' }), err => err instanceof ConflictError && err.field === 'email');
  assert.equal(members.count(), 1);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_email').n, 1);
  assert.equal(members.create({ email: 'mara@example.com', name: 'Mara', short: 'MA', language: 'en' }).id, 2, 'ids go on after a refused attempt');
}));

test('a person can have a second address, and an address belongs to one person only', () => withMembers(members => {
  members.create({ email: 'luca@example.com', name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: 'mara@example.com', name: 'Mara', short: 'MA', language: 'en' });
  members.addEmail(1, 'Luca.Private@Example.com');
  assert.equal(members.findByEmail('luca.private@example.com').short, 'LU');
  assert.equal(members.findByEmail('luca@example.com').short, 'LU');
  assert.throws(() => members.addEmail(2, 'luca.private@example.com'), err => err instanceof ConflictError && err.field === 'email');
}));

test('validation trims, upper-cases the short code and counts characters, not bytes', () => {
  assert.deepEqual(validateMember({ name: '  Luca  ', short: ' lu ', language: 'de' }), { ok: true, value: { name: 'Luca', short: 'LU', language: 'de' } });
  assert.equal(validateMember({ name: 'x'.repeat(40), short: 'abc', language: 'en' }).ok, true);
  assert.equal(validateMember({ name: '\u{1F600}'.repeat(40), short: 'abc', language: 'en' }).ok, true, '40 characters of 4 bytes each');
  assert.equal(validateMember({ name: '\u{1F600}'.repeat(41), short: 'abc', language: 'en' }).ok, false);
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

test('creating a member is all or nothing: a failure on the second insert leaves no first row', () => withMembers((members, db) => {
  const failing = createMembers({ ...db, run: (sql, ...params) => {
    if (sql.includes('INSERT INTO member_email')) throw new Error('disk full');
    return db.run(sql, ...params);
  } });
  assert.throws(() => failing.create({ email: 'luca@example.com', name: 'Luca', short: 'LU', language: 'de' }), /disk full/);
  assert.equal(members.count(), 0, 'the member row was rolled back');
  assert.equal(members.findByEmail('luca@example.com'), undefined);
  assert.equal(members.create({ email: 'luca@example.com', name: 'Luca', short: 'LU', language: 'de' }).short, 'LU', 'the short code is free again');
}));
