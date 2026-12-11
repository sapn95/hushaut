// Waste collection days: the arithmetic of a repeating entry, and the store
// (fields, versions, soft delete, the limit, the window, the history, the
// export and the walls between households).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, KIND_KEYS, wasteDays } from '../src/cal/waste.mjs';
import { ConflictError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import { MAX_LABEL, MAX_WASTE, MAX_WINDOW } from '../src/store/waste.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';
import { NOW, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

test('a single day is one day, inside the window or not', () => {
  const entry = { day: '2026-12-08', every_weeks: null, until_day: null };
  assert.deepEqual(wasteDays(entry, '2026-12-01', '2026-12-31'), ['2026-12-08']);
  assert.deepEqual(wasteDays(entry, '2026-12-08', '2026-12-08'), ['2026-12-08'], 'both ends are inside');
  assert.deepEqual(wasteDays(entry, '2026-12-09', '2026-12-31'), []);
  assert.deepEqual(wasteDays(entry, '2026-11-01', '2026-12-07'), []);
});

test('every n weeks from the first day, up to the last day, and over the year boundary', () => {
  const every2 = { day: '2026-12-08', every_weeks: 2, until_day: null };
  assert.deepEqual(wasteDays(every2, '2026-12-01', '2027-01-31'), ['2026-12-08', '2026-12-22', '2027-01-05', '2027-01-19']);
  assert.deepEqual(wasteDays({ ...every2, until_day: '2027-01-05' }, '2026-12-01', '2027-01-31'), ['2026-12-08', '2026-12-22', '2027-01-05'], 'the last day itself counts');
  assert.deepEqual(wasteDays({ ...every2, until_day: '2027-01-04' }, '2026-12-01', '2027-01-31'), ['2026-12-08', '2026-12-22']);
  assert.deepEqual(wasteDays({ ...every2, every_weeks: 1 }, '2026-12-20', '2027-01-03'), ['2026-12-22', '2026-12-29'], 'every week');
  assert.deepEqual(wasteDays(every2, '2026-12-09', '2026-12-21'), [], 'a window between two days');
  assert.deepEqual(wasteDays(every2, '2026-11-01', '2026-12-07'), [], 'before the first day there is none');
});

test('a window long after the first day is not walked from the start, and is still right', () => {
  const entry = { day: '2000-01-04', every_weeks: 3, until_day: null };
  const days = wasteDays(entry, '2099-12-01', '2099-12-31');
  assert.ok(days.length >= 1 && days.length <= 2);
  for (const day of days) assert.equal((Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8)) - Date.UTC(2000, 0, 4)) / 86_400_000 % 21, 0, day);
  assert.deepEqual(wasteDays({ ...entry, every_weeks: 52 }, '2026-01-05', '2026-01-11'), wasteDays({ ...entry, every_weeks: 52 }, '2026-01-05', '2026-01-11'));
});

test('every kind has a name in both languages', () => {
  assert.deepEqual(Object.keys(KIND_KEYS), KINDS);
  for (const kind of KINDS) {
    assert.ok(de[KIND_KEYS[kind]] && en[KIND_KEYS[kind]], kind);
  }
});

const entry = (stores, input = {}, by = 1) => stores.waste.create({ kind: 'paper', day: '2026-12-08', ...input }, ctxOf(by));

test('an entry has a kind, a day and optionally a rhythm; the label belongs to "other" only', () => withLedger(({ stores }) => {
  const paper = entry(stores, { label: 'ignored' });
  assert.deepEqual(paper, {
    id: paper.id, kind: 'paper', label: '', day: '2026-12-08', every_weeks: null, until_day: null, deleted_at: null, version: 1, created_by: 1, created_at: NOW.toISOString(),
  });
  const other = entry(stores, { kind: 'other', label: '  Example_Bulky waste ', every_weeks: 4, until_day: '2027-06-01' }, 2);
  assert.deepEqual([other.label, other.every_weeks, other.until_day, other.created_by], ['Example_Bulky waste', 4, '2027-06-01', 2]);
  assert.deepEqual(stores.waste.get(paper.id), paper);
  assert.deepEqual(stores.waste.list().map(w => w.id), [paper.id, other.id], 'by first day');
}));

