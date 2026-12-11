// The chore store: creating and checking, the rotation over weeks, the three
// states of a week (ticked, handed over, skipped) with their undo and their
// versions, how a person who leaves is taken out, the order that changes from
// next week, soft delete and pause, the history, the export and the walls
// between households.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { MAX_AHEAD, MAX_CHORES, MAX_NAME, MAX_NOTE, MAX_ROTATION } from '../src/store/chores.mjs';
import { NOW, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

// 5 December 2026 is a Saturday: this week is the one of Monday 30 November.
const W0 = '2026-11-30';
const W1 = '2026-12-07';
const W2 = '2026-12-14';
const W3 = '2026-12-21';
const W4 = '2026-12-28';
const W5 = '2027-01-04';
/** A context on `day` at noon UTC. */
const on = (by, day) => ctxOf(by, new Date(`${day}T12:00:00Z`));

const make = (stores, input = {}, by = 1) => stores.chores.create({ name: 'Example_Dishes', members: [1, 2, 3], ...input }, ctxOf(by));
const holders = (stores, weeks) => weeks.map(week => stores.chores.board(week)[0]?.holder ?? null);
const mark = (stores, id, input, by = 1, ctx = ctxOf(by)) => stores.chores.mark(id, input, ctx);

test('a chore has a name, a note, a start week and its people in order, and starts at version 1 in this week', () => withLedger(({ stores }) => {
  const chore = make(stores, { name: '  Example_Dishes ', note: 'Every pan', members: [3, 1, 2] });
  assert.deepEqual(chore, {
    id: chore.id, name: 'Example_Dishes', note: 'Every pan', start_week: W0, paused: false, deleted_at: null, version: 1, created_by: 1, created_at: NOW.toISOString(),
    members: [3, 1, 2],
  }, 'the order of the people is the order given, the start the Monday of the current week');
  assert.equal(stores.chores.create({ name: 'Example_Bins', members: [1], start_week: W1 }, ctxOf(2)).start_week, W1);
  assert.deepEqual(stores.chores.get(chore.id, { now: NOW }), chore);
  assert.deepEqual(stores.chores.list({ now: NOW }).map(c => c.name), ['Example_Dishes', 'Example_Bins']);
}, { people: 3 }));

test('name, note, people and start are checked, and a refusal writes nothing', () => withLedger(({ stores, db }) => {
  const refused = (input, field, key) => {
    const err = thrown(() => stores.chores.create({ name: 'Example_X', members: [1, 2], ...input }, ctxOf(1)));
    assert.ok(err instanceof ValidationError, JSON.stringify(input));
    assert.deepEqual([err.field, err.key], [field, key], JSON.stringify(input));
  };
  refused({ name: '   ' }, 'name', 'error.chore.name');
  refused({ name: 'a'.repeat(MAX_NAME + 1) }, 'name', 'error.chore.name');
  refused({ name: 7 }, 'name', 'error.chore.name');
  refused({ note: 'n'.repeat(MAX_NOTE + 1) }, 'note', 'error.chore.note');
  refused({ members: [] }, 'members', 'error.chore.members');
  refused({ members: undefined }, 'members', 'error.chore.members');
  refused({ members: [1, 1] }, 'members', 'error.chore.members');
  refused({ members: [1, 99] }, 'members', 'error.chore.members');
  refused({ members: ['1'] }, 'members', 'error.chore.members');
  refused({ start_week: '2026-12-08' }, 'start_week', 'error.chore.start');
  refused({ start_week: '2026-11-23' }, 'start_week', 'error.chore.start');
  refused({ start_week: '2028-01-03' }, 'start_week', 'error.chore.start');
  assert.equal(stores.chores.create({ name: 'a'.repeat(MAX_NAME), note: 'n'.repeat(MAX_NOTE), members: [1, 2] }, ctxOf(1)).version, 1, 'the limits themselves are allowed');
  assert.equal(stores.chores.create({ name: 'Example_Late', members: [1], start_week: '2027-11-29' }, ctxOf(1)).start_week, '2027-11-29', 'up to 52 weeks ahead');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM chore').n, 2);
  assert.ok(thrown(() => stores.chores.create({ name: 'Example_X', members: [1] }, {})) instanceof TypeError);
  assert.ok(thrown(() => stores.chores.create({ name: 'Example_X', members: [1] }, ctxOf(99))) instanceof TypeError, 'a writer who is no member of the household');
}));

test('only active people can be in a rotation, and no more than twelve', () => withLedger(({ stores, db }) => {
  stores.members.setActive(2, { active: false, version: 1 }, ctxOf(1));
  assert.equal(thrown(() => make(stores, { members: [1, 2] })).key, 'error.chore.members');
  for (let id = 6; id <= 6 + MAX_ROTATION; id += 1) {
    db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (?, 1, ?, ?, 'de', 'member', ?)", id, `Example_P${id}`, `P${String(id).padStart(2, 'A')}`.slice(0, 3), NOW.toISOString());
  }
  const twelve = Array.from({ length: MAX_ROTATION }, (_, i) => 6 + i);
  assert.equal(make(stores, { members: twelve }).members.length, MAX_ROTATION);
  assert.equal(thrown(() => make(stores, { members: [...twelve, 6 + MAX_ROTATION] })).key, 'error.chore.members');
}, { people: 3 }));

test('a household keeps at most MAX_CHORES: the deleted ones do not count, and a restore may not go over', () => withLedger(({ stores }) => {
  const first = make(stores, { name: 'Example_First' });
  for (let i = 1; i < MAX_CHORES; i += 1) make(stores, { name: `Example_Chore_${i}` });
  assert.equal(stores.chores.count(), MAX_CHORES);
  assert.deepEqual([thrown(() => make(stores)).field, thrown(() => make(stores)).key], ['name', 'error.chore.full']);
  const gone = stores.chores.remove(first.id, { version: 1 }, ctxOf(1));
  make(stores, { name: 'Example_Replacement' });
  const err = thrown(() => stores.chores.restore(first.id, { version: gone.version }, ctxOf(1)));
  assert.equal(err.key, 'error.chore.full');
  assert.equal(stores.chores.get(first.id, { now: NOW }).deleted_at !== null, true, 'the refused restore changed nothing');
}, { people: 3 }));

test('who has a chore is worked out from the start week: week n takes place n mod length, and next week is another person', () => withLedger(({ stores }) => {
  make(stores);
  assert.deepEqual(holders(stores, [W0, W1, W2, W3, W4, W5]), [1, 2, 3, 1, 2, 3]);
  const row = stores.chores.board(W0)[0];
  assert.deepEqual([row.rotation, row.holder, row.status, row.state_version, row.done, row.handed_to, row.skipped], [1, 1, 'open', 0, null, null, null]);
  assert.deepEqual(stores.chores.board('2026-11-23'), [], 'before its start week a chore is not on the board');
  assert.ok(thrown(() => stores.chores.board('2026-12-08')) instanceof ValidationError, 'a day that is not a Monday');
  assert.equal(stores.db, undefined);
}, { people: 3 }));

test('a rotation of one person, and one with nobody left in it, both have an answer', () => withLedger(({ stores, db }) => {
  make(stores, { members: [2] });
  assert.deepEqual(holders(stores, [W0, W1, W2]), [2, 2, 2]);
  // Everybody in the rotation leaves: nobody has it any more, and the board says so.
  stores.members.setActive(2, { active: false, version: 1 }, ctxOf(1));
  assert.deepEqual(holders(stores, [W0, W1]), [2, null], 'this week is as it was, next week nobody');
  assert.equal(stores.chores.board(W1)[0].status, 'nobody');
  assert.equal(thrown(() => mark(stores, 1, { week: W1, action: 'done', version: 0 })).key, 'error.chore.future');
  assert.equal(thrown(() => mark(stores, 1, { week: W1, action: 'skip', version: 0 })).key, 'error.chore.nobody');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM chore_week').n, 0);
}, { people: 3 }));

test('a repeated skip after the only holder left is the skip that is stored, not a refusal', () => withLedger(({ stores }) => {
  make(stores, { members: [2] });
  const skipped = mark(stores, 1, { week: W1, action: 'skip', version: 0 });
  stores.members.setActive(2, { active: false, version: 1 }, ctxOf(1));
  assert.equal(stores.chores.board(W1)[0].status, 'skipped');
  assert.deepEqual(mark(stores, 1, { week: W1, action: 'skip', version: 1 }), skipped, 'the same answer as the first time');
}, { people: 3 }));

test('a chore that starts later shows the rotation it was given, not an empty one', () => withLedger(({ stores }) => {
  const chore = make(stores, { members: [2, 1], start_week: W4 });
  assert.deepEqual(chore.members, [2, 1]);
  assert.deepEqual(stores.chores.get(chore.id, { now: NOW }).members, [2, 1]);
  assert.equal(make(stores, { members: [3], start_week: W1 }).members[0], 3, 'a chore that is current still shows next week');
}, { people: 3 }));

test('ticking: anybody may tick, with who and when; the same tick again changes nothing; undo takes it back', () => withLedger(({ stores, db }) => {
  const { id } = make(stores);
  const later = on(2, '2026-12-02');
  const done = mark(stores, id, { week: W0, action: 'done', version: 0 }, 2, later);
  assert.deepEqual(done, { week: W0, state_version: 1, done: { by: 2, at: '2026-12-02T12:00:00.000Z' }, handed_to: null, handed: null, skipped: null });
  assert.equal(stores.chores.board(W0)[0].status, 'done');
  const ops = () => db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'chore'").n;
  const before = ops();
  assert.deepEqual(mark(stores, id, { week: W0, action: 'done', version: 1 }, 3, on(3, '2026-12-04')), done, 'a second tick keeps who and when');
  assert.equal(ops(), before, 'and writes no history row');
  const undone = mark(stores, id, { week: W0, action: 'undone', version: 1 });
  assert.deepEqual([undone.done, undone.state_version], [null, 2]);
  assert.equal(stores.chores.board(W0)[0].status, 'open');
  assert.equal(mark(stores, id, { week: W0, action: 'undone', version: 2 }).state_version, 2, 'undoing what is not done changes nothing');
  assert.equal(mark(stores, id, { week: W0, action: 'done', version: 2 }).state_version, 3);
}, { people: 3 }));

test('a week that has not begun cannot be ticked, a week that has passed can', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  assert.equal(thrown(() => mark(stores, id, { week: W1, action: 'done', version: 0 })).key, 'error.chore.future');
  const later = on(1, '2026-12-16');
  assert.equal(mark(stores, id, { week: W0, action: 'done', version: 0 }, 1, later).done.by, 1, 'a tick a fortnight late');
}, { people: 3 }));

