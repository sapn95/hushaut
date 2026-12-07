// The CSV writer is a pure function: these tests need no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expensesCsv, parseCsv, raw, settlementsCsv, textCell, toCsv } from '../src/export/csv.mjs';

const LABELS = {
  id: 'Nr.', date: 'Datum', purpose: 'Zweck', category: 'Kategorie', paid_by: 'Bezahlt von', amount: 'Betrag CHF', split: 'Aufteilung',
  share: name => `Anteil ${name} CHF`, period_from: 'Zeitraum von', period_to: 'Zeitraum bis', from: 'Von', to: 'An', way: 'Weg',
  // The words of the person's language, as the pages say them.
  category_name: key => ({ groceries: 'Lebensmittel', fixed: 'Fixkosten', other: 'Anderes' })[key],
  mode_name: key => ({ equal: 'Gleich', percent: 'Prozent' })[key],
  way_name: key => ({ twint: 'TWINT', bank: 'Bank' })[key],
};

const DATA = {
  members: [{ id: 1, name: 'Luca', short: 'LU' }, { id: 2, name: 'Mara', short: 'MA' }],
  start: { start_month: '2026-12', balances: [] },
  expenses: [
    { id: 7, amount: 123455, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, shares: [{ member: 1, amount: 61728 }, { member: 2, amount: 61727 }] },
    { id: 8, amount: -500, purpose: 'Example_Refund', day: '2026-12-05', category: 'other', paid_by: 2, split: { mode: 'percent', members: [1, 2], percent: { 1: 100, 2: 0 } }, shares: [{ member: 1, amount: -500 }] },
  ],
  settlements: [{ id: 3, from_member: 2, to_member: 9, amount: 1000, day: '2026-12-05', way: 'twint' }],
};

test('a text cell is quoted with its quotes doubled, and the separator, a line break and a quote stay inside it', () => {
  assert.equal(textCell('Example_Plain'), '"Example_Plain"');
  assert.equal(textCell('a;b'), '"a;b"');
  assert.equal(textCell('say "hi"'), '"say ""hi"""');
  assert.equal(textCell('line\nbreak\r\nnext'), '"line\nbreak\r\nnext"');
  assert.equal(textCell(''), '""');
  assert.equal(textCell(undefined), '""');
  assert.equal(textCell(null), '""');
});

test('a text cell that starts like a formula gets an apostrophe, and only one that starts like it', () => {
  for (const start of ['=', '+', '-', '@', '\t', '\r']) assert.equal(textCell(`${start}1+1`), `"'${start}1+1"`, JSON.stringify(start));
  for (const text of ['a=1', '1+1', 'x-y', 'a@b', ' =1', "'=1", '\nx']) assert.ok(!textCell(text).startsWith(`"'`) || text.startsWith("'"), text);
  assert.equal(textCell(' =1'), '" =1"', 'a space in front is not a formula start');
});

test('a purpose with a semicolon, a quote, a line break and an equals sign survives a write and a parse', () => {
  const purpose = '=Example;"quoted"\nsecond line';
  const file = toCsv([[purpose, raw(1)]]);
  assert.equal(file, `\uFEFF"'=Example;""quoted""\nsecond line";1\r\n`);
  assert.deepEqual(parseCsv(file), [[`'${purpose}`, '1']]);
});

test('the file is UTF-8 with a byte order mark, semicolons and CRLF after every line, the last included', () => {
  const file = toCsv([['a', 'b'], ['c', raw('2026-12-05')]]);
  assert.ok(file.startsWith('\uFEFF'));
  assert.equal(file, '\uFEFF"a";"b"\r\n"c";2026-12-05\r\n');
  assert.ok(file.endsWith('\r\n'));
  assert.equal(file.split('\r\n').length, 3);
  assert.equal(Buffer.from(file, 'utf8').subarray(0, 3).toString('hex'), 'efbbbf');
  assert.equal(toCsv([]), '\uFEFF');
});

test('amount and date cells are written raw, without quotes and without an apostrophe, also a negative amount', () => {
  assert.equal(toCsv([[raw('-12.50'), raw('1234.00'), raw('2026-12-05'), raw(7)]]), `\uFEFF-12.50;1234.00;2026-12-05;7\r\n`);
});

test('a raw cell that is not a number or a day is refused, so a text cannot escape the quoting', () => {
  for (const bad of ["1'234.00", '=1+1', '1;2', '12.5', '2026-12-5', '"x"', '', '1\n2', '-', '=cmd|calc']) assert.throws(() => toCsv([[raw(bad)]]), TypeError, bad);
  assert.throws(() => toCsv([[7]]), TypeError, 'a bare number is neither a text nor a raw cell');
  assert.throws(() => toCsv([[{}]]), TypeError);
  assert.throws(() => toCsv([[null]]), TypeError);
});

