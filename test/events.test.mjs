import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { NOW, clientId, thrown, withLedger } from './fixtures/ledger.mjs';

const refusal = (fn, Class, key, field) => {
  const err = thrown(fn);
  assert.ok(err instanceof Class, `expected ${Class.name}, got ${err}`);
  if (key !== undefined) assert.equal(err.key, key);
  if (field !== undefined) assert.equal(err.field, field);
  return err;
};
const input = (over = {}) => ({
  client_id: clientId(), title: 'Example_Bins out', place: 'Example_Yard', note: 'Example_Both bins', start_day: '2027-01-07', start_time: '07:00', end_day: '2027-01-07', end_time: '07:30', recurrence: 'weekly', ...over,
});
const create = ({ stores, ctx }, over, by = 1) => stores.events.create(input(over), ctx(by));
const counts = db => ({ event: db.get('SELECT COUNT(*) AS n FROM event').n, member: db.get('SELECT COUNT(*) AS n FROM event_member').n, op: db.get('SELECT COUNT(*) AS n FROM op').n });

/** A second household with its own administrator (member id 3, Mara's namesake is not needed). */
const second = root => {
  const { household, member } = root.access.createHousehold({ email: 'nora@example.com', household: 'Example_Other', name: 'Nora', short: 'NO', language: 'de' }, NOW);
  return { household, member, stores: root.forHousehold(household) };
};

test('create stores an all-day or a timed event with its people and one history row, and shows no retry key', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const timed = create(ctx, { members: [2, 1] });
  assert.equal(timed.created, true);
  assert.deepEqual(timed.event, {
    id: 1, title: 'Example_Bins out', place: 'Example_Yard', note: 'Example_Both bins', start_day: '2027-01-07', start_time: '07:00', end_day: '2027-01-07', end_time: '07:30',
    recurrence: 'weekly', recur_until: null, category: 'other', version: 1, created_by: 1, created_at: NOW.toISOString(), deleted_at: null, members: [1, 2], skips: [],
  });
  assert.equal('client_id' in timed.event, false);
  const allDay = create(ctx, { title: 'Example_Trip', place: undefined, note: undefined, start_time: null, end_time: undefined, end_day: '2027-02-03', start_day: '2027-02-01', recurrence: undefined }, 2);
  assert.deepEqual([allDay.event.start_time, allDay.event.end_time, allDay.event.place, allDay.event.note, allDay.event.recurrence, allDay.event.members], [null, null, '', '', 'none', []]);
  const empty = create(ctx, { start_time: '', end_time: '', recur_until: '', members: [], recurrence: 'none' });
  assert.deepEqual([empty.event.start_time, empty.event.recur_until], [null, null], 'empty strings from a form mean missing');
  const [op] = stores.events.history(1);
  assert.deepEqual(op, { id: op.id, at: NOW.toISOString(), by: 1, entity: 'event', entity_id: 1, action: 'create', before: null, after: timed.event });
  assert.deepEqual(counts(db), { event: 3, member: 2, op: 2 + 3 });
  assert.deepEqual(stores.events.get(1), timed.event);
}));

test('a repeat of the same client id and body returns the stored event and writes nothing; another body is saved_before', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const body = input({ members: [2] });
  const first = stores.events.create(body, ctx.ctx(1));
  const before = counts(db);
  const again = stores.events.create({ ...body, members: [2], title: '  Example_Bins out ' }, ctx.ctx(1));
  assert.equal(again.created, false);
  assert.deepEqual(again.event, first.event);
  assert.deepEqual(counts(db), before);
  refusal(() => stores.events.create({ ...body, title: 'Example_Other' }, ctx.ctx(1)), ConflictError, 'error.booking.saved_before', 'client_id');
  refusal(() => stores.events.create({ ...body, members: [] }, ctx.ctx(1)), ConflictError, 'error.booking.saved_before');
  refusal(() => stores.events.create({ ...body, title: '' }, ctx.ctx(1)), ConflictError, 'error.booking.saved_before', 'client_id');
  // Another member with the same client id is a new event.
  assert.equal(stores.events.create(body, ctx.ctx(2)).created, true);
  assert.deepEqual(counts(db), { ...before, event: before.event + 1, member: before.member + 1, op: before.op + 1 });
}));

test('a client id is needed and must look like one', () => withLedger(ctx => {
  for (const client_id of [undefined, '', 'short', 'x'.repeat(65), 'has space has space', 5]) {
    refusal(() => create(ctx, { client_id }), ValidationError, 'error.booking.client_id', 'client_id');
  }
  refusal(() => ctx.stores.events.create(undefined, ctx.ctx(1)), ValidationError, 'error.booking.client_id');
}));

