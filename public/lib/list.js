// What the shopping list page and the server both work out: the purpose of
// the expense that books a shopping trip. It runs in the browser and on the
// server, so the page that is rendered and the link that the script updates
// after a tap say the same thing. No Node and no DOM names in here.

/** The longest purpose the expense form takes (the same number as `PURPOSE_MAX` in qrbill.js, which this file does not import, so that each runs alone). */
export const LIST_PURPOSE_MAX = 80;

const LIST_ELLIPSIS = '\u2026';

/**
 * What two texts are compared by: Unicode-normalised and case-folded, so that
 * "\u00c4pfel" and "\u00e4pfel" are one thing. The store (a thing is listed
 * once), the suggestions and the purpose of a trip all use this one function.
 * Upper-casing first folds letters that only the upper case joins ("\u00df").
 */
export function textKey(text) {
  return String(text).normalize('NFC').toUpperCase().toLowerCase();
}

/**
 * One line for a trip from the texts of the checked items: the distinct texts
 * (without regard to case) in the order given, joined by ", ". A line longer
 * than `LIST_PURPOSE_MAX` characters is cut at the end of the last item that fits
 * whole and closed with an ellipsis, or, when even the first item is too long,
 * cut inside it. An empty list gives an empty line.
 */
export function purposeOf(texts) {
  const seen = new Set();
  const names = [];
  for (const text of texts) {
    const name = String(text).trim();
    const key = textKey(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  const whole = names.join(', ');
  if ([...whole].length <= LIST_PURPOSE_MAX) return whole;
  let line = '';
  for (const name of names) {
    const next = line ? `${line}, ${name}` : name;
    if ([...next].length + 1 > LIST_PURPOSE_MAX) break;
    line = next;
  }
  if (!line) line = [...names[0]].slice(0, LIST_PURPOSE_MAX - 1).join('');
  return `${line}${LIST_ELLIPSIS}`;
}

/**
 * The address of the new-expense form for a shopping trip, without the
 * household prefix: the purpose and the category groceries, which the form
 * takes from the query. An empty purpose leaves the field to the person.
 * `ids` are the checked items the trip finishes (`?finish=3.5.9`): the form
 * sends them with the expense, and the server takes exactly those off the list
 * in the transaction that saves it. None leaves the list alone.
 */
export function expenseHref(purpose, ids = []) {
  const finish = ids.length > 0 ? `&finish=${ids.join('.')}` : '';
  return `/expenses/new?${purpose ? `purpose=${encodeURIComponent(purpose)}&` : ''}category=groceries${finish}`;
}
