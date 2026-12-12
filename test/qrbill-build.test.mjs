import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, buildQrBill, checkAccount, ibanChecksumOk, isQrIban, parseQrBill, swissText } from '../public/lib/qrbill.js';
import { decodeQr } from './fixtures/qr-decoder.mjs';
import { encodeQr } from '../public/lib/qrcode.js';
import { makeIban, makeQrIban, mod97 } from './fixtures/iban.mjs';

const IBAN = makeIban('CH', '00762', '4711');
const typed = (over = {}) => ({ iban: IBAN, name: 'Luca Example', street: 'Example_Street', number: '1', postal_code: '3000', town: 'Example_Town', country: 'CH', ...over });
const refused = (over, field, key) => {
  const result = checkAccount(typed(over));
  assert.equal(result.ok, false, JSON.stringify(over));
  assert.deepEqual([result.field, result.key], [field, key], JSON.stringify(over));
};

test('the made-up IBANs of the tests have real check digits, and are CH or LI of the right length', () => {
  for (const iban of [IBAN, makeIban('LI', '08810', '7'), makeQrIban(), makeIban('CH', '00762', '0')]) {
    assert.equal(iban.length, 21);
    assert.equal(mod97(iban.slice(4) + iban.slice(0, 4)), 1);
    assert.ok(ibanChecksumOk(iban));
  }
  assert.ok(!ibanChecksumOk(IBAN.slice(0, -1) + (IBAN.endsWith('1') ? '2' : '1')));
});