test('every refusal has its own key, and nothing is written', () => withLedger(ctx => {
  const before = counts(ctx.db);
  const cases = [
    [{ title: '' }, 'error.event.title'], [{ title: 'x'.repeat(81) }, 'error.event.title'], [{ title: undefined }, 'error.event.title'], [{ title: 'a\u0000b' }, 'error.event.title'], [{ title: '​' }, 'error.event.title'],
    [{ place: 'x'.repeat(81) }, 'error.event.place'], [{ place: 5 }, 'error.event.place'], [{ place: 'a\nb' }, 'error.event.place'],
    [{ note: 'x'.repeat(201) }, 'error.event.note'], [{ note: {} }, 'error.event.note'],
    [{ start_day: '2027-02-30' }, 'error.event.day'], [{ start_day: '1999-12-31' }, 'error.event.day'], [{ end_day: '2100-01-01' }, 'error.event.day'], [{ end_day: 'x' }, 'error.event.day'], [{ start_day: undefined }, 'error.event.day'],
    [{ end_day: '2027-01-06' }, 'error.event.span'], [{ end_day: '2027-03-11', recurrence: 'none', start_time: null, end_time: null }, 'error.event.span'],
    [{ end_time: null }, 'error.event.time'], [{ start_time: null }, 'error.event.time'], [{ start_time: '24:00' }, 'error.event.time'], [{ end_time: '7:30' }, 'error.event.time'], [{ start_time: '07:60' }, 'error.event.time'],
    [{ end_time: '07:00' }, 'error.event.time_order'], [{ end_time: '06:59' }, 'error.event.time_order'],
    [{ recurrence: 'daily' }, 'error.event.recurrence'], [{ recurrence: 5 }, 'error.event.recurrence'],
    [{ recurrence: 'none', recur_until: '2027-02-01' }, 'error.event.until'], [{ recur_until: '2027-01-06' }, 'error.event.until'], [{ recur_until: '2100-01-01' }, 'error.event.until'], [{ recur_until: 'x' }, 'error.event.until'],
    [{ end_day: '2027-01-14' }, 'error.event.repeat_span'],
    [{ members: 'all' }, 'error.event.members'], [{ members: [1, 1] }, 'error.event.members'], [{ members: [9] }, 'error.event.members'], [{ members: ['1'] }, 'error.event.members'], [{ members: Array.from({ length: 13 }, (_, i) => i + 1) }, 'error.event.members'],
  ];
  for (const [over, key] of cases) assert.equal(refusal(() => create(ctx, over), ValidationError, key).key, key, JSON.stringify(over));
  assert.deepEqual(counts(ctx.db), before);
}));

test('limits that are allowed: 80, 80 and 200 characters, 62 days, 6 days repeating, 2000 and 2099, an overnight event', () => withLedger(ctx => {
  const ok = over => create(ctx, over).event;
  ok({ title: 'x'.repeat(80), place: 'y'.repeat(80), note: 'z'.repeat(200) });
  ok({ recurrence: 'none', start_time: null, end_time: null, end_day: '2027-03-10' });
  ok({ end_day: '2027-01-13' });
  ok({ start_day: '2000-01-01', end_day: '2000-01-01' });
  ok({ start_day: '2099-12-31', end_day: '2099-12-31', recurrence: 'none' });
  ok({ end_day: '2027-01-08', end_time: '06:00' });
  ok({ recur_until: '2027-01-07' });
  assert.equal(ctx.stores.events.get(6).end_time, '06:00');
}));

test('the order of the checks: the first wrong field is the one named', () => withLedger(ctx => {
  refusal(() => create(ctx, { title: '', start_day: 'x', members: 'all' }), ValidationError, 'error.event.title');
  refusal(() => create(ctx, { start_day: 'x', end_time: null, members: 'all' }), ValidationError, 'error.event.day');
  refusal(() => create(ctx, { end_time: null, recurrence: 'x', members: 'all' }), ValidationError, 'error.event.time');
  refusal(() => create(ctx, { recurrence: 'none', recur_until: '2027-02-01', end_day: '2027-01-20', members: 'all' }), ValidationError, 'error.event.until');
  refusal(() => create(ctx, { end_day: '2027-01-20', members: 'all' }), ValidationError, 'error.event.repeat_span');
}));

test('update changes the whole series and the people, bumps the version and writes before and after', () => withLedger(ctx => {
  const { stores } = ctx;
  const { event } = create(ctx, { members: [1] });
  const changed = stores.events.update(1, { ...input({ title: 'Example_Garden', members: [2, 1], recurrence: 'monthly' }), client_id: undefined, version: 1 }, ctx.ctx(2));
  assert.deepEqual([changed.title, changed.version, changed.recurrence, changed.members, changed.created_by], ['Example_Garden', 2, 'monthly', [1, 2], 1]);
  const ops = stores.events.history(1);
  assert.deepEqual(ops.map(o => [o.action, o.by]), [['create', 1], ['update', 2]]);
  assert.deepEqual(ops[1].before, event);
  assert.deepEqual(ops[1].after, changed);
  assert.equal(stores.events.update(1, { ...input({ members: [] }), version: 2 }, ctx.ctx(1)).members.length, 0);
}));

