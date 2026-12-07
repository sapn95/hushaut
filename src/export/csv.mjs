// The CSV files of the export, written as a pure function of the exporter's
// data, so the rules can be tested without a server. The rules are the
// build plan's (section 7):
//
// - UTF-8 with a byte order mark, `;` between cells, CRLF after every line.
// - Every text cell is quoted, with `"` written twice inside it.
// - A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage
//   return gets an apostrophe in front. A spreadsheet would run such a cell as
//   a formula, and the purpose of an expense is what another household member
//   typed.
// - Amount and date cells are written by the app, never typed by a person, so
//   they are not quoted and get no apostrophe: a negative amount has to stay
//   a number. An amount has no thousands mark, because a spreadsheet outside
//   Switzerland reads `1'234.56` as text and a column sum then skips it.
// - The category, the split mode and the way of paying are written as the
//   words the pages use, in the person's language (the `labels` say them).
import { formatAmount } from '../../public/lib/money.js';

const BOM = '﻿';
const SEPARATOR = ';';
const EOL = '\r\n';

/** What a spreadsheet reads as the start of a formula, once the cell is unquoted. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** An amount without a thousands mark, a day as `YYYY-MM-DD` or an id: nothing else may be written unquoted. */
const RAW_CELL = /^(?:-?[0-9]+\.[0-9]{2}|[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,15})$/;

/** A cell the app wrote itself (an amount, a day or an id), to be written as it is. */
export const raw = value => ({ raw: String(value) });

/** An amount as a cell holds it: `formatAmount` without its thousands apostrophes, so that a spreadsheet reads a number. */
const amountCell = rappen => raw(formatAmount(rappen).replaceAll("'", ''));

/** A text cell: guarded against a formula, quoted, with quotes doubled. */
export function textCell(value) {
  const text = String(value ?? '');
  const guarded = FORMULA_START.test(text) ? `'${text}` : text;
  return `"${guarded.replaceAll('"', '""')}"`;
}

function cell(value) {
  if (typeof value === 'string') return textCell(value);
  // A raw cell that is not a number or a day would be a text that escaped the quoting.
  if (value && typeof value.raw === 'string' && RAW_CELL.test(value.raw)) return value.raw;
  throw new TypeError('a CSV cell is a text or raw(number or day)');
}

/** The file for `rows`, each an array of text cells (strings) and raw cells. */
export function toCsv(rows) {
  return BOM + rows.map(row => row.map(cell).join(SEPARATOR) + EOL).join('');
}

/**
 * Reads a file this module wrote back into rows of strings. It undoes the
 * quoting and nothing else: an apostrophe put in front of a formula stays,
 * because a reader cannot tell it from one a person typed.
 */
export function parseCsv(text) {
  const source = text.startsWith(BOM) ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  let started = false;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (source[i + 1] === '"') { value += '"'; i += 1; } else quoted = false;
    } else if (c === '"') {
      quoted = true;
      started = true;
    } else if (c === SEPARATOR) {
      row.push(value);
      value = '';
      started = true;
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && source[i + 1] === '\n') i += 1;
      row.push(value);
      rows.push(row);
      row = [];
      value = '';
      started = false;
    } else {
      value += c;
      started = true;
    }
  }
  if (started) {
    row.push(value);
    rows.push(row);
  }
  return rows;
}

/**
 * What a table calls a person: the name, or `#id` for one the list does not
 * hold (a person removed later still stands in the history).
 */
function names(members) {
  const byId = new Map(members.map(m => [m.id, m.name]));
  return id => byId.get(id) ?? `#${id}`;
}

/**
 * The expenses as a file. `data` is what `exporter.data()` returns, `labels`
 * the column heads in the person's language: `{ id, date, purpose, category,
 * paid_by, amount, split, share(name), period_from, period_to }`, and the words of a row in that
 * language: `{ category_name(key), mode_name(key) }`. One column of shares per
 * member.
 */
export function expensesCsv(data, labels) {
  const name = names(data.members);
  const head = [labels.id, labels.date, labels.purpose, labels.category, labels.paid_by, labels.amount, labels.split, ...data.members.map(m => labels.share(m.name)), labels.period_from, labels.period_to];
  const rows = data.expenses.map(e => {
    const share = new Map(e.shares.map(s => [s.member, s.amount]));
    return [
      raw(e.id), raw(e.day), e.purpose, labels.category_name(e.category), name(e.paid_by), amountCell(e.amount), labels.mode_name(e.split.mode),
      ...data.members.map(m => amountCell(share.get(m.id) ?? 0)),
      // The two columns are last, so that a reader of the old file finds the old ones where they were. Empty without a period.
      e.period_from ? raw(e.period_from) : '', e.period_to ? raw(e.period_to) : '',
    ];
  });
  return toCsv([head, ...rows]);
}

/** The settlements as a file; `labels` is `{ id, date, from, to, amount, way, way_name(key) }`. */
export function settlementsCsv(data, labels) {
  const name = names(data.members);
  const head = [labels.id, labels.date, labels.from, labels.to, labels.amount, labels.way];
  const rows = data.settlements.map(s => [raw(s.id), raw(s.day), name(s.from_member), name(s.to_member), amountCell(s.amount), labels.way_name(s.way)]);
  return toCsv([head, ...rows]);
}