test('handing over: the week goes to the other person and back, the rotation does not move', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  const handed = mark(stores, id, { week: W1, action: 'handover', to: 1, version: 0 }, 2);
  assert.deepEqual([handed.handed_to, handed.handed.by, handed.handed.to], [1, 2, 1]);
  const row = stores.chores.board(W1)[0];
  assert.deepEqual([row.rotation, row.holder, row.status], [2, 1, 'open'], 'the rotation says 2, the week is 1\'s');
  assert.deepEqual(holders(stores, [W0, W2, W3]), [1, 3, 1], 'the other weeks are as they were');
  assert.equal(mark(stores, id, { week: W1, action: 'handover', to: 1, version: 1 }).state_version, 1, 'handing over to the same person again writes nothing');
  assert.equal(mark(stores, id, { week: W1, action: 'handover', to: 3, version: 1 }).handed_to, 3, 'handing it on again replaces the person');
  const back = mark(stores, id, { week: W1, action: 'unhandover', version: 2 });
  assert.deepEqual([back.handed_to, back.handed, back.state_version], [null, null, 3]);
  assert.equal(stores.chores.board(W1)[0].holder, 2);
  const refused = (to, field, key) => {
    const err = thrown(() => mark(stores, id, { week: W1, action: 'handover', to, version: 3 }));
    assert.deepEqual([err.field, err.key], [field, key], String(to));
  };
  refused(2, 'to', 'error.chore.same');
  refused(99, 'to', 'error.chore.to');
  refused('3', 'to', 'error.chore.to');
  refused(undefined, 'to', 'error.chore.to');
  stores.members.setActive(3, { active: false, version: 1 }, ctxOf(1));
  refused(3, 'to', 'error.chore.to');
}, { people: 3 }));