test('kind, label, day, rhythm and last day are checked, and a refusal writes nothing', () => withLedger(({ stores, db }) => {
  const refused = (input, field, key) => {
    const err = thrown(() => stores.waste.create({ kind: 'paper', day: '2026-12-08', ...input }, ctxOf(1)));
    assert.ok(err instanceof ValidationError, JSON.stringify(input));
    assert.deepEqual([err.field, err.key], [field, key], JSON.stringify(input));
  };
  refused({ kind: 'plastic' }, 'kind', 'error.waste.kind');
  refused({ kind: undefined }, 'kind', 'error.waste.kind');
  refused({ kind: 'other' }, 'label', 'error.waste.label');
  refused({ kind: 'other', label: ' ' }, 'label', 'error.waste.label');
  refused({ kind: 'other', label: 'a'.repeat(MAX_LABEL + 1) }, 'label', 'error.waste.label');
  refused({ day: '2026-02-30' }, 'day', 'error.waste.day');
  refused({ day: '1999-12-31' }, 'day', 'error.waste.day');
  refused({ day: '2100-01-01' }, 'day', 'error.waste.day');
  refused({ day: undefined }, 'day', 'error.waste.day');
  refused({ every_weeks: 0 }, 'every_weeks', 'error.waste.every');
  refused({ every_weeks: 53 }, 'every_weeks', 'error.waste.every');
  refused({ every_weeks: 1.5 }, 'every_weeks', 'error.waste.every');
  refused({ every_weeks: '2' }, 'every_weeks', 'error.waste.every');
  refused({ until_day: '2027-01-01' }, 'until_day', 'error.waste.until');
  refused({ every_weeks: 2, until_day: '2026-12-07' }, 'until_day', 'error.waste.until');
  refused({ every_weeks: 2, until_day: '2027-02-30' }, 'until_day', 'error.waste.until');
  assert.equal(entry(stores, { kind: 'other', label: 'a'.repeat(MAX_LABEL), every_weeks: 52, until_day: '2026-12-08' }).every_weeks, 52, 'the limits themselves, and a last day that is the first');
  assert.equal(entry(stores, { every_weeks: null, until_day: '' }).until_day, null, 'null and the empty text are "not given"');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM waste').n, 2);
  assert.ok(thrown(() => stores.waste.create({ kind: 'paper', day: '2026-12-08' }, {})) instanceof TypeError);
}));

test('the collection days of a window: every entry expanded, by day, deleted ones left out, and a window that is too wide refused', () => withLedger(({ stores }) => {
  const paper = entry(stores, { every_weeks: 2 });
  const glass = entry(stores, { kind: 'glass_metal', day: '2026-12-15' });
  const bin = entry(stores, { kind: 'general', day: '2026-12-08', every_weeks: 1, until_day: '2026-12-22' });
  assert.deepEqual(stores.waste.days({ from: '2026-12-01', to: '2026-12-31' }).map(d => [d.day, d.kind]), [
    ['2026-12-08', 'paper'], ['2026-12-08', 'general'], ['2026-12-15', 'glass_metal'], ['2026-12-15', 'general'], ['2026-12-22', 'paper'], ['2026-12-22', 'general'],
  ]);
  stores.waste.remove(bin.id, { version: 1 }, ctxOf(1));
  assert.deepEqual(stores.waste.days({ from: '2026-12-01', to: '2026-12-31' }).map(d => d.id), [paper.id, glass.id, paper.id]);
  assert.equal(stores.waste.days({ from: '2026-01-01', to: '2027-02-05' }).length > 0, true, 'a window of MAX_WINDOW days');
  for (const [from, to] of [['2026-01-01', '2027-02-06'], ['2026-12-31', '2026-12-01'], ['2026-13-01', '2026-12-01']]) {
    assert.equal(thrown(() => stores.waste.days({ from, to })).key, 'error.waste.window', `${from} ${to}`);
  }
  assert.equal(MAX_WINDOW, 400);
}));

