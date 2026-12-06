// Money, as whole Rappen in an integer. This file runs unchanged in the
// browser and on the server, so it has no import, no DOM and no Node API. No
// float touches an amount: text is cut into digit groups and joined with
// integer arithmetic.

/** The largest amount of one booking: CHF 100'000.00, in Rappen. */
export const MAX_AMOUNT = 10_000_000;

// A lone group separator is not enough to know what a text means: "1.234" is
// 1234 francs in one country and a little over one franc in another. So a
// number that carries a dot or a comma as thousands separator must also carry
// decimals, and then the decimal mark must be the other one of the two.
// The apostrophe and the spaces (also the narrow ones a Swiss bank prints)
// only ever group thousands, so a number with them needs no decimals.
const WITH_GROUP_SPACE = /^([0-9]{1,3}(?:['\u2019 \u00a0\u202f\u2009][0-9]{3})+)(?:[.,]([0-9]{1,2}))?$/;
const WITH_GROUP_MARK = /^([0-9]{1,3})([.,])([0-9]{3})((?:\2[0-9]{3})*)([.,])([0-9]{1,2})$/;
const PLAIN = /^([0-9]+)(?:[.,]([0-9]{1,2}))?$/;

/**
 * Reads what a person typed into an amount field. Returns whole Rappen (0 or
 * more) or `null`. Whatever cannot be read for certain is `null`, so a typo is
 * never booked as another sum: an empty text, a sign, more than two decimals,
 * a grouped number without decimals that could mean two things, and anything
 * above MAX_AMOUNT.
 */
export function parseAmount(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  let whole;
  let cents;
  let m;
  if ((m = WITH_GROUP_SPACE.exec(t))) {
    whole = m[1].replace(/\D/g, '');
    cents = m[2];
  } else if ((m = WITH_GROUP_MARK.exec(t))) {
    // 1.234.567,89 is fine. 1,234,56 uses one mark for both jobs, and the
    // back reference in the pattern already refuses groups that mix the two.
    if (m[5] === m[2]) return null;
    whole = m[1] + m[3] + m[4].replace(/\D/g, '');
    cents = m[6];
  } else if ((m = PLAIN.exec(t))) {
    whole = m[1];
    cents = m[2];
  } else {
    return null;
  }
  // Ten digits cannot be below the limit; checking the length first keeps
  // parseInt away from numbers a float could no longer hold exactly.
  if (whole.replace(/^0+(?=\d)/, '').length > 9) return null;
  const rappen = parseInt(whole, 10) * 100 + parseInt(((cents ?? '') + '00').slice(0, 2), 10);
  return rappen > MAX_AMOUNT ? null : rappen;
}

/** Digits grouped by thousands with an apostrophe: 1234567 gives 1'234'567. */
function grouped(digits) {
  let out = '';
  for (let i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += "'";
    out += digits[i];
  }
  return out;
}

/** The text of a non-negative number of Rappen: 123455 gives 1'234.55. */
function plainAmount(rappen) {
  const francs = Math.trunc(rappen / 100);
  const cents = rappen % 100;
  return `${grouped(String(francs))}.${String(cents).padStart(2, '0')}`;
}

function checked(rappen) {
  // A fraction here is a bug in the caller, and showing a rounded sum would
  // hide it.
  if (!Number.isSafeInteger(rappen)) throw new RangeError('an amount is a whole number of Rappen');
  return rappen;
}

/** `1'234.50`, with `-` in front of a negative number. For inputs, CSV and JSON. */
export function formatAmount(rappen) {
  checked(rappen);
  return `${rappen < 0 ? '-' : ''}${plainAmount(Math.abs(rappen))}`;
}

/** `+22.90`, `U+2212 11.57` (the real minus sign, not a hyphen) or `0.00`. For showing an effect or a balance. */
export function formatSigned(rappen) {
  checked(rappen);
  if (rappen === 0) return '0.00';
  return `${rappen < 0 ? '\u2212' : '+'}${plainAmount(Math.abs(rappen))}`;
}