test('skipping: nobody has it that week and the rotation does not shift; undo gives it back', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  const skipped = mark(stores, id, { week: W1, action: 'skip', version: 0 }, 3);
  assert.deepEqual([skipped.skipped.by, skipped.done, skipped.handed_to], [3, null, null]);
  const row = stores.chores.board(W1)[0];
  assert.deepEqual([row.holder, row.rotation, row.status], [null, 2, 'skipped']);
  assert.deepEqual(holders(stores, [W2, W3]), [3, 1], 'the turn that was skipped is not made up: the next week is the next person');
  assert.equal(mark(stores, id, { week: W1, action: 'skip', version: 1 }).state_version, 1, 'a second skip writes nothing');
  assert.equal(mark(stores, id, { week: W1, action: 'unskip', version: 1 }).skipped, null);
  assert.equal(stores.chores.board(W1)[0].holder, 2);
}, { people: 3 }));

test('done, handed over and skipped exclude each other, and the refusal says which one is in the way', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  const key = (week, action, version, extra = {}) => thrown(() => mark(stores, id, { week, action, version, ...extra }));
  assert.equal(mark(stores, id, { week: W0, action: 'done', version: 0 }).state_version, 1);
  assert.deepEqual([key(W0, 'skip', 1).key, key(W0, 'handover', 1, { to: 2 }).key], ['error.chore.done', 'error.chore.done']);
  mark(stores, id, { week: W1, action: 'skip', version: 0 });
  assert.deepEqual([key(W1, 'handover', 1, { to: 1 }).key, key(W1, 'done', 1).key], ['error.chore.skipped', 'error.chore.skipped']);
  mark(stores, id, { week: W2, action: 'handover', to: 1, version: 0 });
  assert.equal(key(W2, 'skip', 1).key, 'error.chore.handed');
  assert.ok(key(W0, 'skip', 1) instanceof ConflictError);
}, { people: 3 }));

