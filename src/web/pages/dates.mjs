// Dates as the pages show them, always in the household's time zone and the
// person's language. One helper, so a row in a list and a header on a page
// never disagree about how a day is written.

/** The locale each UI language is formatted in. */
const LOCALES = { de: 'de-CH', en: 'en-GB' };

const locale = language => LOCALES[language] ?? LOCALES.de;

/** The parts of `date` as an object by type, formatted with `options`. */
function parts(date, language, timeZone, options) {
  const found = {};
  for (const { type, value } of new Intl.DateTimeFormat(locale(language), { timeZone, ...options }).formatToParts(date)) found[type] = value;
  return found;
}

/** A weekday abbreviation without the full stop German puts after it: `Fr`, not `Fr.`. */
const weekday = value => value.replace(/\.$/, '');

/**
 * `date` for a place in the app, in `timeZone`.
 *
 * - `row`: `Fr 4.12.` and `Fri 4 Dec`, for a line in a list.
 * - `full`: a row with the year, `Fr 4.12.2026` and `Fri 4 Dec 2026`.
 * - `rowTime`: a row and the time of day, `Fr 4.12., 18:45` and `Fri 4 Dec, 18:45`.
 * - `header`: `Freitag, 4. Dezember` and `Friday, 4 December`, for the top of a page.
 * - `month`: `Dezember 2026` and `December 2026`.
 * - `monthShort`: `Dez. 2026` and `Dec 2026`, for the head of a receipt.
 */
export function formatDate(date, language, timeZone, form = 'row') {
  const de = language !== 'en';
  switch (form) {
    case 'row':
    case 'full':
    case 'rowTime': {
      const p = parts(date, language, timeZone, { weekday: 'short', day: 'numeric', month: de ? 'numeric' : 'short', ...(form === 'full' ? { year: 'numeric' } : {}) });
      const day = de ? `${weekday(p.weekday)} ${p.day}.${p.month}.${form === 'full' ? p.year : ''}` : `${p.weekday} ${p.day} ${p.month}${form === 'full' ? ` ${p.year}` : ''}`;
      if (form !== 'rowTime') return day;
      const time = parts(date, language, timeZone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      return `${day}, ${time.hour}:${time.minute}`;
    }
    case 'header': {
      const p = parts(date, language, timeZone, { weekday: 'long', day: 'numeric', month: 'long' });
      return de ? `${p.weekday}, ${p.day}. ${p.month}` : `${p.weekday}, ${p.day} ${p.month}`;
    }
    case 'month': {
      const p = parts(date, language, timeZone, { month: 'long', year: 'numeric' });
      return `${p.month} ${p.year}`;
    }
    case 'monthShort': {
      const p = parts(date, language, timeZone, { month: 'short', year: 'numeric' });
      return `${p.month} ${p.year}`;
    }
    default:
      throw new Error(`unknown date form ${String(form)}`);
  }
}
