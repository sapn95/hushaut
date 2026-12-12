// Made-up IBANs for the tests of the QR bill. Each one is worked out here from
// a bank number and an account number of zeros and a few digits, with real
// check digits (ISO 7064 mod 97-10), so no IBAN sits in a file as a constant
// and none belongs to a person. The bank number 00762 is no QR-IBAN range;
// 30000 to 31999 is.

/** The mod 97 of a string of digits and letters (A is 10), folded in one at a time. */
export function mod97(text) {
  let rest = 0;
  for (const char of text) {
    const value = char >= 'A' ? char.charCodeAt(0) - 55 : Number(char);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest;
}

/**
 * An IBAN of `country` (CH or LI) for the bank number `bank` (five digits) and
 * the account number `account`, filled with zeros in front to twelve places.
 */
export function makeIban(country = 'CH', bank = '00762', account = '1') {
  const bban = bank + String(account).padStart(12, '0');
  const check = String(98 - mod97(`${bban}${country}00`)).padStart(2, '0');
  return `${country}${check}${bban}`;
}

/** A QR-IBAN: the same, with a bank number in the range that marks one. */
export const makeQrIban = (country = 'CH', account = '1') => makeIban(country, '30123', account);