test('every write of a week quotes its version: a stale one is a StaleError with the stored version, and nothing is written', () => withLedger(({ stores, db }) => {
  const { id } = make(stores);
  mark(stores, id, { week: W0, action: 'done', version: 0 });
  for (const version of [0, 2, 9]) {
    const err = thrown(() => mark(stores, id, { week: W0, action: 'undone', version }));
    assert.ok(err instanceof StaleError, String(version));
    assert.equal(err.current, 1);
  }
  assert.equal(thrown(() => mark(stores, id, { week: W0, action: 'undone' })).key, 'error.version.missing');
  assert.equal(thrown(() => mark(stores, id, { week: W0, action: 'undone', version: -1 })).key, 'error.version.missing');
  assert.equal(thrown(() => mark(stores, id, { week: W0, action: 'undone', version: '1' })).key, 'error.version.missing');
  assert.equal(db.get('SELECT version FROM chore_week WHERE chore_id = ?', id).version, 1);
  // Two people on the same untouched week: the second tick is stale, whoever was first.
  mark(stores, id, { week: W1, action: 'skip', version: 0 }, 1);
  assert.equal(thrown(() => mark(stores, id, { week: W1, action: 'skip', version: 0 }, 2)).current, 1);
}, { people: 3 }));

test('the week and the action are checked, and so is the chore', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  const refused = (input, field, key) => {
    const err = thrown(() => mark(stores, id, { version: 0, action: 'skip', week: W1, ...input }));
    assert.deepEqual([err.field, err.key], [field, key], JSON.stringify(input));
  };
  refused({ week: '2026-12-08' }, 'week', 'error.chore.week');
  refused({ week: '2026-02-30' }, 'week', 'error.chore.week');
  refused({ week: undefined }, 'week', 'error.chore.week');
  refused({ week: '2026-11-23' }, 'week', 'error.chore.week');
  refused({ week: '2027-02-08' }, 'week', 'error.chore.week');
  refused({ action: 'tick' }, 'action', 'error.chore.action');
  refused({ action: undefined }, 'action', 'error.chore.action');
  assert.equal(mark(stores, id, { version: 0, action: 'skip', week: '2027-01-25' }).skipped !== null, true, `${MAX_AHEAD} weeks ahead is the last`);
  assert.ok(thrown(() => mark(stores, 99, { version: 0, action: 'skip', week: W1 })) instanceof NotFoundError);
  assert.ok(thrown(() => mark(stores, 0, { version: 0, action: 'skip', week: W1 })) instanceof NotFoundError);
  assert.ok(thrown(() => mark(stores, id, { version: 0, action: 'skip', week: W1 }, 1, { by: null, now: NOW })) instanceof TypeError, 'the system does not tick');
}, { people: 3 }));

