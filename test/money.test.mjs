import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_AMOUNT, formatAmount, formatSigned, parseAmount } from '../public/lib/money.js';

// U+2212, the minus sign, which is not the hyphen on the keyboard.
const MINUS = String.fromCharCode(0x2212);

test('the limit is CHF 100000.00 in Rappen', () => {
  assert.equal(MAX_AMOUNT, 10_000_000);
});

test('every form the plan names is read to the same Rappen', () => {
  const cases = [
    ['84.20', 8420], ['84,2', 8420], ['84', 8400], ["1'234.55", 123455], [`1${String.fromCharCode(0x2019)}234.55`, 123455],
    ['1 234.55', 123455], ['1.234,55', 123455], ['1,234.55', 123455],
  ];
  for (const [text, rappen] of cases) assert.equal(parseAmount(text), rappen, text);
});

test('other spellings that mean one thing for certain are read', () => {
  const cases = [
    ['0', 0], ['0.05', 5], ['0,5', 50], ['84,20', 8420], [' 84.20 ', 8420], ['007.5', 750],
    ["1'234", 123400], ['1 234', 123400], [`1${String.fromCharCode(0xa0)}234.50`, 123450], [`1${String.fromCharCode(0x202f)}234.50`, 123450],
    ['12.345,6', 1234560], ["12'345.60", 1234560], ['100000', MAX_AMOUNT], ['100000.00', MAX_AMOUNT],
  ];
  for (const [text, rappen] of cases) assert.equal(parseAmount(text), rappen, text);
});

test('what cannot be read for certain is null, so a typo is never booked as another sum', () => {
  const refused = [
    '', ' ', 'abc', '-5', '+5', '--5', '84.205', '84.', '.5', ',5', '8 4', '1.2.3',
    // A grouped number without decimals could mean two things.
    '1.234', '1,234', '12.345', '1.234.567',
    // Group and decimal mark must differ, and the groups must agree.
    '1,234,56', '1.234.56', '1.234,567.89', "1'234.567", '1 2345.50',
    // Above the limit, including numbers a float could no longer hold.
    '100000.01', '100001', '99999999999999999999', '1e5', '0x10', '\n', '84\n20',
  ];
  for (const text of refused) assert.equal(parseAmount(text), null, JSON.stringify(text));
  for (const value of [undefined, null, 84.2, 8420, {}, []]) assert.equal(parseAmount(value), null, String(value));
});

test('the size limit is on the Rappen, and digits that are only zeros do not count', () => {
  assert.equal(parseAmount('100000.00'), MAX_AMOUNT);
  assert.equal(parseAmount('100000.01'), null);
  assert.equal(parseAmount('000000000000100000'), MAX_AMOUNT);
  assert.equal(parseAmount('0000000000000'), 0);
});

test('formatAmount groups thousands with an apostrophe and signs only a negative number', () => {
  assert.equal(formatAmount(0), '0.00');
  assert.equal(formatAmount(5), '0.05');
  assert.equal(formatAmount(1234550), "12'345.50");
  assert.equal(formatAmount(100), '1.00');
  assert.equal(formatAmount(99999), '999.99');
  assert.equal(formatAmount(100000), "1'000.00");
  assert.equal(formatAmount(-5), '-0.05');
  assert.equal(formatAmount(-1234550), "-12'345.50");
  assert.equal(formatAmount(MAX_AMOUNT), "100'000.00");
});

test('formatSigned shows a plus, the real minus sign, or a bare zero', () => {
  assert.equal(formatSigned(0), '0.00');
  assert.equal(formatSigned(5), '+0.05');
  assert.equal(formatSigned(2290), '+22.90');
  assert.equal(formatSigned(-1157), `${MINUS}11.57`);
  assert.equal(formatSigned(1234550), "+12'345.50");
  assert.equal(formatSigned(-1234550), `${MINUS}12'345.50`);
  assert.notEqual(formatSigned(-1).charAt(0), '-', 'not a hyphen');
});

test('what formatAmount prints, parseAmount reads back', () => {
  for (const rappen of [0, 1, 5, 99, 100, 101, 1234, 123456, 8420, MAX_AMOUNT - 1, MAX_AMOUNT]) {
    assert.equal(parseAmount(formatAmount(rappen)), rappen, String(rappen));
  }
});

test('a fraction or a non-number is a bug in the caller and stops, not a rounded amount', () => {
  for (const bad of [84.2, 0.5, NaN, Infinity, '84', null, undefined, 2 ** 53]) {
    assert.throws(() => formatAmount(bad), RangeError, String(bad));
    assert.throws(() => formatSigned(bad), RangeError, String(bad));
  }
});
