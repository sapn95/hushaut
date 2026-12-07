import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PURPOSE_MAX, amountInText, formFill, groupIban, groupReference, ibanChecksumOk, parseQrBill, sharedPurpose } from '../public/lib/qrbill.js';

// The sample accounts of the Swiss QR-bill guidelines: published, and nobody's. Every other name is made up.
const QR_IBAN = 'CH4431999123000889012';
const IBAN = 'CH5800791123000889012';
const QRR = '210000000003139471430009017';

/** The 31 fixed lines of a payload, with `over` replacing lines by index, and `extra` appended. */
function lines(over = {}, extra = []) {
  const base = [
    'SPC', '0200', '1', QR_IBAN,
    'S', 'Example_Muster AG', 'Example_Strasse', '7', '3000', 'Bern', 'CH',
    '', '', '', '', '', '', '',
    '1949.75', 'CHF',
    'S', 'Luca Example', 'Example_Weg', '1', '3000', 'Bern', 'CH',
    'QRR', QRR, 'Rechnung 4711', 'EPD',
  ];
  for (const [index, value] of Object.entries(over)) base[Number(index)] = value;
  return [...base, ...extra];
}
const payload = (over, extra, glue = '\n') => lines(over, extra).join(glue);
const reason = text => {
  const result = parseQrBill(text);
  assert.equal(result.ok, false, 'is refused');
  return result.reason;
};

test('the sample IBANs have right check digits, and a changed digit has not', () => {
  assert.ok(ibanChecksumOk(QR_IBAN) && ibanChecksumOk(IBAN));
  assert.equal(ibanChecksumOk(IBAN.replace(/2$/, '3')), false);
  assert.equal(ibanChecksumOk(IBAN.replace(/12$/, '21')), false, 'two digits swapped');
});

test('a QR-bill is read: the account, the payee, the amount in Rappen, the currency, the reference and the message', () => {
  const result = parseQrBill(payload());
  assert.equal(result.ok, true);
  assert.deepEqual(result.bill, {
    iban: QR_IBAN,
    creditor: { type: 'S', name: 'Example_Muster AG', line1: 'Example_Strasse', line2: '7', postalCode: '3000', town: 'Bern', country: 'CH' },
    amount: 194975, currency: 'CHF', referenceType: 'QRR', reference: QRR, message: 'Rechnung 4711',
  });
});

test('LF and CRLF both separate the lines, a closing line break is no line, and billing information and alternative procedures are allowed', () => {
  const lf = parseQrBill(payload());
  assert.deepEqual(parseQrBill(payload({}, [], '\r\n')), lf);
  assert.deepEqual(parseQrBill(`${payload()}\n`), lf);
  assert.equal(parseQrBill(payload({}, ['//S1/10/10201409'])).ok, true);
  assert.equal(parseQrBill(payload({}, ['', 'Name AV1: UV;UltraPay005;12345', 'Name AV2: XY;XYService;54321'])).ok, true);
  assert.equal(parseQrBill(`${payload({}, ['', 'a', 'b'])}\nc\n`).ok, false, 'a fifth line past the trailer stays too many');
  assert.equal(reason(payload({}, ['', 'a', 'b', 'c'])), 'lines');
});

test('the amount: empty means open, at most two decimals, at most 999999999.99, nothing else', () => {
  assert.equal(parseQrBill(payload({ 18: '' })).bill.amount, null);
  for (const [text, rappen] of [['0.00', 0], ['0.5', 50], ['45', 4500], ['45.9', 4590], ['999999999.99', 99999999999], ['12.05', 1205]]) {
    assert.equal(parseQrBill(payload({ 18: text })).bill.amount, rappen, text);
  }
  for (const text of ['1000000000.00', '45.999', '-5', '+5', '1,5', '1 000.00', '045.00', '.5', '5.', '1e3', ' 5', 'CHF 5']) assert.equal(reason(payload({ 18: text })), 'amount', JSON.stringify(text));
});

test('the currency is CHF or EUR', () => {
  assert.equal(parseQrBill(payload({ 19: 'EUR' })).bill.currency, 'EUR');
  for (const text of ['', 'USD', 'chf', 'CHF ']) assert.equal(reason(payload({ 19: text })), 'currency', JSON.stringify(text));
});

test('the header: SPC, a 02xx version and coding 1, else it is not a bill', () => {
  for (const [index, value] of [[0, 'spc'], [0, 'XYZ'], [1, '0100'], [1, '0300'], [1, '200'], [1, ''], [2, '0'], [2, '2']]) assert.equal(reason(payload({ [index]: value })), 'header', `${index}=${value}`);
  assert.equal(parseQrBill(payload({ 1: '0201' })).ok, true, 'a later 02xx version still reads');
  for (const text of ['', 'https://example.com', 'SPC', 42, null, undefined, {}]) assert.equal(reason(text), 'header', String(text));
  assert.equal(reason(`SPC\n0200\n1\n${'x'.repeat(2000)}`), 'header', 'longer than any payload');
});

