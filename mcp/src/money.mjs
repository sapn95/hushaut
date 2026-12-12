// Amounts. The app counts whole Rappen in an integer; a person and a model
// speak decimal francs. The two are converted here with integer arithmetic
// only, so no float ever touches a booking.

/** The largest amount of one booking, as the app has it: CHF 100'000.00 in Rappen. */
export const MAX_RAPPEN = 10_000_000;

/**
 * `12.5`, `"12.50"` or `"12"` to whole Rappen, or null when it is not an
 * amount above zero with at most two decimal places and at most 100000.00.
 * A number is accepted only when its shortest decimal text has at most two
 * places, so 0.1 + 0.2 style values are refused instead of rounded.
 */
export function toRappen(value) {
  let text;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return null;
  }
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const rappen = Number(m[1]) * 100 + Number(((m[2] ?? '') + '00').slice(0, 2));
  return rappen >= 1 && rappen <= MAX_RAPPEN ? rappen : null;
}

/** Whole Rappen to a decimal text with two places and a sign when negative: `-12.50`. */
export function rappenText(rappen) {
  if (!Number.isSafeInteger(rappen)) throw new RangeError('an amount is a whole number of Rappen');
  const abs = Math.abs(rappen);
  return `${rappen < 0 ? '-' : ''}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
