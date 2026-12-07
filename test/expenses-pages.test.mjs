// The expense pages' pieces, rendered directly (no server), and the texts of
// the expenses in both languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';
import { categoryText, dayDate, effectHtml, effectOf, listPath, people, shiftMonth, showDay } from '../src/web/pages/expenses.mjs';
import { changeSentences, describeSplit } from '../src/web/pages/expense-detail.mjs';
import { CATEGORIES } from '../src/store/expenses.mjs';

const ROOT = join(import.meta.dirname, '..');
const MEMBERS = [{ id: 1, name: 'Luca', active: 1 }, { id: 2, name: 'Mara', active: 1 }, { id: 3, name: 'Noah', active: 0 }];
const who = language => people({ members: MEMBERS, viewer: 1, language });

test('shiftMonth steps over a year in both directions and keeps the zero padding', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2027-01', -1), '2026-12');
  assert.equal(shiftMonth('2026-05', 1), '2026-06');
  assert.equal(shiftMonth('2026-05', -4), '2026-01');
  assert.equal(shiftMonth('2026-05', -5), '2025-12');
  assert.equal(shiftMonth('2026-05', 0), '2026-05');
});

test('a calendar day is shown as the day it is, whatever the zone of the server', () => {
  assert.equal(showDay('2026-12-04', 'de'), 'Fr 4.12.');
  assert.equal(showDay('2026-12-04', 'en'), 'Fri 4 Dec');
  assert.equal(showDay('2026-12-04', 'de', 'full'), 'Fr 4.12.2026');
  assert.equal(dayDate('2026-01-01').toISOString(), '2026-01-01T12:00:00.000Z');
  assert.equal(listPath('2026-12'), '/expenses?month=2026-12');
  assert.equal(listPath('2026-12', 'other'), '/expenses?month=2026-12&category=other');
});

test('people name the viewer "You" as an actor, and a stranger as "Someone"', () => {
  const p = who('de');
  assert.deepEqual([p.actor(1), p.actor(2), p.actor(9), p.name(1), p.name(9)], ['Du', 'Mara', 'Jemand', 'Luca', 'Jemand']);
  assert.deepEqual([p.known(2), p.known(9)], [true, false]);
  assert.equal(who('en').actor(1), 'You');
});

test('the effect of an expense on the viewer is what they paid minus their share', () => {
  const expense = { amount: 4580, paid_by: 1, shares: [{ member: 1, amount: 2290 }, { member: 2, amount: 2290 }] };
  assert.equal(effectOf(expense, 1), 2290);
  assert.equal(effectOf(expense, 2), -2290);
  assert.equal(effectOf(expense, 3), 0);
});