test('update with a wrong version is stale, with none a validation error, and neither writes', () => withLedger(ctx => {
  const { stores, db } = ctx;
  create(ctx);
  const before = counts(db);
  const stale = refusal(() => stores.events.update(1, { ...input(), version: 5 }, ctx.ctx(1)), StaleError, 'error.version.stale');
  assert.equal(stale.current, 1);
  for (const version of [undefined, 0, '1', 1.5]) refusal(() => stores.events.update(1, { ...input(), version }, ctx.ctx(1)), ValidationError, 'error.version.missing', 'version');
  refusal(() => stores.events.update(0, { ...input(), version: 1 }, ctx.ctx(1)), NotFoundError);
  refusal(() => stores.events.update(99, { ...input(), version: 1 }, ctx.ctx(1)), NotFoundError);
  refusal(() => stores.events.update(1, { ...input({ title: '' }), version: 1 }, ctx.ctx(1)), ValidationError, 'error.event.title');
  assert.deepEqual(counts(db), before);
  assert.equal(stores.events.get(1).version, 1);
}));

test('remove and restore round trip with their history rows; the wrong state is a conflict', () => withLedger(ctx => {
  const { stores } = ctx;
  create(ctx, { members: [2] });
  refusal(() => stores.events.restore(1, { version: 1 }, ctx.ctx(1)), ConflictError, 'error.event.not_deleted', 'id');
  const removed = stores.events.remove(1, { version: 1 }, ctx.ctx(2));
  assert.deepEqual([removed.deleted_at, removed.version], [NOW.toISOString(), 2]);
  assert.equal(stores.events.get(1).deleted_at, NOW.toISOString(), 'a deleted event can still be read');
  refusal(() => stores.events.remove(1, { version: 2 }, ctx.ctx(1)), ConflictError, 'error.event.deleted', 'id');
  refusal(() => stores.events.update(1, { ...input(), version: 2 }, ctx.ctx(1)), ConflictError, 'error.event.deleted');
  refusal(() => stores.events.restore(1, { version: 1 }, ctx.ctx(1)), StaleError);
  refusal(() => stores.events.restore(1, {}, ctx.ctx(1)), ValidationError, 'error.version.missing');
  const back = stores.events.restore(1, { version: 2 }, ctx.ctx(1));
  assert.deepEqual([back.deleted_at, back.version, back.members], [null, 3, [2]]);
  assert.deepEqual(stores.events.history(1).map(o => [o.action, o.by]), [['create', 1], ['remove', 2], ['restore', 1]]);
}));

test('a restore drops a concerned person who has gone inactive meanwhile, and the history shows it', () => withLedger(ctx => {
  const { stores } = ctx;
  create(ctx, { members: [1, 2] });
  stores.events.remove(1, { version: 1 }, ctx.ctx(1));
  stores.members.setActive(2, { active: false, version: 1 }, ctx.ctx(1));
  const back = stores.events.restore(1, { version: 2 }, ctx.ctx(1));
  assert.deepEqual(back.members, [1]);
  const [, , restore] = stores.events.history(1);
  assert.deepEqual([restore.before.members, restore.after.members], [[1, 2], [1]]);
}));

test('a restore keeps the people when all of them have gone inactive, so the event does not turn into everybody\'s', () => withLedger(ctx => {
  const { stores } = ctx;
  create(ctx, { members: [2] });
  stores.events.remove(1, { version: 1 }, ctx.ctx(1));
  stores.members.setActive(2, { active: false, version: 1 }, ctx.ctx(1));
  const back = stores.events.restore(1, { version: 2 }, ctx.ctx(1));
  assert.deepEqual(back.members, [2]);
  assert.deepEqual(stores.events.occurrences({ from: '2027-01-07', to: '2027-01-07', member: 1 }), [], 'Luca does not get an event meant for Mara');
}));

test('empty members mean everybody, so a person who joins later sees the event', () => withLedger(ctx => {
  const { stores, db } = ctx;
  create(ctx, { members: [] });
  create(ctx, { title: 'Example_Only Luca', members: [1] });
  db.run("INSERT INTO member (id, household_id, name, short, language, created_at) VALUES (3, 1, 'Noah', 'NO', 'de', ?)", NOW.toISOString());
  const titles = member => stores.events.occurrences({ from: '2027-01-07', to: '2027-01-07', member }).map(o => o.title);
  assert.deepEqual(titles(3), ['Example_Bins out']);
  assert.deepEqual(titles(1), ['Example_Bins out', 'Example_Only Luca']);
  assert.deepEqual(titles(undefined), ['Example_Bins out', 'Example_Only Luca']);
}));