test('pause: nobody has it and nothing can be set, but the rotation goes on; resume gives it back', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  const paused = stores.chores.pause(id, { version: 1 }, ctxOf(1));
  assert.deepEqual([paused.paused, paused.version], [true, 2]);
  assert.deepEqual(stores.chores.board(W0), [], 'a paused chore is not on the board');
  assert.deepEqual(stores.chores.weeksOf(1, W0, W5), [], 'and not in the feed');
  assert.equal(thrown(() => mark(stores, id, { week: W0, action: 'done', version: 0 })).key, 'error.chore.paused');
  assert.equal(thrown(() => stores.chores.pause(id, { version: 2 }, ctxOf(1))).key, 'error.chore.paused');
  assert.equal(thrown(() => stores.chores.resume(id, { version: 1 }, ctxOf(1))).current, 2);
  const resumed = stores.chores.resume(id, { version: 2 }, ctxOf(1));
  assert.equal(resumed.paused, false);
  assert.deepEqual(holders(stores, [W0, W1, W2]), [1, 2, 3], 'the weeks that passed while it was paused were counted');
  assert.equal(thrown(() => stores.chores.resume(id, { version: 3 }, ctxOf(1))).key, 'error.chore.not_paused');
}, { people: 3 }));

test('delete is soft: the weeks stay, a restore brings the chore back as it was, and each in the wrong state is a conflict', () => withLedger(({ stores, db }) => {
  const { id } = make(stores);
  mark(stores, id, { week: W0, action: 'done', version: 0 });
  assert.equal(thrown(() => stores.chores.restore(id, { version: 1 }, ctxOf(1))).key, 'error.chore.not_deleted');
  const gone = stores.chores.remove(id, { version: 1 }, ctxOf(2));
  assert.equal(gone.deleted_at, NOW.toISOString());
  assert.deepEqual(stores.chores.list({ now: NOW }), []);
  assert.deepEqual(stores.chores.list({ now: NOW, removed: true }).map(c => c.id), [id]);
  assert.deepEqual(stores.chores.board(W0), []);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM chore_week').n, 1, 'the week row is still there');
  for (const act of [() => stores.chores.remove(id, { version: 2 }, ctxOf(1)), () => stores.chores.pause(id, { version: 2 }, ctxOf(1)), () => mark(stores, id, { week: W0, action: 'undone', version: 1 }),
    () => stores.chores.update(id, { name: 'Example_X', version: 2 }, ctxOf(1))]) {
    assert.equal(thrown(act).key, 'error.chore.deleted');
  }
  assert.equal(thrown(() => stores.chores.restore(id, { version: 1 }, ctxOf(1))).current, 2);
  const back = stores.chores.restore(id, { version: 2 }, ctxOf(1));
  assert.deepEqual([back.deleted_at, back.version], [null, 3]);
  assert.equal(stores.chores.board(W0)[0].status, 'done', 'the tick survived the delete');
}, { people: 3 }));