test('an effect is a sign and a number to the eye and a sentence to a screen reader, in the colour of its sign', () => {
  assert.equal(effectHtml(2290, 'de'), '<span class="c-effect pos"><span aria-hidden="true">+22.90</span><span class="sr-only">Dein Saldo steigt um CHF 22.90</span></span>');
  assert.equal(effectHtml(-1157, 'en'), '<span class="c-effect neg"><span aria-hidden="true">−11.57</span><span class="sr-only">Your balance falls by CHF 11.57</span></span>');
  assert.equal(effectHtml(0, 'de'), '<span class="c-effect"><span aria-hidden="true">0.00</span><span class="sr-only">Dein Saldo bleibt gleich</span></span>');
  assert.match(effectHtml(100000000, 'de', 'x'), /^<span class="x pos"><span aria-hidden="true">\+1&#39;000&#39;000\.00</);
});

test('a split in words names who takes part, and an unknown person is "Someone", never an id', () => {
  const p = who('de');
  assert.equal(describeSplit({ mode: 'equal', members: [1, 2] }, { who: p, language: 'de' }), 'gleich auf Luca und Mara');
  assert.equal(describeSplit({ mode: 'equal', members: [1, 2, 3] }, { who: p, language: 'de' }), 'gleich auf Luca, Mara und Noah');
  assert.equal(describeSplit({ mode: 'equal', members: [1, 2, 3] }, { who: who('en'), language: 'en' }), 'equally between Luca, Mara and Noah');
  assert.equal(describeSplit({ mode: 'percent', members: [1, 2], percent: { 1: 60, 2: 40 } }, { who: p, language: 'de' }), 'nach Prozent: Luca 60 %, Mara 40 %');
  assert.equal(describeSplit({ mode: 'fixed', members: [1, 2], fixed: { 1: 123456 }, rest: 2 }, { who: p, language: 'de' }), "nach Betrag: Luca 1'234.56, Mara Rest");
  assert.equal(describeSplit({ mode: 'equal', members: [9] }, { who: p, language: 'de' }), 'gleich auf Jemand');
});

test('the history of a change is one sentence per field that changed, and a field that did not is left out', () => {
  const p = who('de');
  const row = { amount: 1000, purpose: 'a', day: '2026-12-01', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1, 2] } };
  const sentences = (before, after) => changeSentences({ action: 'update', before, after }, { who: p, language: 'de' });
  assert.deepEqual(sentences(row, row), ['Gespeichert, ohne dass sich ein Wert geändert hat']);
  assert.deepEqual(sentences(row, { ...row, amount: 1050 }), ['Betrag von CHF 10.00 auf CHF 10.50 geändert']);
  assert.deepEqual(sentences(row, { ...row, purpose: 'b' }), ['Wofür von «a» auf «b» geändert']);
  assert.deepEqual(sentences(row, { ...row, day: '2026-12-02' }), ['Datum von Di 1.12.2026 auf Mi 2.12.2026 geändert']);
  assert.deepEqual(sentences(row, { ...row, category: 'groceries' }), ['Kategorie von Anderes auf Lebensmittel geändert']);
  assert.deepEqual(sentences(row, { ...row, paid_by: 2 }), ['Bezahlt von Mara statt von Luca']);
  assert.deepEqual(sentences(row, { ...row, split: { mode: 'equal', members: [1] } }), ['Aufteilung von gleich auf Luca und Mara auf gleich auf Luca geändert']);
  assert.equal(sentences(row, { ...row, amount: 2, purpose: 'z', paid_by: 2 }).length, 3);
  assert.deepEqual(changeSentences({ action: 'create', after: { ...row, amount: 123456 } }, { who: p, language: 'de' }), ["Erfasst: a, CHF 1'234.56"]);
  assert.deepEqual(changeSentences({ action: 'remove' }, { who: p, language: 'de' }), ['Ausgabe gelöscht']);
  assert.deepEqual(changeSentences({ action: 'restore' }, { who: p, language: 'en' }), ['Expense restored']);
  // The English wording quotes the purpose and names the same fields.
  assert.deepEqual(changeSentences({ action: 'update', before: row, after: { ...row, purpose: 'b' } }, { who: who('en'), language: 'en' }), ['What for changed from "a" to "b"']);
});

test('every category the store has a text in both languages', () => {
  for (const category of CATEGORIES) {
    assert.ok(de[`expenses.cat_${category}`] && en[`expenses.cat_${category}`], category);
    assert.notEqual(categoryText('de', category), `expenses.cat_${category}`);
  }
  assert.equal(CATEGORIES.length, 6);
  assert.equal(categoryText('de', 'invented'), 'expenses.cat_invented', 'a gap stays visible');
});

test('the expense texts: the same keys and placeholders in both languages, none unused, none missing, no dash, du in German', () => {
  const keys = Object.keys(de).filter(key => key.startsWith('expenses.'));
  assert.deepEqual(keys.sort(), Object.keys(en).filter(key => key.startsWith('expenses.')).sort());
  const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  for (const key of keys) {
    assert.deepEqual(placeholders(de[key]), placeholders(en[key]), key);
    assert.doesNotMatch(de[key] + en[key], /[–—]/, key);
    assert.doesNotMatch(de[key], /ß|\b(Sie|Ihr|Ihre)\b/, key);
  }
  const files = ['src/web/pages/expenses.mjs', 'src/web/pages/expense-form.mjs', 'src/web/pages/expense-detail.mjs', 'src/web/routes/expenses.mjs'];
  const source = files.map(file => readFileSync(join(ROOT, file), 'utf8')).join('\n');
  // 'expenses.js' is the list's script, not a text.
  const used = new Set([...source.matchAll(/['"`](expenses\.[a-z_]+)['"`]/g)].map(m => m[1]).filter(key => key !== 'expenses.js'));
  // Keys built from a name: the category, the mode, and the three "by" lines.
  for (const category of CATEGORIES) used.add(`expenses.cat_${category}`);
  for (const mode of ['equal', 'percent', 'fixed']) used.add(`expenses.mode_${mode}`);
  for (const line of ['entered_by', 'changed_by', 'deleted_by']) { used.add(`expenses.${line}`); used.add(`expenses.${line}_you`); }
  for (const key of used) assert.ok(Object.hasOwn(de, key), `${key} is used and has no text`);
  for (const key of keys) assert.ok(used.has(key), `${key} has a text and nothing uses it`);
});
