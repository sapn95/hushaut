import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// A net, not a proof: the behavioural tests in households-isolation.test.mjs
// are the proof. It catches the query somebody wrote in a hurry without the
// household in it, in the one place where that is found without a second
// household in the test.

const STORE = join(import.meta.dirname, '..', 'src', 'store');

/** The string and template literals of a JavaScript source, comments left out. */
export function literals(source) {
  const found = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (c === '/' && source[i + 1] === '*') {
      i = source.indexOf('*/', i + 2) + 2;
    } else if (c === "'" || c === '"' || c === '`') {
      let text = '';
      i += 1;
      let depth = 0;
      while (i < source.length && !(source[i] === c && depth === 0)) {
        if (source[i] === '\\') {
          text += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (c === '`' && source[i] === '$' && source[i + 1] === '{') depth += 1;
        else if (c === '`' && source[i] === '}' && depth > 0) depth -= 1;
        text += source[i];
        i += 1;
      }
      assert.ok(i < source.length, 'a literal was never closed: the scanner lost its place');
      found.push(text);
      i += 1;
    } else if (c === '/' && /[=(,:]\s*$/.test(source.slice(Math.max(0, i - 3), i))) {
      // A regular expression literal: skip it, its quotes are no strings.
      i += 1;
      while (i < source.length && source[i] !== '/') i += source[i] === '\\' ? 2 : 1;
      i += 1;
    } else {
      i += 1;
    }
  }
  return found;
}

const TABLES = ['member_email', 'member', 'expense', 'settlement', 'carry', 'op', 'event', 'event_member', 'event_skip', 'cal_feed', 'repeating', 'member_picture', 'list_item', 'push_subscription', 'push_kind', 'push_due'];
const TOUCH = new RegExp(`\\b(?:INSERT INTO|UPDATE|FROM|JOIN)\\s+(?:${TABLES.join('|')})\\b`);

/** The literals that read or write one of these tables without naming `household_id`. */
export const unfiltered = source => literals(source).filter(text => TOUCH.test(text) && !text.includes('household_id'));

// A statement that is right without the household, with the reason. Matched by
// a fragment of its text.
const EXEMPT = [
  // Ids of members, expenses and settlements are one sequence for the whole installation, so a query by the member's id names exactly this household's rows.
  ['EXISTS (SELECT 1 FROM share WHERE member_id = ?1)', 'remove(): rows that refer to one member id'],
  // The next member id is one above every id ever used, in any household: that is the point of it.
  ['COALESCE((SELECT MAX(id) FROM member), 0)', 'nextMemberId(): global on purpose'],
];

test('the scanner finds literals and leaves comments and regular expressions alone', () => {
  const source = "const a = 'x'; // 'not this'\nconst b = `y ${a} z`; /* \"nor this\" */ const r = /['\"]/; const c = \"w\";";
  assert.deepEqual(literals(source), ['x', 'y ${a} z', 'w']);
});

test('the net catches a statement without the household, and lets a filtered one pass', () => {
  assert.deepEqual(unfiltered("db.all('SELECT id FROM member ORDER BY id')"), ['SELECT id FROM member ORDER BY id']);
  assert.deepEqual(unfiltered("db.run('UPDATE expense SET amount = 1 WHERE id = ?')").length, 1);
  assert.deepEqual(unfiltered("db.run('INSERT INTO op (at) VALUES (?)')").length, 1);
  assert.deepEqual(unfiltered("db.all('SELECT id FROM member WHERE household_id = ? ORDER BY id')"), []);
  assert.deepEqual(unfiltered("db.get('SELECT id FROM household')"), [], 'the household table itself is no row of a household');
  assert.deepEqual(unfiltered("db.get('SELECT 1 FROM share WHERE expense_id = ?')"), [], 'share belongs to its expense');
});

test('the net covers the calendar tables: event, event_member and cal_feed all need the household', () => {
  assert.equal(unfiltered("db.all('SELECT id FROM event WHERE id = ?')").length, 1);
  assert.equal(unfiltered("db.run('UPDATE event SET title = ? WHERE id = ?')").length, 1);
  assert.equal(unfiltered("db.run('INSERT INTO event (title) VALUES (?)')").length, 1);
  assert.equal(unfiltered("db.run('DELETE FROM cal_feed WHERE member_id = ?')").length, 1);
  assert.equal(unfiltered("db.get('SELECT 1 FROM x JOIN cal_feed f ON f.member_id = x.id')").length, 1);
  assert.deepEqual(unfiltered("db.all('SELECT id FROM event WHERE household_id = ?')"), []);
  assert.equal(unfiltered("db.all('SELECT member_id FROM event_member WHERE event_id = ?')").length, 1);
  assert.deepEqual(unfiltered("db.all('SELECT member_id FROM event_member WHERE household_id = ? AND event_id = ?')"), []);
  const files = readdirSync(STORE);
  assert.ok(files.includes('events.mjs') && files.includes('feeds.mjs'), 'the calendar stores are scanned');
  const sql = literals(readFileSync(join(STORE, 'events.mjs'), 'utf8')).concat(literals(readFileSync(join(STORE, 'feeds.mjs'), 'utf8')));
  assert.ok(sql.some(text => /\b(?:FROM|INTO|UPDATE) event\b/.test(text)) && sql.some(text => /\b(?:FROM|INTO|UPDATE) cal_feed\b/.test(text)), 'and they do touch both tables');
});

test('every statement in the store on a table with household_id names it', () => {
  const files = readdirSync(STORE).filter(f => f.endsWith('.mjs') && !['migrations.mjs', 'db.mjs'].includes(f));
  assert.ok(files.includes('members.mjs') && files.includes('access.mjs'));
  const missing = [];
  for (const file of files) {
    for (const text of unfiltered(readFileSync(join(STORE, file), 'utf8'))) {
      if (!EXEMPT.some(([fragment]) => text.includes(fragment))) missing.push(`${file}: ${text.replace(/\s+/g, ' ').slice(0, 100)}`);
    }
  }
  assert.deepEqual(missing, []);
  // Every exemption is still needed: one that matches nothing is dead text.
  const all = files.flatMap(file => literals(readFileSync(join(STORE, file), 'utf8')));
  for (const [fragment] of EXEMPT) assert.ok(all.some(text => text.includes(fragment)), fragment);
});

test('the net covers the repeating table: a statement on it needs the household, and the store does touch it', () => {
  assert.equal(unfiltered("db.all('SELECT id FROM repeating WHERE id = ?')").length, 1);
  assert.equal(unfiltered("db.run('UPDATE repeating SET paused = 1 WHERE id = ?')").length, 1);
  assert.equal(unfiltered("db.run('INSERT INTO repeating (kind) VALUES (?)')").length, 1);
  assert.equal(unfiltered("db.get('SELECT 1 FROM x JOIN repeating r ON r.id = x.repeating_id')").length, 1);
  assert.deepEqual(unfiltered("db.all('SELECT id FROM repeating WHERE household_id = ? AND id = ?')"), []);
  const files = readdirSync(STORE);
  assert.ok(files.includes('repeating.mjs'), 'the store of repeating entries is scanned');
  const sql = literals(readFileSync(join(STORE, 'repeating.mjs'), 'utf8'));
  assert.ok(sql.some(text => /\b(?:FROM|INTO|UPDATE) repeating\b/.test(text)), 'and it does touch the table');
  // The year view and the booking read the link columns of the two booking tables by name: those carry the household too.
  const ledger = literals(readFileSync(join(STORE, 'ledger.mjs'), 'utf8')).filter(text => text.includes('repeating_id'));
  assert.ok(ledger.length > 0 && ledger.every(text => text.includes('household_id')));
});