test('an inactive person is refused on create and accepted on update when the event already names them', () => withLedger(ctx => {
  const { stores } = ctx;
  create(ctx, { members: [1, 2] });
  stores.members.setActive(2, { active: false, version: 1 }, ctx.ctx(1));
  refusal(() => create(ctx, { members: [2] }), ValidationError, 'error.event.members');
  const kept = stores.events.update(1, { ...input({ members: [2, 1], title: 'Example_Renamed' }), version: 1 }, ctx.ctx(1));
  assert.deepEqual(kept.members, [1, 2]);
  stores.events.update(1, { ...input({ members: [1] }), version: 2 }, ctx.ctx(1));
  refusal(() => stores.events.update(1, { ...input({ members: [1, 2] }), version: 3 }, ctx.ctx(1)), ValidationError, 'error.event.members');
}));

test('history and snapshots hold no client id and no address', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const body = input();
  stores.events.create(body, ctx.ctx(1));
  stores.events.update(1, { ...input(), version: 1 }, ctx.ctx(1));
  stores.events.remove(1, { version: 2 }, ctx.ctx(1));
  const text = JSON.stringify(db.all("SELECT before, after FROM op WHERE entity = 'event'"));
  assert.ok(!text.includes('client_id') && !text.includes(body.client_id) && !text.includes('@'));
}));

test('an event of household 2 is NotFoundError from household 1 and absent from its occurrences, export and member checks', () => withLedger(ctx => {
  const { stores, root } = ctx;
  const other = second(root);
  const mine = create(ctx).event;
  const theirs = other.stores.events.create(input({ title: 'Example_Theirs', members: [other.member] }), { by: other.member, now: NOW }).event;
  assert.ok(theirs.id > mine.id);
  refusal(() => stores.events.get(theirs.id), NotFoundError);
  refusal(() => stores.events.history(theirs.id), NotFoundError);
  refusal(() => stores.events.update(theirs.id, { ...input(), version: 1 }, ctx.ctx(1)), NotFoundError);
  refusal(() => stores.events.remove(theirs.id, { version: 1 }, ctx.ctx(1)), NotFoundError);
  refusal(() => stores.events.restore(theirs.id, { version: 1 }, ctx.ctx(1)), NotFoundError);
  assert.deepEqual(stores.events.occurrences({ from: '2027-01-01', to: '2027-01-31' }).map(o => o.title), Array(4).fill('Example_Bins out'));
  assert.deepEqual(stores.events.listEvents().map(e => e.id), [mine.id]);
  assert.deepEqual(stores.exporter.data().events.map(e => e.id), [mine.id]);
  assert.deepEqual(other.stores.exporter.data().events.map(e => e.id), [theirs.id]);
  // A person of household 1 cannot be named by household 2, and cannot write there.
  refusal(() => other.stores.events.create(input({ members: [1] }), { by: other.member, now: NOW }), ValidationError, 'error.event.members');
  assert.throws(() => other.stores.events.create(input(), ctx.ctx(1)), TypeError);
}));

test('occurrences: expanded, ordered by day, all-day first, then time, then id, and limited to the window', () => withLedger(ctx => {
  const { stores } = ctx;
  create(ctx, { title: 'Example_B late', recurrence: 'none', start_time: '18:00', end_time: '19:00' });
  create(ctx, { title: 'Example_A early', recurrence: 'none', start_time: '09:00', end_time: '10:00' });
  create(ctx, { title: 'Example_C whole day', recurrence: 'none', start_time: null, end_time: null });
  create(ctx, { title: 'Example_D same time', recurrence: 'none', start_time: '09:00', end_time: '09:30' });
  create(ctx, { title: 'Example_E weekly', start_day: '2026-12-31', end_day: '2026-12-31', members: [2] });
  const list = stores.events.occurrences({ from: '2027-01-06', to: '2027-01-14' });
  assert.deepEqual(list.map(o => [o.start_day, o.title]), [
    ['2027-01-07', 'Example_C whole day'], ['2027-01-07', 'Example_E weekly'], ['2027-01-07', 'Example_A early'], ['2027-01-07', 'Example_D same time'], ['2027-01-07', 'Example_B late'],
    ['2027-01-14', 'Example_E weekly'],
  ]);
  assert.deepEqual(list[0], {
    event_id: 3, title: 'Example_C whole day', place: 'Example_Yard', note: 'Example_Both bins', members: [], all_day: true, start_day: '2027-01-07', start_time: null, end_day: '2027-01-07', end_time: null, recurrence: 'none', version: 1, category: 'other', skipped: false, skip_reason: '',
  });
  assert.equal(list[1].all_day, false);
  assert.deepEqual(stores.events.occurrences({ from: '2027-01-08', to: '2027-01-13' }), []);
  assert.deepEqual(stores.events.occurrences({ from: '2027-01-07', to: '2027-01-07', member: 1 }).map(o => o.title).includes('Example_E weekly'), false, 'an event of Mara only');
  stores.events.remove(1, { version: 1 }, ctx.ctx(1));
  assert.ok(!stores.events.occurrences({ from: '2027-01-07', to: '2027-01-07' }).some(o => o.event_id === 1), 'a deleted event has none');
}));