test('an account is accepted as typed, with spaces and lower case in the IBAN, and comes back clean', () => {
  const grouped = IBAN.replace(/(.{4})/g, '$1 ').toLowerCase();
  const result = checkAccount(typed({ iban: ` ${grouped} `, name: '  Luca   Example '.replace(/\s{2,}/g, ' '), country: ' li ' }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.account, { iban: IBAN, name: 'Luca Example', street: 'Example_Street', number: '1', postalCode: '3000', town: 'Example_Town', country: 'LI' });
  assert.equal(checkAccount(typed({ number: '' })).account.number, '', 'the house number may be empty');
  assert.equal(checkAccount(typed({ number: undefined })).account.number, '');
  assert.equal(checkAccount(typed({ number: '   ' })).account.number, '');
  assert.equal(checkAccount(typed({ iban: makeIban('LI', '08810', '7') })).ok, true, 'a Liechtenstein IBAN');
});

test('the IBAN is refused with the reason: not an IBAN, a mistyped digit, another country, a QR-IBAN', () => {
  const wrong = IBAN.slice(0, -1) + (IBAN.endsWith('1') ? '2' : '1');
  refused({ iban: '' }, 'iban', 'error.account.iban');
  refused({ iban: 'hello' }, 'iban', 'error.account.iban');
  refused({ iban: wrong }, 'iban', 'error.account.iban');
  refused({ iban: 12345 }, 'iban', 'error.account.iban');
  refused({ iban: undefined }, 'iban', 'error.account.iban');
  refused({ iban: makeIban('CH', '00762', '4711').replace(/^CH../, 'CH00') }, 'iban', 'error.account.iban');
  refused({ iban: 'DE89370400440532013000' }, 'iban', 'error.account.iban_country');
  // A QR-IBAN has the institution number 30000 to 31999 in positions 5 to 9. It is refused, and the edges tell it from the ordinary ones.
  refused({ iban: makeQrIban() }, 'iban', 'error.account.iban_qr');
  refused({ iban: makeIban('CH', '30000', '1') }, 'iban', 'error.account.iban_qr');
  refused({ iban: makeIban('CH', '31999', '1') }, 'iban', 'error.account.iban_qr');
  refused({ iban: makeIban('LI', '31000', '1') }, 'iban', 'error.account.iban_qr');
  assert.equal(checkAccount(typed({ iban: makeIban('CH', '29999', '1') })).ok, true);
  assert.equal(checkAccount(typed({ iban: makeIban('CH', '32000', '1') })).ok, true);
  assert.ok(isQrIban(makeQrIban()) && !isQrIban(IBAN));
  assert.equal(checkAccount(null).ok, false);
  assert.equal(checkAccount('CH').ok, false);
});

test('the texts have the lengths of the standard and its character set, and the first fault is named', () => {
  const edge = { name: 'a'.repeat(LIMITS.name), street: 'b'.repeat(LIMITS.street), number: 'c'.repeat(LIMITS.number), postal_code: 'd'.repeat(LIMITS.postalCode), town: 'e'.repeat(LIMITS.town) };
  assert.equal(checkAccount(typed(edge)).ok, true, 'every field at its limit');
  assert.deepEqual(LIMITS, { name: 70, street: 70, number: 16, postalCode: 16, town: 35, message: 140 });
  refused({ name: 'a'.repeat(71) }, 'name', 'error.account.name');
  refused({ name: '' }, 'name', 'error.account.name');
  refused({ name: '   ' }, 'name', 'error.account.name');
  refused({ name: 12 }, 'name', 'error.account.name');
  refused({ street: 'b'.repeat(71) }, 'street', 'error.account.street');
  refused({ street: '' }, 'street', 'error.account.street');
  refused({ number: 'c'.repeat(17) }, 'number', 'error.account.number');
  refused({ postal_code: 'd'.repeat(17) }, 'postal_code', 'error.account.postal_code');
  refused({ postal_code: '' }, 'postal_code', 'error.account.postal_code');
  refused({ town: 'e'.repeat(36) }, 'town', 'error.account.town');
  refused({ town: '' }, 'town', 'error.account.town');
  refused({ country: 'DE' }, 'country', 'error.account.country');
  refused({ country: '' }, 'country', 'error.account.country');
  refused({ country: undefined }, 'country', 'error.account.country');
  // Order of the checks: the IBAN first, then the name, and so on down the form.
  refused({ iban: 'x', name: '' }, 'iban', 'error.account.iban');
  refused({ name: '', town: '' }, 'name', 'error.account.name');
});

test('only the characters of the standard are accepted: Latin letters with their accents, no line break, no control character, no other script, no emoji', () => {
  for (const ok of ['Müller-Äbi AG', 'Rue de l\'Éclair', 'Zoë O\'Brien', 'Łódź', 'Šárka', 'Å', 'a & b', 'Fr. 5/10', '(x) [y] {z} #1 @ ~ ` ´ £', 'Ștefan Țuțu', 'ș ț', 'Fr. 5 €']) assert.notEqual(swissText(ok, 70), null, ok);
  for (const bad of ['Иван', '张伟', 'a\nb', 'a\tb', 'a\u0000b', 'a‮b', '\u{1f600}', 'a​b', '÷', '×', '', '   ', null, 5]) assert.equal(swissText(bad, 70), null, JSON.stringify(bad));
  assert.equal(swissText('Äb'.repeat(35), 70), 'Äb'.repeat(35));
  assert.equal(swissText('Äb'.repeat(36), 70), null, 'characters are counted, not bytes');
  assert.equal(swissText('é', 5), 'é', 'a composed letter is one character');
  refused({ name: 'Иван' }, 'name', 'error.account.name');
  refused({ street: 'Example\nStreet' }, 'street', 'error.account.street');
});

test('the bill has 31 lines of version 0200, coding 1, the creditor of type S, no ultimate creditor and no debtor, the amount and CHF, NON, the message and EPD', () => {
  const { account } = checkAccount(typed());
  const lines = buildQrBill({ account, amount: 1250, message: 'hushaut 2026-12' }).split('\n');
  assert.equal(lines.length, 31);
  assert.deepEqual(lines, [
    'SPC', '0200', '1', IBAN,
    'S', 'Luca Example', 'Example_Street', '1', '3000', 'Example_Town', 'CH',
    '', '', '', '', '', '', '',
    '12.50', 'CHF',
    '', '', '', '', '', '', '',
    'NON', '', 'hushaut 2026-12', 'EPD',
  ]);
  assert.ok(!buildQrBill({ account, amount: 5 }).includes('\r'));
  // Sums in Rappen, written with a point and two digits and no thousands sign.
  for (const [rappen, text] of [[1, '0.01'], [10, '0.10'], [100, '1.00'], [123456, '1234.56'], [99_999_999_999, '999999999.99']]) assert.equal(buildQrBill({ account, amount: rappen }).split('\n')[18], text);
  assert.equal(buildQrBill({ account: { ...account, number: '' }, amount: 5 }).split('\n')[7], '', 'no house number');
});

test('what the builder makes the parser reads back: the creditor, the IBAN, the amount and the message', () => {
  for (const [rappen, message, over] of [[1250, 'hushaut 2026-12', {}], [1, '', {}], [99_999_999_999, 'hushaut', { country: 'LI', iban: makeIban('LI', '08810', '7') }], [4570, 'x'.repeat(140), { number: '' }], [800, 'Müller', { name: 'Zoë Åberg', town: 'Örebro' }]]) {
    const { account } = checkAccount(typed(over));
    const payload = buildQrBill({ account, amount: rappen, message });
    const read = parseQrBill(payload);
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.equal(read.bill.iban, account.iban);
    assert.equal(read.bill.amount, rappen);
    assert.equal(read.bill.currency, 'CHF');
    assert.equal(read.bill.message, message);
    assert.equal(read.bill.referenceType, 'NON');
    assert.deepEqual(read.bill.creditor, { type: 'S', name: account.name, line1: account.street, line2: account.number, postalCode: account.postalCode, town: account.town, country: account.country });
  }
});

test('the payload goes through the code and back to the parser, as a scanner and the scan form would read it', () => {
  const { account } = checkAccount(typed({ name: 'Zoë Müller-Äbi', town: 'Örebro' }));
  const payload = buildQrBill({ account, amount: 98765, message: 'hushaut 2026-12' });
  const read = parseQrBill(decodeQr(encodeQr(payload).modules).text);
  assert.equal(read.ok, true);
  assert.equal(read.bill.creditor.name, 'Zoë Müller-Äbi');
  assert.equal(read.bill.amount, 98765);
  assert.equal(read.bill.iban, IBAN);
});

test('every field at its limit still parses, so builder and parser cannot drift apart', () => {
  const { account } = checkAccount(typed({ name: 'a'.repeat(LIMITS.name), street: 'b'.repeat(LIMITS.street), number: 'c'.repeat(LIMITS.number), postal_code: 'd'.repeat(LIMITS.postalCode), town: 'e'.repeat(LIMITS.town) }));
  const read = parseQrBill(buildQrBill({ account, amount: 100, message: 'm'.repeat(LIMITS.message) }));
  assert.equal(read.ok, true);
  assert.equal(read.bill.message.length, LIMITS.message);
});

test('the builder refuses what the standard does not allow, which is a bug of the caller', () => {
  const { account } = checkAccount(typed());
  for (const amount of [0, -1, 1.5, '12', NaN, 100_000_000_000, undefined]) assert.throws(() => buildQrBill({ account, amount }), RangeError, String(amount));
  assert.throws(() => buildQrBill({ account, amount: 100, message: 'm'.repeat(141) }), RangeError);
  assert.throws(() => buildQrBill({ account, amount: 100, message: 'Иван' }), RangeError);
  assert.throws(() => buildQrBill({ account: { ...account, iban: makeQrIban() }, amount: 100 }), RangeError, 'a QR-IBAN has no bill without a reference');
  assert.throws(() => buildQrBill({ account: { ...account, town: '' }, amount: 100 }), RangeError);
  assert.equal(buildQrBill({ account, amount: 100, message: '  hushaut \n 2026-12 ' }).split('\n')[29], 'hushaut 2026-12', 'white space in a message is one space');
});

test('the curly apostrophe and the dashes of a phone keyboard are taken as the plain signs, and any other sign outside the standard is still refused', () => {
  const result = checkAccount(typed({ name: 'Luca O\u2019Example\u2013Test', street: 'Example\u2019s \u2014 Street' }));
  assert.equal(result.ok, true);
  assert.equal(result.account.name, "Luca O'Example-Test");
  assert.equal(result.account.street, "Example's - Street");
  assert.equal(swissText('\u2018x\u2019', 10), "'x'");
  for (const sign of ['\u201c', '\u2026', '\u00d7', '\u0300']) refused({ name: `Luca ${sign}` }, 'name', 'error.account.name');
});
