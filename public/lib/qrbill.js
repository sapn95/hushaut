// What the "new expense" form takes from a paper or a phone: the payload of a
// Swiss QR-bill (the Swiss Payment Standard, "SPC", version 02xx) and the
// text another app shares to hushaut. Both only produce values for a form
// that a person still looks at and saves. This file runs unchanged in the
// browser and in the tests, so it has no DOM, no Node API and no network, and
// it never evaluates or inserts what it reads: the payload is data, and the
// callers set it with textContent.
import { MAX_AMOUNT, formatAmount, parseAmount } from './money.js';

/** The longest purpose the form takes. The field has the same maxlength. */
export const PURPOSE_MAX = 80;

/** The payload of a QR-bill is at most 997 characters; a longer text is not one. */
const PAYLOAD_MAX = 1000;

/** The first and the last line count of a payload: 31 fixed lines, then billing information and up to two alternative procedures. */
const LINES_MIN = 31;
const LINES_MAX = 34;

/**
 * The longest each part of a payee address may be (the Swiss Payment Standard,
 * structured address "S"). The parser and the builder both read this table,
 * so what one makes the other accepts.
 */
export const LIMITS = Object.freeze({ name: 70, street: 70, number: 16, postalCode: 16, town: 35, message: 140 });
const TEXT_MAX = LIMITS.name;
const IBAN = /^(?:CH|LI)[0-9]{2}[0-9A-Z]{17}$/;
const ANY_IBAN = /^[A-Z]{2}[0-9]{2}[0-9A-Z]{11,30}$/;
// Up to nine digits before the point and at most two after it: 999999999.99 is the largest the standard allows.
const AMOUNT = /^(0|[1-9][0-9]{0,8})(?:\.([0-9]{1,2}))?$/;
/**
 * Whether a line holds a control character or a bidirectional override. A
 * payload with one is not text a bill is made of, and the store refuses the
 * same characters in a purpose, so letting one through would fill a form that
 * can never be saved and would show the creditor's name reversed.
 */
const hasControl = line => /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(line);
/** Swiss QR-IBANs carry an institution number from 30000 to 31999 in positions 5 to 9. */
export const isQrIban = iban => Number(iban.slice(4, 9)) >= 30000 && Number(iban.slice(4, 9)) <= 31999;

/**
 * Whether an IBAN's check digits are right (ISO 7064 mod 97-10). The digits
 * are folded in one at a time, so no number outgrows a float.
 */
export function ibanChecksumOk(iban) {
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const char of moved) {
    const value = char >= 'A' ? char.charCodeAt(0) - 55 : Number(char);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest === 1;
}

const fail = reason => ({ ok: false, reason });

/** The address block of the creditor, lines 5 to 11, or the reason it is refused. */
function creditorOf(lines) {
  const [type, name, line1, line2, postalCode, town, country] = lines;
  if (!name.trim() || name.length > TEXT_MAX || !/^[A-Z]{2}$/.test(country)) return null;
  if ([line1, line2, postalCode, town].some(part => part.length > TEXT_MAX)) return null;
  // The structured address has a town, the combined one puts postal code and town on its second line and leaves the two fields empty.
  if (type === 'S' && town && postalCode) return { type, name, line1, line2, postalCode, town, country };
  if (type === 'K' && line2 && !postalCode && !town) return { type, name, line1, line2, postalCode, town, country };
  return null;
}

const MOD10_CARRY = [0, 9, 4, 6, 8, 2, 7, 1, 3, 5];

/** Whether the last digit of a QR reference is the recursive modulo 10 check digit of the digits before it. */
function qrrChecksumOk(reference) {
  let carry = 0;
  for (const char of reference.slice(0, -1)) carry = MOD10_CARRY[(carry + Number(char)) % 10];
  return (10 - carry) % 10 === Number(reference.at(-1));
}