test('occurrences refuse a bad or a too wide window, and a recurrence that ended before it', () => withLedger(ctx => {
  const { stores } = ctx;
  for (const [from, to] of [['x', '2027-01-01'], ['2027-01-01', undefined], ['1999-12-31', '2000-01-02'], ['2099-12-31', '2100-01-01']]) {
    refusal(() => stores.events.occurrences({ from, to }), ValidationError, 'error.event.day', 'from');
  }
  refusal(() => stores.events.occurrences({ from: '2027-01-02', to: '2027-01-01' }), ValidationError, 'error.event.window');
  refusal(() => stores.events.occurrences({ from: '2027-01-01', to: '2027-03-05' }), ValidationError, 'error.event.window');
  assert.deepEqual(stores.events.occurrences({ from: '2027-01-01', to: '2027-03-04' }), [], '62 days apart is allowed');
  refusal(() => stores.events.occurrences({ from: '2027-01-01', to: '2027-01-02', member: 'x' }), ValidationError, 'error.event.members');
  refusal(() => stores.events.occurrences(), ValidationError, 'error.event.day');
  create(ctx, { recur_until: '2027-01-21' });
  assert.deepEqual(stores.events.occurrences({ from: '2027-01-28', to: '2027-02-10' }), []);
  assert.equal(stores.events.occurrences({ from: '2027-01-21', to: '2027-01-21' }).length, 1);
}));

test('the last occurrence of a series that ended before the window still counts when it reaches into it', () => withLedger(ctx => {
  const { stores } = ctx;
  // Three days from the 7th; the series ends on the 7th, and the one occurrence runs to the 9th.
  create(ctx, { start_time: null, end_time: null, end_day: '2027-01-09', recur_until: '2027-01-07' });
  assert.equal(stores.events.occurrences({ from: '2027-01-08', to: '2027-01-08' }).length, 1);
  assert.equal(stores.events.occurrences({ from: '2027-01-09', to: '2027-01-09' }).length, 1);
  assert.deepEqual(stores.events.occurrences({ from: '2027-01-10', to: '2027-01-12' }), []);
}));

test('listEvents holds live events with their people; the export holds deleted ones only on request', () => withLedger(ctx => {
  const { stores } = ctx;
  create(ctx, { members: [2, 1] });
  create(ctx, { title: 'Example_Gone' });
  stores.events.remove(2, { version: 1 }, ctx.ctx(1));
  assert.deepEqual(stores.events.listEvents().map(e => [e.id, e.members]), [[1, [1, 2]]]);
  const live = stores.exporter.data().events;
  assert.deepEqual(live.map(e => e.id), [1]);
  assert.deepEqual(Object.keys(live[0]), ['id', 'title', 'place', 'note', 'start_day', 'start_time', 'end_day', 'end_time', 'recurrence', 'recur_until', 'category', 'version', 'created_by', 'created_at', 'deleted_at', 'members', 'skips']);
  assert.deepEqual(stores.exporter.data({ includeDeleted: true }).events.map(e => [e.id, e.members]), [[1, [1, 2]], [2, []]]);
}));

test('a member who is named by an event, or wrote one, cannot be removed; a feed alone does not keep them', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const add = short => stores.members.add({ name: `Example ${short}`, short, language: 'de' }, ctx.ctx(1)).id;
  const named = add('AA');
  const author = add('BB');
  const clean = add('CC');
  const feeder = add('DD');
  create(ctx, { members: [named] });
  create(ctx, { title: 'Example_Written' }, 1);
  db.run("UPDATE event SET created_by = ? WHERE id = 2", author);
  assert.equal(thrown(() => stores.members.remove(named, ctx.ctx(1))).key, 'error.member.has_bookings');
  assert.equal(thrown(() => stores.members.remove(author, ctx.ctx(1))).key, 'error.member.has_bookings');
  stores.members.remove(clean, ctx.ctx(1));
  // A feed is a link, not a booking: the person can go, and the link with them.
  stores.feeds.issue(ctx.ctx(feeder));
  stores.members.remove(feeder, ctx.ctx(1));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM cal_feed').n, 0);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'feed'").n, 1, 'the history of the link stays');
}));