test('update, delete and restore quote the version, and each in the wrong state is a conflict', () => withLedger(({ stores }) => {
  const { id } = entry(stores);
  const changed = stores.waste.update(id, { kind: 'cardboard', day: '2026-12-09', every_weeks: 4, version: 1 }, ctxOf(2));
  assert.deepEqual([changed.kind, changed.day, changed.every_weeks, changed.version], ['cardboard', '2026-12-09', 4, 2]);
  assert.ok(thrown(() => stores.waste.update(id, { kind: 'paper', day: '2026-12-08', version: 1 }, ctxOf(1))) instanceof StaleError);
  assert.equal(thrown(() => stores.waste.update(id, { kind: 'paper', day: '2026-12-08' }, ctxOf(1))).key, 'error.version.missing');
  assert.equal(thrown(() => stores.waste.update(id, { kind: 'x', day: '2026-12-08', version: 2 }, ctxOf(1))).key, 'error.waste.kind');
  assert.equal(thrown(() => stores.waste.restore(id, { version: 2 }, ctxOf(1))).key, 'error.waste.not_deleted');
  const gone = stores.waste.remove(id, { version: 2 }, ctxOf(1));
  assert.deepEqual([gone.deleted_at, gone.version], [NOW.toISOString(), 3]);
  assert.deepEqual(stores.waste.list(), []);
  assert.deepEqual(stores.waste.list({ removed: true }).map(w => w.id), [id]);
  assert.ok(thrown(() => stores.waste.remove(id, { version: 3 }, ctxOf(1))) instanceof ConflictError);
  assert.equal(thrown(() => stores.waste.update(id, { kind: 'paper', day: '2026-12-08', version: 3 }, ctxOf(1))).key, 'error.waste.deleted');
  assert.equal(stores.waste.restore(id, { version: 3 }, ctxOf(1)).deleted_at, null);
  assert.ok(thrown(() => stores.waste.get(99)) instanceof NotFoundError);
  assert.ok(thrown(() => stores.waste.update(99, { kind: 'paper', day: '2026-12-08', version: 1 }, ctxOf(1))) instanceof NotFoundError);
}));

test('a household keeps at most MAX_WASTE entries, and a restore may not go over it', () => withLedger(({ stores }) => {
  const first = entry(stores);
  for (let i = 1; i < MAX_WASTE; i += 1) entry(stores, { day: '2026-12-10' });
  assert.equal(thrown(() => entry(stores)).key, 'error.waste.full');
  const gone = stores.waste.remove(first.id, { version: 1 }, ctxOf(1));
  entry(stores);
  assert.equal(thrown(() => stores.waste.restore(first.id, { version: gone.version }, ctxOf(1))).key, 'error.waste.full');
}));

test('history rows name the entry, the export holds every entry and the deleted ones only when asked', () => withLedger(({ stores, db }) => {
  const { id } = entry(stores);
  stores.waste.update(id, { kind: 'paper', day: '2026-12-09', version: 1 }, ctxOf(2));
  stores.waste.remove(id, { version: 2 }, ctxOf(1));
  assert.deepEqual(db.all("SELECT member_id, action FROM op WHERE entity = 'waste' AND entity_id = ? ORDER BY id", id).map(r => [r.member_id, r.action]), [[1, 'create'], [2, 'update'], [1, 'remove']]);
  assert.deepEqual(stores.exporter.data().waste, []);
  assert.deepEqual(stores.exporter.data({ includeDeleted: true }).waste.map(w => [w.id, w.day, w.deleted_at !== null]), [[id, '2026-12-09', true]]);
}));

test('the table refuses a last day without a rhythm, a person of another household, and another household\'s writes', () => withLedger(({ stores, root, db }) => {
  assert.throws(() => db.run("INSERT INTO waste (household_id, kind, day, until_day, created_at) VALUES (1, 'paper', '2026-12-08', '2026-12-30', 'x')"), /CHECK/);
  assert.throws(() => db.run("INSERT INTO waste (household_id, kind, day, every_weeks, until_day, created_at) VALUES (1, 'paper', '2026-12-08', 2, '2026-12-01', 'x')"), /CHECK/);
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Other', '2026-12', '2026-12', ?)", NOW.toISOString());
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (9, 2, 'Noah', 'NZ', 'de', 'admin', ?)", NOW.toISOString());
  assert.throws(() => db.run("INSERT INTO waste (household_id, kind, day, created_by, created_at) VALUES (1, 'paper', '2026-12-08', 9, 'x')"), /crosses households/);
  const mine = entry(stores);
  const other = root.forHousehold(2);
  assert.deepEqual(other.waste.list(), []);
  assert.deepEqual(other.waste.days({ from: '2026-12-01', to: '2026-12-31' }), []);
  assert.deepEqual(other.exporter.data().waste, []);
  for (const act of [() => other.waste.get(mine.id), () => other.waste.update(mine.id, { kind: 'paper', day: '2026-12-08', version: 1 }, ctxOf(9)), () => other.waste.remove(mine.id, { version: 1 }, ctxOf(9)), () => other.waste.restore(mine.id, { version: 1 }, ctxOf(9))]) {
    assert.ok(thrown(act) instanceof NotFoundError);
  }
  assert.throws(() => db.run('UPDATE waste SET household_id = 2 WHERE id = ?', mine.id), /crosses households/);
}));