test('rename and a new order: the name is at once, the order from next week, and the weeks up to then are not worked out again', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  const same = holders(stores, [W0, W1, W2, W3]);
  const updated = stores.chores.update(id, { name: 'Example_Pots', note: 'Soak first', members: [3, 2, 1], version: 1 }, ctxOf(2));
  assert.deepEqual([updated.name, updated.note, updated.members, updated.version], ['Example_Pots', 'Soak first', [3, 2, 1], 2]);
  assert.equal(holders(stores, [W0])[0], 1, 'this week is not touched');
  // From the week of 7 December the order is 3, 2, 1 with the rotation starting from the person after this week's: 1 had it, so next is 3.
  assert.deepEqual(holders(stores, [W1, W2, W3, W4]), [3, 2, 1, 3]);
  assert.notDeepEqual(holders(stores, [W1, W2, W3]), same.slice(1));
  // A second change in the same week replaces the first from next week; it does not stack up.
  stores.chores.update(id, { name: 'Example_Pots', members: [2, 3], version: 2 }, ctxOf(1));
  assert.deepEqual(holders(stores, [W0, W1, W2, W3]), [1, 2, 3, 2]);
  assert.deepEqual(stores.chores.get(id, { now: NOW }).members, [2, 3]);
  // Without `members` the order is kept.
  assert.deepEqual(stores.chores.update(id, { name: 'Example_Pots', version: 3 }, ctxOf(1)).members, [2, 3]);
  assert.equal(thrown(() => stores.chores.update(id, { name: 'Example_Pots', version: 3 }, ctxOf(1))).current, 4);
  assert.equal(thrown(() => stores.chores.update(id, { name: '', version: 4 }, ctxOf(1))).key, 'error.chore.name');
  assert.equal(thrown(() => stores.chores.update(id, { name: 'X', members: [1, 1], version: 4 }, ctxOf(1))).key, 'error.chore.members');
}, { people: 3 }));

test('the order changes from next week even when it changes late on a Sunday in Zurich', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  // 23:30 on Sunday 6 December in Zurich is still the week of 30 November, and 00:30 on Monday is already the next one.
  const sunday = ctxOf(1, new Date('2026-12-06T22:30:00Z'));
  stores.chores.update(id, { name: 'Example_Dishes', members: [2, 1], version: 1 }, sunday);
  assert.deepEqual(holders(stores, [W0, W1, W2]), [1, 2, 1], 'the change took effect on 7 December');
  const monday = ctxOf(1, new Date('2026-12-06T23:30:00Z'));
  stores.chores.update(id, { name: 'Example_Dishes', members: [1, 2], version: 2 }, monday);
  assert.deepEqual(holders(stores, [W1, W2, W3]), [2, 1, 2], 'a change at 00:30 on Monday waits until 14 December');
}, { people: 3 }));

test('a person who is switched off leaves the rotation from next week: the weeks that have begun keep their holder and the others keep their order', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  assert.deepEqual(holders(stores, [W0, W1, W2, W3, W4]), [1, 2, 3, 1, 2], 'before');
  // On 16 December, the week of the 14th, Mara (2) is switched off.
  const wednesday = on(1, '2026-12-16');
  stores.members.setActive(2, { active: false, version: 1 }, wednesday);
  assert.deepEqual(holders(stores, [W0, W1, W2]), [1, 2, 3], 'the weeks up to and including this one are as they were, Mara\'s too');
  assert.deepEqual(holders(stores, [W3, W4, W5, '2027-01-11']), [1, 3, 1, 3], 'from the 21st Luca and Noah take turns, in their order, nobody twice in a row');
  assert.deepEqual(stores.chores.get(id, wednesday).members, [1, 3]);
  // Back in the household she is not back in the rotation: that is the form's job.
  stores.members.setActive(2, { active: true, version: 2 }, wednesday);
  assert.deepEqual(stores.chores.get(id, wednesday).members, [1, 3]);
  stores.chores.update(id, { name: 'Example_Dishes', members: [1, 2, 3], version: 1 }, wednesday);
  assert.deepEqual(holders(stores, [W1, W2, W3, W4]), [2, 3, 1, 2], 'put back from the 21st; the weeks before are untouched');
}, { people: 3 }));

test('a person who moved out is left out from the Monday after their last day, and the weeks before are not worked out again', () => withLedger(({ stores, db }) => {
  make(stores);
  const same = holders(stores, [W0, W1, W2, W3, W4]);
  assert.deepEqual(same, [1, 2, 3, 1, 2]);
  db.run("UPDATE member SET moved_out = '2026-12-10' WHERE id = 2");
  assert.deepEqual(holders(stores, [W0, W1, W2, W3, W4]), [1, 2, 3, 1, 3], 'Mara is there on Monday the 7th, gone on the 14th; the 28th would have been hers');
  db.run("UPDATE member SET moved_out = '2026-12-14' WHERE id = 2");
  assert.deepEqual(holders(stores, [W2]), [3], 'the last day she lives there is a Monday: the week is hers by the rotation only if it was her turn');
  db.run("UPDATE member SET moved_out = NULL, moved_in = '2026-12-09' WHERE id = 2");
  assert.deepEqual(holders(stores, [W0, W1, W2]), [1, 3, 1], 'moving in on a Wednesday: she is in from the next Monday');
}, { people: 3 }));

