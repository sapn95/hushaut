// What an end date does to the due days of a fixed cost: a day that was dropped when the entry ended is not shown as due, an end date cannot remove a day that waits for its amount, and an approximate entry ended with a future date keeps its days up to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientId, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';
import { ConflictError } from '../src/store/errors.mjs';

const at = day => new Date(`${day}T12:00:00Z`);
const system = day => ctxOf(null, at(day));
const EQUAL = { mode: 'equal', members: [1, 2] };
const POWER = { kind: 'expense', purpose: 'Example_Power', amount: 12000, category: 'fixed', paid_by: 1, split: EQUAL, first_day: '2026-12-01', approx: true };
const make = (env, input) => env.stores.repeating.create({ client_id: clientId(), ...input }, env.ctx(1)).entry;

test('the calendar does not show a day that was dropped when the entry ended, and keeps the days that have a row and those still to come', () => withLedger(env => {
  const { repeating } = env.stores;
  const { members } = env.stores;
  const entry = make(env, { ...POWER, approx: false, first_day: '2026-12-01', interval_months: 1 });
  const ctx = ctxOf(1, at('2026-12-12'));
  members.setActive(2, { version: 1, active: false }, ctx);
  repeating.bookDue(system('2026-12-12'));
  assert.equal(env.db.get('SELECT COUNT(*) AS n FROM expense WHERE repeating_id = ?', entry.id).n, 0, 'blocked by the inactive person');
  repeating.end(entry.id, { version: 1, day: '2027-02-15' }, ctx);
  members.setActive(2, { version: 2, active: true }, ctx);
  repeating.bookDue(system('2026-12-12'));
  const days = repeating.dueOn({ from: '2026-12-01', to: '2027-02-28', now: at('2026-12-12') }).map(d => [d.day, d.state]);
  assert.deepEqual(days, [['2027-01-01', 'due'], ['2027-02-01', 'due']], 'December is gone for good, January and February still book');
}));

test('an end date before a waiting due day is refused, a later one is accepted', () => withLedger(env => {
  const { repeating } = env.stores;
  const entry = make(env, POWER);
  const ctx = ctxOf(1, at('2027-01-05'));
  repeating.confirm(entry.id, { version: 1, due_day: '2026-12-01', amount: 13000 }, ctx);
  assert.equal(repeating.waiting({ now: ctx.now })[0].due_day, '2027-01-01');
  const refused = thrown(() => repeating.update(entry.id, { version: 2, last_day: '2026-12-31' }, ctx));
  assert.ok(refused instanceof ConflictError);
  assert.deepEqual([refused.field, refused.key], ['last_day', 'error.repeat.waiting_end']);
  assert.equal(repeating.get(entry.id).last_day, null, 'nothing changed');
  assert.equal(repeating.waiting({ now: ctx.now }).length, 1, 'the day still waits');
  assert.equal(repeating.update(entry.id, { version: 2, last_day: '2027-03-31' }, ctx).last_day, '2027-03-31');
  assert.equal(repeating.update(entry.id, { version: 3, last_day: '2027-01-31' }, ctx).last_day, '2027-01-31', 'the waiting day is inside the new end');
}));

test('an approximate entry ended with a future date keeps its days up to that date waiting, and none after it', () => withLedger(env => {
  const { repeating } = env.stores;
  const entry = make(env, { ...POWER, first_day: '2027-01-01' });
  repeating.end(entry.id, { version: 1, day: '2027-02-28' }, ctxOf(1, at('2026-12-12')));
  const january = ctxOf(1, at('2027-01-05'));
  assert.deepEqual(repeating.waiting({ now: january.now }).map(w => [w.id, w.due_day, w.later]), [[entry.id, '2027-01-01', 0]]);
  assert.equal(repeating.confirm(entry.id, { version: 2, due_day: '2027-01-01', amount: 12500 }, january).created, true);
  const march = ctxOf(1, at('2027-03-10'));
  assert.deepEqual(repeating.waiting({ now: march.now }).map(w => w.due_day), ['2027-02-01']);
  repeating.confirm(entry.id, { version: 3, due_day: '2027-02-01', amount: 12600 }, march);
  assert.deepEqual(repeating.waiting({ now: march.now }), [], 'March is after the end');
}));

test('an approximate entry ended today has no waiting day from before the end', () => withLedger(env => {
  const { repeating } = env.stores;
  const entry = make(env, { ...POWER, first_day: '2026-11-01' });
  repeating.confirm(entry.id, { version: 1, due_day: '2026-12-01', amount: 12000 }, ctxOf(1, at('2026-12-05')));
  repeating.end(entry.id, { version: 2 }, ctxOf(1, at('2026-12-06')));
  assert.deepEqual(repeating.waiting({ now: at('2026-12-20') }), []);
}));