test('the database refuses a cross-household row in event, event_member and cal_feed, whatever the store does', () => withLedger(ctx => {
  const { db, root } = ctx;
  const other = second(root);
  const run = sql => thrown(() => db.run(sql)).message;
  const insert = (household, by) => `INSERT INTO event (household_id, title, start_day, end_day, created_by, created_at) VALUES (${household}, 'Example_X', '2027-01-07', '2027-01-07', ${by}, 'now')`;
  assert.match(run(insert(1, other.member)), /event author is in another household/);
  assert.match(run(insert(other.household, 1)), /event author is in another household/);
  assert.doesNotThrow(() => db.run(insert(1, 'NULL')));
  assert.doesNotThrow(() => db.run(insert(1, 1)));
  assert.match(run('UPDATE event SET household_id = 2 WHERE id = 1'), /event author is in another household/);
  assert.match(run(`UPDATE event SET created_by = ${other.member} WHERE id = 1`), /event author is in another household/);
  assert.match(run(`INSERT INTO event_member (household_id, event_id, member_id) VALUES (1, 2, ${other.member})`), /event concerns a member of another household/);
  assert.match(run(`INSERT INTO event_member (household_id, event_id, member_id) VALUES (${other.household}, 2, 2)`), /event concerns a member of another household/);
  assert.match(run(`INSERT INTO event_member (household_id, event_id, member_id) VALUES (${other.household}, 2, ${other.member})`), /event concerns a member of another household/);
  db.run('INSERT INTO event_member (household_id, event_id, member_id) VALUES (1, 2, 2)');
  assert.match(run(`UPDATE event_member SET member_id = ${other.member} WHERE event_id = 2`), /event concerns a member of another household/);
  assert.match(run(`UPDATE event_member SET household_id = ${other.household} WHERE event_id = 2`), /event concerns a member of another household/);
  assert.match(run(`INSERT INTO cal_feed (household_id, member_id, token_hash, created_at) VALUES (1, ${other.member}, 'h', 'now')`), /feed is for a member of another household/);
  db.run("INSERT INTO cal_feed (household_id, member_id, token_hash, created_at) VALUES (1, 1, 'h1', 'now')");
  assert.match(run(`UPDATE cal_feed SET member_id = ${other.member} WHERE member_id = 1`), /feed is for a member of another household/);
  assert.match(run('UPDATE cal_feed SET household_id = 2 WHERE member_id = 1'), /feed is for a member of another household/);
  // The table rules themselves.
  assert.match(run("INSERT INTO event (household_id, title, start_day, end_day, created_at) VALUES (1, 'x', '2027-02-30', '2027-02-30', 'now')"), /CHECK/);
  assert.match(run("INSERT INTO event (household_id, title, start_day, end_day, created_at) VALUES (1, 'x', '2027-02-02', '2027-02-01', 'now')"), /CHECK/);
  assert.match(run("INSERT INTO event (household_id, title, start_day, start_time, end_day, created_at) VALUES (1, 'x', '2027-02-02', '07:00', '2027-02-02', 'now')"), /CHECK/);
  assert.match(run("INSERT INTO event (household_id, title, start_day, end_day, created_at) VALUES (9, 'x', '2027-02-02', '2027-02-02', 'now')"), /FOREIGN KEY/);
  assert.match(run("INSERT INTO cal_feed (household_id, member_id, token_hash, created_at) VALUES (1, 2, 'h1', 'now')"), /UNIQUE/);
}));

test('a category is one of the list, other by default, kept by an update that names none, and refused when it is not one', () => withLedger(ctx => {
  const { stores } = ctx;
  assert.equal(create(ctx).event.category, 'other');
  for (const category of ['appointment', 'outing', 'household', 'city', 'holiday', 'other']) assert.equal(create(ctx, { category }).event.category, category);
  for (const bad of ['party', '', 5, 'Household']) {
    refusal(() => create(ctx, { category: bad }), ValidationError, 'error.event.category', 'category');
  }
  // Missing, and null, are the default.
  assert.equal(create(ctx, { category: undefined }).event.category, 'other');
  assert.equal(create(ctx, { category: null }).event.category, 'other');
  const { event } = create(ctx, { category: 'city' });
  // An older client that sends no category does not reset it.
  assert.equal(stores.events.update(event.id, { ...input(), client_id: undefined, category: undefined, version: 1 }, ctx.ctx(1)).category, 'city');
  assert.equal(stores.events.update(event.id, { ...input({ category: 'holiday' }), client_id: undefined, version: 2 }, ctx.ctx(1)).category, 'holiday');
  // A retry with another category is another body.
  const body = input({ category: 'outing' });
  stores.events.create(body, ctx.ctx(1));
  refusal(() => stores.events.create({ ...body, category: 'city' }, ctx.ctx(1)), ConflictError, 'error.booking.saved_before');
}));