test('the line count and the trailer: fewer than 31 lines, more than 34, and a wrong trailer are refused', () => {
  assert.equal(reason(lines().slice(0, 30).join('\n')), 'lines');
  assert.equal(reason(payload({ 30: 'EPX' })), 'lines');
  assert.equal(reason(payload({ 29: 'a'.repeat(141) })), 'lines');
  assert.equal(reason(payload({ 29: 'tab\there' })), 'lines', 'a control character');
  assert.equal(reason(payload({ 29: 'lone\rreturn' })), 'lines');
});

test('the IBAN: Swiss or Liechtenstein with right check digits; another country and a bad checksum have their own reason', () => {
  assert.equal(parseQrBill(payload({ 3: IBAN, 27: 'NON', 28: '' })).ok, true);
  assert.equal(parseQrBill(payload({ 3: 'LI21088100002324013AA', 25: 'LI', 10: 'LI', 27: 'NON', 28: '' })).ok, true, 'Liechtenstein, the sample of its own IBAN registry');
  assert.equal(reason(payload({ 3: 'CH4431999123000889013' })), 'iban');
  assert.equal(reason(payload({ 3: QR_IBAN.replace(/(.{4})(?=.)/g, '$1 ') })), 'iban', 'spaces are not part of the payload');
  assert.equal(reason(payload({ 3: 'ch4431999123000889012' })), 'iban');
  assert.equal(reason(payload({ 3: '' })), 'iban');
  assert.equal(reason(payload({ 3: 'DE89370400440532013000' })), 'country');
  assert.equal(reason(payload({ 3: 'GB82WEST12345698765432' })), 'country');
});

test('the payee: a structured or a combined address, a name, a country; the ultimate creditor stays empty', () => {
  const combined = parseQrBill(payload({ 4: 'K', 6: 'Example_Strasse 7', 7: '3000 Bern', 8: '', 9: '' }));
  assert.equal(combined.ok, true);
  assert.equal(combined.bill.creditor.line2, '3000 Bern');
  for (const over of [
    { 4: 'X' }, { 4: '' }, { 5: '' }, { 5: 'x'.repeat(71) }, { 9: '' }, { 10: '' }, { 10: 'ch' }, { 10: 'CHE' },
    { 4: 'K', 7: '', 8: '', 9: '' }, { 4: 'K', 7: '3000 Bern' }, { 4: 'K', 7: '3000 Bern', 8: '3000', 9: '' },
    { 11: 'Someone' }, { 17: 'x' },
  ]) assert.equal(reason(payload(over)), 'creditor', JSON.stringify(over));
});

test('the reference fits its type: 27 digits, an RF creditor reference, or none', () => {
  assert.equal(parseQrBill(payload({ 27: 'SCOR', 28: 'RF18539007547034', 3: IBAN })).bill.referenceType, 'SCOR');
  assert.equal(reason(payload({ 27: 'SCOR', 28: 'RF99539007547034', 3: IBAN })), 'reference', 'bad check digits');
  assert.equal(parseQrBill(payload({ 27: 'NON', 28: '', 3: IBAN })).bill.reference, '');
  for (const over of [{ 28: '123' }, { 28: `${QRR}0` }, { 28: `${QRR.slice(0, 26)}8` }, { 28: 'x'.repeat(27) }, { 27: 'SCOR', 28: '123456' }, { 27: 'SCOR', 28: 'RF18' }, { 27: 'NON', 28: 'RF18539007547034' }, { 27: 'XXX' }, { 27: '' }]) {
    assert.equal(reason(payload(over)), 'reference', JSON.stringify(over));
  }
});

test('a QR-IBAN needs a QR reference and an ordinary IBAN never has one', () => {
  assert.equal(reason(payload({ 27: 'NON', 28: '' })), 'reference', 'QR-IBAN without a QR reference');
  assert.equal(reason(payload({ 3: IBAN })), 'reference', 'ordinary IBAN with a QR reference');
});

test('a structured address needs a postal code, and a name needs a letter, not only white space', () => {
  assert.equal(reason(payload({ 8: '' })), 'creditor');
  assert.equal(reason(payload({ 5: '   ' })), 'creditor');
});

test('a bidirectional override or another control character is refused in any line', () => {
  for (const mark of ['\u202e', '\u202a', '\u2066', '\u2069', '\u0085']) {
    assert.equal(reason(payload({ 5: `Example_a${mark}b` })), 'lines', 'name');
    assert.equal(reason(payload({ 29: `Rechnung${mark}` })), 'lines', 'message');
  }
});