/** Whether the reference fits its type: 27 digits with a right check digit (QRR), an ISO 11649 creditor reference (SCOR), or none (NON). */
function referenceFits(type, reference) {
  if (type === 'QRR') return /^[0-9]{27}$/.test(reference) && qrrChecksumOk(reference);
  // The check digits are the same mod 97 rule as an IBAN's, so a mistyped creditor reference is refused too.
  if (type === 'SCOR') return /^RF[0-9]{2}[0-9A-Z]{1,21}$/.test(reference) && ibanChecksumOk(reference);
  return type === 'NON' && reference === '';
}

/**
 * Reads the text of a QR code as a Swiss QR-bill. Returns `{ ok: true, bill }`
 * or `{ ok: false, reason }`; the reason is one of `header`, `lines`, `iban`,
 * `country`, `creditor`, `amount`, `currency`, `reference`, which the page has
 * a sentence for. Lines are separated by LF or CRLF. The checks are the ones
 * the standard makes cheap: the header, the number of lines, the check digits
 * of the IBAN and its country, the shape of the amount, the currency, the
 * address and the reference. Nothing else is accepted as a bill.
 *
 * The amount is whole Rappen (or null when the bill leaves it open). The
 * debtor, the billing information and the alternative procedures are not
 * read: nothing of them goes into the form.
 */
export function parseQrBill(payload) {
  if (typeof payload !== 'string' || payload.length > PAYLOAD_MAX) return fail('header');
  const lines = payload.split(/\r\n|\n/);
  // A closing line break after the last line is not another line.
  if (lines.length > LINES_MAX && lines.at(-1) === '') lines.pop();
  if (lines[0] !== 'SPC' || !/^02[0-9]{2}$/.test(lines[1] ?? '') || lines[2] !== '1') return fail('header');
  if (lines.length < LINES_MIN || lines.length > LINES_MAX || lines[30] !== 'EPD') return fail('lines');
  if (lines.some(hasControl)) return fail('lines');

  const iban = lines[3];
  if (!IBAN.test(iban)) return fail(ANY_IBAN.test(iban) ? 'country' : 'iban');
  if (!ibanChecksumOk(iban)) return fail('iban');

  const creditor = creditorOf(lines.slice(4, 11));
  // The ultimate creditor is reserved: seven empty lines, nothing else.
  if (!creditor || lines.slice(11, 18).some(line => line !== '')) return fail('creditor');

  const amountText = lines[18];
  let amount = null;
  if (amountText !== '') {
    const match = AMOUNT.exec(amountText);
    if (!match) return fail('amount');
    amount = Number(match[1]) * 100 + Number(((match[2] ?? '') + '00').slice(0, 2));
  }
  const currency = lines[19];
  if (currency !== 'CHF' && currency !== 'EUR') return fail('currency');

  const referenceType = lines[27];
  const reference = lines[28];
  if (!referenceFits(referenceType, reference)) return fail('reference');
  // A QR-IBAN goes with a QR reference and only with it; an ordinary IBAN never does.
  if (isQrIban(iban) !== (referenceType === 'QRR')) return fail('reference');
  const message = lines[29];
  if (message.length > LIMITS.message) return fail('lines');

  return { ok: true, bill: { iban, creditor, amount, currency, referenceType, reference, message } };
}

/**
 * Text cut to `max` characters without splitting a character that takes two
 * code units. The form field counts UTF-16 units and the server counts
 * characters, so the cut keeps within both: what fits one fits the other.
 */
function clip(text, max) {
  const chars = [...text];
  if (chars.length <= max && text.length <= max) return text;
  let kept = '';
  for (const char of chars) {
    if ([...kept].length >= max || kept.length + char.length > max) break;
    kept += char;
  }
  return kept.trimEnd();
}

/** One line of plain text: runs of white space are one space, and the ends are trimmed. */
const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * What a bill puts into the form. `today` is the day the form already offers.
 * The amount is filled only for CHF: a euro amount would be booked as francs,
 * and the form has no currency. The `note` says why the amount stays empty
 * (`eur`, `open`, `large`) and is null when it is filled. The purpose is the
 * creditor, then the message of the bill when there is one, and fits the field.
 */