test('skip leaves one occurrence out with a reason, bumps the version, writes history and shows in occurrences and listEvents', () => withLedger(ctx => {
  const { stores } = ctx;
  const { event } = create(ctx, { category: 'household' });
  const left = stores.events.skip(event.id, { version: 1, day: '2027-01-14', reason: ' Example_Holiday ' }, ctx.ctx(2));
  assert.deepEqual(left.skips, [{ day: '2027-01-14', reason: 'Example_Holiday' }]);
  assert.equal(left.version, 2);
  const [, op] = stores.events.history(event.id);
  assert.deepEqual([op.action, op.by, op.before.skips, op.after.skips], ['skip', 2, [], left.skips]);
  const list = stores.events.occurrences({ from: '2027-01-07', to: '2027-01-21' });
  assert.deepEqual(list.map(o => [o.start_day, o.skipped, o.skip_reason]), [['2027-01-07', false, ''], ['2027-01-14', true, 'Example_Holiday'], ['2027-01-21', false, '']]);
  assert.deepEqual(stores.events.listEvents()[0].skips, left.skips);
  // An occurrence that started before the window and reaches into it is still marked.
  const long = create(ctx, { title: 'Example_Long', start_day: '2027-02-01', end_day: '2027-02-04', start_time: null, end_time: null, recurrence: 'weekly' }).event;
  stores.events.skip(long.id, { version: 1, day: '2027-02-08' }, ctx.ctx(1));
  assert.deepEqual(stores.events.occurrences({ from: '2027-02-10', to: '2027-02-10' }).filter(o => o.event_id === long.id).map(o => [o.start_day, o.skipped]), [['2027-02-08', true]]);
  // No reason is the empty text.
  assert.equal(stores.events.get(long.id).skips[0].reason, '');
}));

test('unskip brings the occurrence back and writes history', () => withLedger(ctx => {
  const { stores } = ctx;
  const { event } = create(ctx);
  stores.events.skip(event.id, { version: 1, day: '2027-01-14' }, ctx.ctx(1));
  const back = stores.events.unskip(event.id, { version: 2, day: '2027-01-14' }, ctx.ctx(1));
  assert.deepEqual([back.skips, back.version], [[], 3]);
  assert.deepEqual(stores.events.history(event.id).map(o => o.action), ['create', 'skip', 'unskip']);
  assert.equal(stores.events.occurrences({ from: '2027-01-14', to: '2027-01-14' })[0].skipped, false);
}));

test('a left-out day is refused for a day that is no occurrence, a single event, a deleted event, a stale version, a long reason or twice; nothing is written', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const { event } = create(ctx);
  const single = create(ctx, { recurrence: 'none' }).event;
  const before = counts(db);
  const skip = (over, id = event.id) => stores.events.skip(id, { version: 1, day: '2027-01-14', ...over }, ctx.ctx(1));
  refusal(() => skip({ day: '2027-01-15' }), ValidationError, 'error.event.skip_day', 'day');
  refusal(() => skip({ day: '2027-01-06' }), ValidationError, 'error.event.skip_day', 'day');
  refusal(() => skip({}, single.id), ValidationError, 'error.event.skip_day', 'day');
  refusal(() => skip({ day: '2027-02-30' }), ValidationError, 'error.event.day', 'day');
  refusal(() => skip({ day: undefined }), ValidationError, 'error.event.day', 'day');
  refusal(() => skip({ reason: 'x'.repeat(41) }), ValidationError, 'error.event.reason', 'reason');
  refusal(() => skip({ reason: 'a\nb' }), ValidationError, 'error.event.reason', 'reason');
  refusal(() => skip({ version: 7 }), StaleError);
  refusal(() => skip({ version: undefined }), ValidationError);
  refusal(() => stores.events.skip(99, { version: 1, day: '2027-01-14' }, ctx.ctx(1)), NotFoundError);
  assert.deepEqual(counts(db), before);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM event_skip').n, 0);
  skip({ reason: 'x'.repeat(40) });
  refusal(() => stores.events.skip(event.id, { version: 2, day: '2027-01-14' }, ctx.ctx(1)), ConflictError, 'error.event.skipped', 'day');
  refusal(() => stores.events.unskip(event.id, { version: 2, day: '2027-01-21' }, ctx.ctx(1)), ConflictError, 'error.event.not_skipped', 'day');
  stores.events.remove(event.id, { version: 2 }, ctx.ctx(1));
  refusal(() => stores.events.skip(event.id, { version: 3, day: '2027-01-21' }, ctx.ctx(1)), ConflictError, 'error.event.deleted');
  refusal(() => stores.events.unskip(event.id, { version: 3, day: '2027-01-14' }, ctx.ctx(1)), ConflictError, 'error.event.deleted');
  // A deleted event has no left-out days in the occurrences and none in listEvents; a restore brings them back.
  assert.deepEqual(stores.events.listEvents().find(e => e.id === event.id), undefined);
  stores.events.restore(event.id, { version: 3 }, ctx.ctx(1));
  assert.deepEqual(stores.events.get(event.id).skips.map(s => s.day), ['2027-01-14']);
}));