test('parseCsv reads what toCsv wrote: empty cells, empty rows of one cell, quotes, CRLF and a bare LF', () => {
  const rows = [['a', '', 'c'], [''], ['x"y', ';', 'a\r\nb']];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
  assert.deepEqual(parseCsv('"a";"b"\n"c";"d"'), [['a', 'b'], ['c', 'd']], 'a bare LF and no final line break');
  assert.deepEqual(parseCsv('"a";\r\n'), [['a', '']], 'a trailing separator is an empty cell');
  assert.deepEqual(parseCsv('a;b\r'), [['a', 'b']], 'a lone CR ends a line');
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('\uFEFF'), []);
});

test('the expenses file has a head, one line per expense and one share column per member, in the labels given', () => {
  const rows = parseCsv(expensesCsv(DATA, LABELS));
  assert.deepEqual(rows[0], ['Nr.', 'Datum', 'Zweck', 'Kategorie', 'Bezahlt von', 'Betrag CHF', 'Aufteilung', 'Anteil Luca CHF', 'Anteil Mara CHF', 'Zeitraum von', 'Zeitraum bis']);
  assert.deepEqual(rows[1], ['7', '2026-12-04', 'Example_Coop', 'Lebensmittel', 'Luca', '1234.55', 'Gleich', '617.28', '617.27', '', ''], 'words, not keys, and no thousands mark');
  assert.deepEqual(rows[2], ['8', '2026-12-05', 'Example_Refund', 'Anderes', 'Mara', '-5.00', 'Prozent', '-5.00', '0.00', '', ''], 'a missing share is 0.00');
  assert.equal(rows.length, 3);
});

test('an expense with a period carries its two days in the last two columns, and the columns before them stay where they were', () => {
  const data = { ...DATA, expenses: [{ ...DATA.expenses[0], period_from: '2026-04-05', period_to: '2027-04-04' }] };
  const rows = parseCsv(expensesCsv(data, LABELS));
  assert.deepEqual(rows[1].slice(0, 9), ['7', '2026-12-04', 'Example_Coop', 'Lebensmittel', 'Luca', '1234.55', 'Gleich', '617.28', '617.27']);
  assert.deepEqual(rows[1].slice(9), ['2026-04-05', '2027-04-04']);
});

test('the settlements file names both sides, and #id for a person who is not in the list', () => {
  const rows = parseCsv(settlementsCsv(DATA, LABELS));
  assert.deepEqual(rows[0], ['Nr.', 'Datum', 'Von', 'An', 'Betrag CHF', 'Weg']);
  assert.deepEqual(rows[1], ['3', '2026-12-05', 'Mara', '#9', '10.00', 'TWINT']);
});

test('an amount from CHF 1000 up has no thousands mark in either file, so every amount and share parses as a number', () => {
  const data = {
    ...DATA,
    expenses: [{ id: 1, amount: 123456, purpose: 'Example_Rent', day: '2026-12-01', category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, shares: [{ member: 1, amount: 61728 }, { member: 2, amount: 61728 }] },
      { id: 2, amount: -10000000, purpose: 'Example_Refund', day: '2026-12-02', category: 'other', paid_by: 2, split: { mode: 'equal', members: [1, 2] }, shares: [{ member: 1, amount: -5000000 }, { member: 2, amount: -5000000 }] }],
    settlements: [{ id: 1, from_member: 2, to_member: 1, amount: 1234567, day: '2026-12-05', way: 'bank' }],
  };
  const file = expensesCsv(data, LABELS);
  assert.ok(!file.includes("'"), 'no apostrophe anywhere in the expenses file');
  const rows = parseCsv(file).slice(1);
  assert.deepEqual(rows.map(r => [r[5], r[7], r[8]].map(Number)), [[1234.56, 617.28, 617.28], [-100000, -50000, -50000]]);
  const paid = parseCsv(settlementsCsv(data, LABELS));
  assert.ok(!paid.flat().some(cell => cell.includes("'")));
  assert.equal(Number(paid[1][4]), 12345.67);
});

test('a name or a label that starts like a formula is guarded as well, in the head and in the rows', () => {
  const data = { ...DATA, members: [{ id: 1, name: '=HYPERLINK("x")', short: 'LU' }, { id: 2, name: '+Mara', short: 'MA' }] };
  const rows = parseCsv(expensesCsv(data, { ...LABELS, id: '@Nr.' }));
  assert.equal(rows[0][0], "'@Nr.");
  assert.equal(rows[0][7], 'Anteil =HYPERLINK("x") CHF', 'the label does not start with the name');
  assert.equal(rows[1][4], `'=HYPERLINK("x")`);
  assert.equal(rows[2][4], "'+Mara");
  const settled = parseCsv(settlementsCsv(data, LABELS));
  assert.equal(settled[1][2], "'+Mara");
});