test('the form: the amount only in francs, the purpose from payee and message, the day as given, and a note when the amount stays empty', () => {
  const bill = parseQrBill(payload()).bill;
  assert.deepEqual(formFill(bill, { today: '2026-12-07' }), { amount: '1\'949.75', purpose: 'Example_Muster AG, Rechnung 4711', day: '2026-12-07', note: null });
  assert.deepEqual(formFill({ ...bill, currency: 'EUR' }, { today: 'd' }), { amount: '', purpose: 'Example_Muster AG, Rechnung 4711', day: 'd', note: 'eur' });
  assert.equal(formFill({ ...bill, amount: null }, { today: 'd' }).note, 'open');
  assert.equal(formFill({ ...bill, amount: 0 }, { today: 'd' }).note, 'open');
  assert.deepEqual([formFill({ ...bill, amount: 10_000_000 }, { today: 'd' }).amount, formFill({ ...bill, amount: 10_000_001 }, { today: 'd' })], ['100\'000.00', { amount: '', purpose: 'Example_Muster AG, Rechnung 4711', day: 'd', note: 'large' }]);
  assert.equal(formFill({ ...bill, message: '' }, { today: 'd' }).purpose, 'Example_Muster AG', 'no message, no comma');
  assert.equal(formFill({ ...bill, message: '  Rechnung \n 4711  ' }, { today: 'd' }).purpose, 'Example_Muster AG, Rechnung 4711', 'white space is one space');
});

test('the purpose fits the field and is not cut inside a character', () => {
  const bill = parseQrBill(payload()).bill;
  const astral = formFill({ ...bill, creditor: { ...bill.creditor, name: 'N'.repeat(70) }, message: '\u{1F600}'.repeat(20) }, { today: 'd' }).purpose;
  assert.ok(astral.length <= PURPOSE_MAX, 'within the field\'s maxlength, which counts UTF-16 units');
  const long = formFill({ ...bill, message: 'x'.repeat(140) }, { today: 'd' }).purpose;
  assert.equal(long.length, PURPOSE_MAX);
  assert.ok(long.startsWith('Example_Muster AG, xxx'));
  const emoji = formFill({ ...bill, creditor: { ...bill.creditor, name: '\u{1F600}'.repeat(70) }, message: 'm'.repeat(40) }, { today: 'd' }).purpose;
  assert.equal(emoji.length, PURPOSE_MAX, 'cut at the field\'s 80 UTF-16 units, which is 40 of these characters');
  assert.doesNotMatch(emoji, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/, 'no lone surrogate');
  assert.equal(formFill({ ...bill, creditor: { ...bill.creditor, name: 'a'.repeat(60) }, message: ` ${' '.repeat(5)}b`.padEnd(30, 'b') }, { today: 'd' }).purpose.endsWith(' '), false, 'no trailing space after a cut');
});

test('the IBAN is grouped in fours and the reference as it is printed', () => {
  assert.equal(groupIban(QR_IBAN), QR_IBAN.replace(/(.{4})(?=.)/g, '$1 '));
  assert.equal(groupIban('CH58'), 'CH58');
  assert.equal(groupReference('QRR', QRR), '21 00000 00003 13947 14300 09017');
  assert.equal(groupReference('SCOR', 'RF18539007547034'), 'RF18 5390 0754 7034');
  assert.equal(groupReference('NON', ''), '');
});

test('a shared text names an amount only when it is clearly one', () => {
  for (const [text, rappen] of [
    ['CHF 45.90', 4590], ['Rechnung CHF 45.90.', 4590], ['chf 45,90', 4590], ['Total: CHF45.90', 4590], ['Fr. 45', 4500], ['45.90 CHF', 4590], ['Zahlen Sie CHF 1\'234.50 bis Freitag', 123450],
    ['CHF 45.90 und nochmals CHF 45.90', 4590], ['CHF 45.90 (45.90 CHF)', 4590], ['SFr. 12.-', 1200],
  ]) assert.equal(amountInText(text), rappen, text);
  for (const text of ['', 'kein Betrag', 'CHF 10 und CHF 20', 'CHF 1.234', 'CHF 100000.01', 'CHF 0.00', 'ABCHF 5', 'EUR 45.90', '45.90', 'CHF 12.345', null, undefined]) assert.equal(amountInText(text), null, String(text));
  assert.equal(amountInText('Rechnung 01.12.2026 CHF 45.90'), 4590, 'a date before the currency word');
  assert.equal(amountInText('12 Fr'), 1200, 'the unit after the number');
});

test('a shared purpose is the title, else the first line of the text unless it is a link', () => {
  assert.equal(sharedPurpose({ title: '  Example_Shop  Quittung ', text: 'x' }), 'Example_Shop Quittung');
  assert.equal(sharedPurpose({ title: '', text: '\n\n Example_Shop \nzweite Zeile' }), 'Example_Shop');
  assert.equal(sharedPurpose({ title: '', text: 'https://example.com/receipt/1' }), '');
  assert.equal(sharedPurpose({ title: '', text: 'ftp://example.com/x\nEx' }), '');
  assert.equal(sharedPurpose({ title: '', text: '' }), '');
  assert.equal(sharedPurpose({}), '');
  assert.equal(sharedPurpose({ title: 'y'.repeat(200) }).length, PURPOSE_MAX);
});