test('a person in a rotation, or who ticked a week, is part of the history and cannot be removed from the household', () => withLedger(({ stores }) => {
  make(stores, { members: [1, 2] });
  const err = thrown(() => stores.members.remove(3, ctxOf(1)));
  assert.equal(err, undefined, 'Noah is in no rotation and has done nothing: he can go');
  assert.equal(thrown(() => stores.members.remove(2, ctxOf(1))).key, 'error.member.has_bookings');
}, { people: 3 }));

test('every write leaves one history row with the chore before and after, and a tick names the week', () => withLedger(({ stores, db }) => {
  const { id } = make(stores);
  stores.chores.update(id, { name: 'Example_Pots', version: 1 }, ctxOf(2));
  mark(stores, id, { week: W0, action: 'done', version: 0 }, 3);
  stores.chores.pause(id, { version: 2 }, ctxOf(1));
  const rows = db.all("SELECT member_id, action, before, after FROM op WHERE entity = 'chore' AND entity_id = ? ORDER BY id", id).map(r => ({ ...r, before: r.before && JSON.parse(r.before), after: r.after && JSON.parse(r.after) }));
  assert.deepEqual(rows.map(r => [r.member_id, r.action]), [[1, 'create'], [2, 'update'], [3, 'week_done'], [1, 'pause']]);
  assert.equal(rows[1].before.name, 'Example_Dishes');
  assert.equal(rows[1].after.name, 'Example_Pots');
  assert.deepEqual([rows[2].before.done, rows[2].after.week, rows[2].after.done.by], [null, W0, 3]);
}, { people: 3 }));

test('the export holds the chores with their rotation rows and the weeks that have a state; deleted chores only when asked', () => withLedger(({ stores }) => {
  const { id } = make(stores);
  mark(stores, id, { week: W0, action: 'done', version: 0 }, 2);
  mark(stores, id, { week: W1, action: 'skip', version: 0 }, 3);
  const gone = make(stores, { name: 'Example_Gone', members: [1] });
  stores.chores.remove(gone.id, { version: 1 }, ctxOf(1));
  const data = stores.exporter.data();
  assert.deepEqual(data.chores.map(c => c.name), ['Example_Dishes']);
  assert.deepEqual(data.chores[0].rotation, [{ member: 1, position: 0, from_week: W0, to_week: null }, { member: 2, position: 1, from_week: W0, to_week: null }, { member: 3, position: 2, from_week: W0, to_week: null }]);
  assert.deepEqual(data.chores[0].weeks.map(w => [w.week, w.done_by, w.skipped_by, w.version]), [[W0, 2, null, 1], [W1, null, 3, 1]]);
  assert.equal(data.chores[0].paused, false);
  assert.deepEqual(stores.exporter.data({ includeDeleted: true }).chores.map(c => c.name), ['Example_Dishes', 'Example_Gone']);
}, { people: 3 }));