export function formFill(bill, { today }) {
  let amount = '';
  let note = null;
  if (bill.currency !== 'CHF') note = 'eur';
  else if (bill.amount === null || bill.amount === 0) note = 'open';
  else if (bill.amount > MAX_AMOUNT) note = 'large';
  else amount = formatAmount(bill.amount);
  const message = oneLine(bill.message);
  const purpose = clip(oneLine(bill.creditor.name) + (message ? `, ${message}` : ''), PURPOSE_MAX);
  return { amount, purpose, day: today, note };
}

/** An IBAN in groups of four, as it is printed on paper. */
export const groupIban = iban => iban.replace(/(.{4})(?=.)/g, '$1 ');

/** A reference as it is printed: a QR reference in fives from the right after two digits, a creditor reference in fours. */
export function groupReference(type, reference) {
  if (type === 'QRR') return reference.replace(/^(.{2})(.{25})$/, '$1 $2').replace(/(\d{5})(?=\d)/g, '$1 ').trim();
  if (type === 'SCOR') return reference.replace(/(.{4})(?=.)/g, '$1 ');
  return '';
}

// A currency word and a number next to it: "CHF 45.90", "Fr. 45", "45.90 CHF". The number is read by the form's own parser, so a text that can mean two sums ("CHF 1.234") has no amount.
const BEFORE = /(?<![A-Za-z])(?:CHF|SFr\.?|Fr\.)\s?([0-9][0-9'’.,]*)/gi;
const DATE = /^[0-9]{1,2}[.,][0-9]{1,2}[.,][0-9]{2,4}$/;
const AFTER = /(?<![0-9A-Za-z.,'’])([0-9][0-9'’.,]*)\s?(?:CHF|SFr\.?|Fr\.?)(?![A-Za-z])/gi;

/**
 * The one amount that a shared text clearly names, in Rappen, or null. Null
 * for no match, for a match that cannot be read for certain, and for two
 * different sums: a guess would end up as a booking if nobody looks.
 */
export function amountInText(text) {
  const found = new Set();
  for (const pattern of [BEFORE, AFTER]) {
    for (const match of String(text ?? '').matchAll(pattern)) {
      // A full stop or comma at the end belongs to the sentence.
      const number = match[1].replace(/[.,]+$/, '');
      // A date next to the currency word ("01.12.2026 CHF") is not an amount, and must not hide a clear one elsewhere in the text.
      if (DATE.test(number)) continue;
      const rappen = parseAmount(number);
      if (rappen === null) return null;
      found.add(rappen);
    }
  }
  const [only, ...more] = found;
  return more.length === 0 && only > 0 ? only : null;
}

/**
 * A purpose from what was shared: the title, else the first line of the text
 * unless that is only a link. Empty when there is nothing fit to show.
 */
export function sharedPurpose({ title, text }) {
  const head = oneLine(title);
  if (head) return clip(head, PURPOSE_MAX);
  const first = String(text ?? '').split(/\r\n|\n|\r/).map(oneLine).find(Boolean) ?? '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(first) ? '' : clip(first, PURPOSE_MAX);
}

// What a payee account is made of, and the bill that pays it.

/**
 * The characters the standard allows in a text field: the printable ASCII
 * range, the letters of the Latin-1 block (not the signs for multiply and
 * divide), the pound sign and the acute accent, Latin Extended-A, the Romanian
 * letters with a comma below (Ș ș Ț ț) and the euro sign. The extras rest on
 * the reviewer's citation of section 4.1.1 of the SIX implementation
 * guidelines, and were not checked against its text. A line
 * with anything else, a control character or a line break is refused rather
 * than changed, because a name on a payment must be the name on the account.
 * The one change made first is for the smart punctuation of a phone keyboard,
 * see `TYPOGRAPHIC`: the same sign, in another shape.
 */
const SWISS_CHARS = /^[ -~£´À-ÖØ-öø-ÿĀ-ſȘșȚț€]+$/;

/** The curly apostrophe and the quotes, and the en and em dash, which a phone keyboard types for ' and -. They are the same signs as the plain ones the standard has. */
const TYPOGRAPHIC = [[/[\u2018\u2019]/g, "'"], [/[\u2013\u2014]/g, '-']];

/**
 * One line of the account the way a person typed it: normalised, trimmed, 1
 * to `max` characters, only characters the standard allows. Returns the text
 * or null.
 */
export function swissText(value, max) {
  let text = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  for (const [from, to] of TYPOGRAPHIC) text = text.replace(from, to);
  if (!text || [...text].length > max || !SWISS_CHARS.test(text)) return null;
  return text;
}

/** The countries of an address and of an IBAN this bill accepts. */
export const ACCOUNT_COUNTRIES = Object.freeze(['CH', 'LI']);

/**
 * Checks the payee details a member typed. Returns `{ ok: true, account }`
 * with the IBAN without spaces and every text cleaned, or `{ ok: false, field,
 * key }` for the first fault, `key` being the text of the refusal:
 * `error.account.iban` (not an IBAN, wrong check digits), `.iban_country`
 * (neither CH nor LI), `.iban_qr` (a QR-IBAN, which needs a QR reference that
 * this bill does not carry), `.name`, `.street`, `.number`, `.postal_code`,
 * `.town` and `.country`. The house number may be empty.
 */
export function checkAccount(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {};
  const fail2 = (field, key) => ({ ok: false, field, key });
  const iban = typeof input.iban === 'string' ? input.iban.replace(/\s+/g, '').toUpperCase() : '';
  if (!ANY_IBAN.test(iban) || !ibanChecksumOk(iban)) return fail2('iban', 'error.account.iban');
  if (!IBAN.test(iban)) return fail2('iban', 'error.account.iban_country');
  if (isQrIban(iban)) return fail2('iban', 'error.account.iban_qr');
  const name = swissText(input.name, LIMITS.name);
  if (!name) return fail2('name', 'error.account.name');
  const street = swissText(input.street, LIMITS.street);
  if (!street) return fail2('street', 'error.account.street');
  const empty = input.number === undefined || input.number === null || (typeof input.number === 'string' && input.number.trim() === '');
  const number = empty ? '' : swissText(input.number, LIMITS.number);
  if (number === null) return fail2('number', 'error.account.number');
  const postalCode = swissText(input.postal_code, LIMITS.postalCode);
  if (!postalCode) return fail2('postal_code', 'error.account.postal_code');
  const town = swissText(input.town, LIMITS.town);
  if (!town) return fail2('town', 'error.account.town');
  const country = typeof input.country === 'string' ? input.country.trim().toUpperCase() : '';
  if (!ACCOUNT_COUNTRIES.includes(country)) return fail2('country', 'error.account.country');
  return { ok: true, account: { iban, name, street, number, postalCode, town, country } };
}

/** An amount in Rappen as the payload writes it: francs, a point, two digits, no thousands sign. */
const payloadAmount = rappen => `${Math.floor(rappen / 100)}.${String(rappen % 100).padStart(2, '0')}`;

/**
 * The text of a Swiss QR code for one payment (version 0200, coding type 1):
 * the creditor from `account` (what `checkAccount` returned), no ultimate
 * creditor, `amount` in whole Rappen (at least 1), currency CHF, no debtor,
 * reference type NON and `message` as the unstructured message, trailer EPD.
 * Throws a RangeError for a value the standard does not allow, which is a bug
 * of the caller: the account was checked when it was stored.
 */
export function buildQrBill({ account, amount, message = '' }) {
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 99_999_999_999) throw new RangeError('amount is not a payable sum');
  const text = oneLine(message);
  if (text !== '' && swissText(text, LIMITS.message) === null) throw new RangeError('message is not fit for a bill');
  const checked = checkAccount({ ...account, postal_code: account.postalCode });
  if (!checked.ok) throw new RangeError(`account is not fit for a bill: ${checked.field}`);
  const { iban, name, street, number, postalCode, town, country } = checked.account;
  return [
    'SPC', '0200', '1', iban,
    'S', name, street, number, postalCode, town, country,
    '', '', '', '', '', '', '',
    payloadAmount(amount), 'CHF',
    '', '', '', '', '', '', '',
    'NON', '', text, 'EPD',
  ].join('\n');
}
