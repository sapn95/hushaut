// The household notes store: version 0 until somebody writes, the stale check,
// the clean-up of the text, the limit, and what the history and the export hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_NOTES, cleanNotes } from '../src/store/notes.mjs';
import { StaleError, ValidationError } from '../src/store/errors.mjs';
import { NOW, ctxOf, thrown, withLedger } from './fixtures/ledger.mjs';

test('nobody has written yet: an empty text at version 0, and the first save is version 1 with who and when', () => withLedger(({ stores }) => {
  assert.deepEqual(stores.notes.get(), { body: '', version: 0, updated_by: null, updated_at: null });
  const saved = stores.notes.save({ body: 'Example_Wifi: Example_secret_phrase', version: 0 }, ctxOf(2));
  assert.deepEqual(saved, { body: 'Example_Wifi: Example_secret_phrase', version: 1, updated_by: 2, updated_at: NOW.toISOString() });
  assert.deepEqual(stores.notes.get(), saved);
}));

test('a save quotes the version: a stale one is a StaleError with the stored version and writes nothing', () => withLedger(({ stores }) => {
  stores.notes.save({ body: 'one', version: 0 }, ctxOf(1));
  stores.notes.save({ body: 'two', version: 1 }, ctxOf(2));
  for (const version of [0, 1, 7]) {
    const err = thrown(() => stores.notes.save({ body: 'three', version }, ctxOf(1)));
    assert.ok(err instanceof StaleError, String(version));
    assert.equal(err.current, 2);
  }
  assert.deepEqual([stores.notes.get().body, stores.notes.get().updated_by], ['two', 2]);
  for (const version of [undefined, -1, 1.5, '2', null]) assert.equal(thrown(() => stores.notes.save({ body: 'x', version }, ctxOf(1))).key, 'error.version.missing', String(version));
  assert.equal(thrown(() => stores.notes.save({ body: 'x', version: 2 }, {})) instanceof TypeError, true);
  assert.equal(thrown(() => stores.notes.save({ body: 'x', version: 2 }, { by: null, now: NOW })) instanceof TypeError, true, 'the system does not write notes');
}));

test('the same text again changes nothing: not the version, not who changed it last, not the history', () => withLedger(({ stores, db }) => {
  stores.notes.save({ body: 'Same', version: 0 }, ctxOf(1));
  const again = stores.notes.save({ body: 'Same', version: 1 }, ctxOf(2));
  assert.deepEqual([again.version, again.updated_by], [1, 1]);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE entity = 'notes'").n, 1);
  assert.equal(stores.notes.save({ body: '', version: 1 }, ctxOf(2)).body, '', 'the text can be cleared');
  assert.equal(stores.notes.save({ body: '', version: 2 }, ctxOf(1)).version, 2, 'and an empty text again changes nothing');
}));

test('the text comes back as typed: only the line breaks become \n; blanks, tabs, blank lines and the form of an accent are kept', () => {
  assert.equal(cleanNotes('Wi-Fi:\r\n  Example_net \r\n\r\n\tpass\rend  '), 'Wi-Fi:\n  Example_net \n\n\tpass\nend  ');
  assert.equal(cleanNotes('  indented first line'), '  indented first line');
  assert.equal(cleanNotes('Example_pass '), 'Example_pass ', 'a password with a blank at its end');
  assert.equal(cleanNotes('Cafe\u0301'), 'Cafe\u0301', 'a decomposed accent is not composed');
  assert.equal(cleanNotes('   '), '');
  assert.equal(cleanNotes('<b>no markup</b> & *no markdown* http://example.com'), '<b>no markup</b> & *no markdown* http://example.com', 'nothing is interpreted, only stored');
});

test('a text that is no text, too long, or holds a control character is refused', () => {
  const refused = value => {
    const err = thrown(() => cleanNotes(value));
    assert.ok(err instanceof ValidationError, JSON.stringify(value));
    assert.deepEqual([err.field, err.key], ['body', 'error.notes.body']);
  };
  for (const value of [undefined, null, 5, {}, 'a\u0007b', 'a\u0000b', 'a‮b', 'a⁦b', 'a'.repeat(MAX_NOTES + 1), '€'.repeat(MAX_NOTES + 1)]) refused(value);
  assert.equal(cleanNotes('a'.repeat(MAX_NOTES)).length, MAX_NOTES, 'the limit itself is allowed');
  assert.equal([...cleanNotes('€'.repeat(MAX_NOTES))].length, MAX_NOTES, 'counted in characters, not bytes');
});

test('the history says that the notes changed, by whom and how long they are, and never what they say; the export has the text', () => withLedger(({ stores, db }) => {
  stores.notes.save({ body: 'Example_secret_phrase_one', version: 0 }, ctxOf(1));
  stores.notes.save({ body: 'Example_secret_phrase_two!', version: 1 }, ctxOf(2));
  const rows = db.all("SELECT member_id, action, before, after FROM op WHERE entity = 'notes' ORDER BY id");
  assert.deepEqual(rows.map(r => [r.member_id, r.action, JSON.parse(r.before), JSON.parse(r.after)]), [
    [1, 'update', { version: 0, length: 0 }, { version: 1, length: 25 }],
    [2, 'update', { version: 1, length: 25 }, { version: 2, length: 26 }],
  ]);
  assert.ok(!JSON.stringify(db.all('SELECT * FROM op')).includes('secret_phrase'), 'no history row holds the text');
  assert.deepEqual(stores.exporter.data().notes, { body: 'Example_secret_phrase_two!', version: 2, updated_by: 2, updated_at: NOW.toISOString() });
}));

test('two households have notes of their own, and the table refuses a writer of another household', () => withLedger(({ stores, root, db }) => {
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Other', '2026-12', '2026-12', ?)", NOW.toISOString());
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (9, 2, 'Noah', 'NZ', 'de', 'admin', ?)", NOW.toISOString());
  const other = root.forHousehold(2);
  stores.notes.save({ body: 'mine', version: 0 }, ctxOf(1));
  assert.equal(other.notes.get().body, '');
  assert.equal(other.notes.save({ body: 'theirs', version: 0 }, ctxOf(9)).version, 1, 'a version of its own: the other household\'s save did not count');
  assert.equal(stores.notes.get().body, 'mine');
  assert.throws(() => other.notes.save({ body: 'x', version: 1 }, ctxOf(1)), TypeError);
  assert.throws(() => db.run("UPDATE household_note SET updated_by = 9 WHERE household_id = 1"), /crosses households/);
  assert.throws(() => db.run("INSERT INTO household_note (household_id, body, version, updated_by, updated_at) VALUES (1, 'x', 1, 9, 'x')"), /crosses households|UNIQUE|constraint/);
}));
