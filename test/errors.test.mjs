import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ERROR_KEYS, ConflictError, LockedError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';

const ROOT = join(import.meta.dirname, '..');

test('the five errors carry what the web layer answers with', () => {
  const validation = new ValidationError('amount', 'error.expense.amount');
  assert.deepEqual([validation.field, validation.key, validation instanceof Error], ['amount', 'error.expense.amount', true]);
  const conflict = new ConflictError('member', 'error.member.has_bookings');
  assert.deepEqual([conflict.field, conflict.key], ['member', 'error.member.has_bookings']);
  const locked = new LockedError('day', 'error.day.closed');
  assert.deepEqual([locked.field, locked.key, locked instanceof Error], ['day', 'error.day.closed', true]);
  assert.throws(() => new LockedError('day'), TypeError);
  const stale = new StaleError(7);
  assert.deepEqual([stale.field, stale.key, stale.current], ['version', 'error.version.stale', 7]);
  assert.ok(new NotFoundError() instanceof Error);
  // Messages say what, never the value: a message can end up in a log.
  for (const err of [validation, conflict, locked, stale, new NotFoundError()]) assert.doesNotMatch(err.message, /Example|@/);
});

test('ERROR_KEYS is the list of keys the store and the shared modules write, no more and no fewer', () => {
  const files = [
    ...readdirSync(join(ROOT, 'src', 'store')).filter(f => f.endsWith('.mjs')).map(f => join('src', 'store', f)),
    join('public', 'lib', 'split.js'),
    join('public', 'lib', 'period.js'),
    join('public', 'lib', 'repeat.js'),
    join('public', 'lib', 'qrbill.js'),
  ];
  const written = new Set();
  for (const file of files) {
    // The list itself is no use of a key: counted, a key nothing throws would
    // pass. What stands before the list in errors.mjs, the classes with their
    // default keys, still counts.
    const whole = readFileSync(join(ROOT, file), 'utf8');
    const source = file.endsWith('errors.mjs') ? whole.slice(0, whole.indexOf('export const ERROR_KEYS')) : whole;
    for (const [, key] of source.matchAll(/['"`](error\.[a-z_]+(?:\.[a-z_]+)?)['"`]/g)) written.add(key);
  }
  assert.deepEqual([...written].sort(), [...ERROR_KEYS].sort());
  assert.equal(new Set(ERROR_KEYS).size, ERROR_KEYS.length, 'no key twice');
  for (const key of ERROR_KEYS) assert.match(key, /^error\.[a-z_]+(\.[a-z_]+)?$/, key);
});

test('the keys of the existing screens are kept, and the body key stays with the web layer', () => {
  for (const key of ['error.name', 'error.short', 'error.language', 'error.short_taken', 'error.member_exists']) assert.ok(ERROR_KEYS.includes(key), key);
  assert.ok(!ERROR_KEYS.includes('error.body'), 'the body check belongs to the web layer');
});