test('the table refuses what code should never write: a week that is not a Monday, a skipped week that is also done, a person of another household', () => withLedger(({ stores, db }) => {
  const { id } = make(stores);
  const insert = (week, columns = '', values = []) => () => db.run(
    `INSERT INTO chore_week (household_id, chore_id, week${columns}) VALUES (1, ?, ?${values.map(() => ', ?').join('')})`, id, week, ...values,
  );
  assert.throws(insert('2026-12-08'), /CHECK/);
  assert.throws(insert(W1, ', done_by, done_at, skipped_by, skipped_at', [1, 'x', 1, 'y']), /CHECK/);
  assert.throws(insert(W1, ', done_by', [1]), /CHECK/);
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Other', '2026-12', '2026-12', ?)", NOW.toISOString());
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (9, 2, 'Noah', 'NZ', 'de', 'admin', ?)", NOW.toISOString());
  assert.throws(insert(W1, ', done_by, done_at', [9, 'x']), /crosses households/);
  assert.throws(() => db.run('INSERT INTO chore_member (household_id, chore_id, member_id, position, from_week) VALUES (1, ?, 9, 5, ?)', id, W1), /crosses households/);
  assert.throws(() => db.run('INSERT INTO chore_member (household_id, chore_id, member_id, position, from_week) VALUES (2, ?, 9, 5, ?)', id, W1), /crosses households/);
  assert.throws(() => db.run("INSERT INTO chore (household_id, name, start_week, created_at, created_by) VALUES (1, 'x', ?, 'x', 9)", W0), /crosses households/);
  assert.throws(() => db.run('UPDATE chore SET household_id = 2 WHERE id = ?', id), /crosses households/);
  assert.throws(() => db.run('UPDATE chore_member SET to_week = from_week WHERE chore_id = ?', id), /CHECK/);
}, { people: 3 }));

test('two households never see each other\'s chores, and a tick, a hand-over or a person of the other household is refused', () => withLedger(({ stores, root, db }) => {
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Other', '2026-12', '2026-12', ?)", NOW.toISOString());
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (9, 2, 'Noah', 'NZ', 'de', 'admin', ?)", NOW.toISOString());
  const other = root.forHousehold(2);
  const mine = make(stores);
  mark(stores, mine.id, { week: W0, action: 'done', version: 0 });
  assert.deepEqual(other.chores.list({ now: NOW }), []);
  assert.deepEqual(other.chores.board(W0), []);
  assert.deepEqual(other.exporter.data().chores, []);
  assert.deepEqual(other.chores.weeksOf(9, W0, W5), []);
  for (const act of [() => other.chores.get(mine.id, { now: NOW }), () => other.chores.update(mine.id, { name: 'X', version: 1 }, ctxOf(9)), () => other.chores.pause(mine.id, { version: 1 }, ctxOf(9)),
    () => other.chores.remove(mine.id, { version: 1 }, ctxOf(9)), () => mark(other, mine.id, { week: W0, action: 'undone', version: 1 }, 9)]) {
    assert.ok(thrown(act) instanceof NotFoundError);
  }
  assert.equal(stores.chores.board(W0)[0].status, 'done');
  assert.equal(thrown(() => other.chores.create({ name: 'Example_X', members: [1] }, ctxOf(9))).key, 'error.chore.members', 'a person of another household is not in this one');
  assert.ok(thrown(() => mark(stores, mine.id, { week: W1, action: 'handover', to: 9, version: 0 })) instanceof ValidationError);
  assert.ok(thrown(() => mark(stores, mine.id, { week: W1, action: 'skip', version: 0 }, 9)) instanceof TypeError, 'a writer of the other household');
}, { people: 3 }));

test('an edit that removes this week\'s holder hands the next turn to the person after them in the old order, not to the first of the new one', () => withLedger(({ stores }) => {
  // Order 3, 2, 1 from W0: 3, 2, 1, 3, 2. On 8 December (week W1, person 2 has it) the order becomes 3, 1: the old position of 2 is 1, and 1 is at position 1 now.
  const chore = make(stores, { members: [3, 2, 1] });
  assert.deepEqual(holders(stores, [W0, W1, W2]), [3, 2, 1]);
  stores.chores.update(chore.id, { name: 'Example_Dishes', members: [3, 1], version: 1 }, on(1, '2026-12-08'));
  assert.deepEqual(holders(stores, [W0, W1, W2, W3, W4]), [3, 2, 1, 3, 1], 'W2 goes to 1, who comes after 2, and the turn goes on from there');
  // The last person of the order goes: the turn wraps to the first.
  const wrap = make(stores, { name: 'Example_Bins', members: [1, 2, 3] });
  stores.chores.update(wrap.id, { name: 'Example_Bins', members: [1, 2], version: 1 }, on(1, '2026-12-15'));
  assert.deepEqual([W0, W1, W2, W3].map(week => stores.chores.board(week)[1].holder), [1, 2, 3, 1], 'W2 is 3 as it was; from W3, 1 follows 3 round the end of the order');
}, { people: 3 }));