test('an event keeps at most 400 left-out days', () => withLedger(ctx => {
  const { stores, db } = ctx;
  const { event } = create(ctx, { start_day: '2000-01-03', end_day: '2000-01-03' });
  // Insert the 400 rows directly: 400 calls would only test the loop.
  for (let n = 0; n < 400; n += 1) {
    const day = new Date(Date.UTC(2000, 0, 3 + 7 * n)).toISOString().slice(0, 10);
    db.run('INSERT INTO event_skip (household_id, event_id, day) VALUES (1, ?, ?)', event.id, day);
  }
  refusal(() => stores.events.skip(event.id, { version: 1, day: '2007-11-12' }, ctx.ctx(1)), ValidationError, 'error.event.skip_limit', 'day');
}));

test('editing the series keeps the left-out days that are still occurrences and drops the others', () => withLedger(ctx => {
  const { stores } = ctx;
  const { event } = create(ctx);
  let version = 1;
  for (const day of ['2027-01-14', '2027-01-21', '2027-02-04']) {
    stores.events.skip(event.id, { version, day }, ctx.ctx(1));
    version += 1;
  }
  // Every second week: the 14th goes, the 21st stays, 4 February is not on the new grid either (28 Jan, 11 Feb).
  const every = (start_day) => ({ ...input({ start_day, end_day: start_day }), client_id: undefined, version });
  const moved = stores.events.update(event.id, every('2027-01-07'), ctx.ctx(1));
  assert.deepEqual(moved.skips.map(s => s.day), ['2027-01-14', '2027-01-21', '2027-02-04'], 'same weekly grid: all stay');
  version = moved.version;
  const shifted = stores.events.update(event.id, every('2027-01-08'), ctx.ctx(1));
  assert.deepEqual(shifted.skips, [], 'a day later every week: none of the left-out days is an occurrence');
  assert.equal(stores.events.history(event.id).at(-1).before.skips.length, 3, 'the history row shows what was dropped');
  version = shifted.version;
  // Back to a Thursday weekly start but only until the 20th: 14th stays out of the list because it was dropped; nothing comes back.
  assert.deepEqual(stores.events.update(event.id, { ...input({ start_day: '2027-01-07', end_day: '2027-01-07' }), client_id: undefined, version }, ctx.ctx(1)).skips, []);
  // A series that no longer repeats has no left-out day.
  const { event: other } = create(ctx, { title: 'Example_Other' });
  stores.events.skip(other.id, { version: 1, day: '2027-01-14' }, ctx.ctx(1));
  const single = stores.events.update(other.id, { ...input({ recurrence: 'none' }), client_id: undefined, version: 2 }, ctx.ctx(1));
  assert.deepEqual(single.skips, []);
  // A shorter series drops the days after its last day.
  const { event: until } = create(ctx, { title: 'Example_Until' });
  stores.events.skip(until.id, { version: 1, day: '2027-01-14' }, ctx.ctx(1));
  stores.events.skip(until.id, { version: 2, day: '2027-02-18' }, ctx.ctx(1));
  const cut = stores.events.update(until.id, { ...input({ recur_until: '2027-02-01' }), client_id: undefined, version: 3 }, ctx.ctx(1));
  assert.deepEqual(cut.skips.map(s => s.day), ['2027-01-14']);
}));

test('another household cannot leave out a day of this one, and its skips do not cross over', () => withLedger(ctx => {
  const { stores, root } = ctx;
  const { event } = create(ctx);
  const other = second(root);
  refusal(() => other.stores.events.skip(event.id, { version: 1, day: '2027-01-14' }, { by: other.member, now: NOW }), NotFoundError);
  stores.events.skip(event.id, { version: 1, day: '2027-01-14' }, ctx.ctx(1));
  assert.deepEqual(other.stores.events.listEvents(), []);
  assert.deepEqual(other.stores.events.occurrences({ from: '2027-01-01', to: '2027-01-31' }), []);
}));
