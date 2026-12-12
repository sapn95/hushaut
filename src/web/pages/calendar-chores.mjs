// What the calendar adds to its days from the chores and the waste collection:
// the week's chores stand on its Monday, a collection stands on its day. They
// are drawn the way the routine events are, as a small icon mark with a count
// in the corner of the day (the month grid), and written out in the day's
// panel with the words, so that the shape and the text carry what the colour
// of the mark says. Neither is an event: they have no page of their own, so
// the panel links to the chores page.
import { addDays } from '../../cal/zone.mjs';
import { weekStart } from '../../cal/week.mjs';
import { t } from '../../i18n/index.mjs';
import { esc, icon } from './layout.mjs';
import { FIRST_DAY, LAST_DAY } from '../../store/waste.mjs';
import { formatAmount } from '../../../public/lib/money.js';
import { ICONS, hueMap, lineRow, wasteName } from './chores-parts.mjs';

/** A coin: the mark and the icon of a fixed cost that falls due. */
export const COIN = '<circle cx="12" cy="12" r="8"></circle><path d="M12 8v8M9.5 10.5h3.8a1.5 1.5 0 0 1 0 3h-2.6a1.5 1.5 0 0 0 0 3h3.8"></path>';

/**
 * The days of the window `from` to `to` that have chores, collections or fixed
 * costs falling due: `Map<day, { chores: rows, waste: entries, fixed: due days }>`.
 * A fixed cost is on its booking day (after the weekend rule), with the amount
 * of its entry, for the members who look at the page: the feed never has it. The chores of a week (the rows of
 * `board()` of the chores store, skipped ones left out: nobody has them) are on its Monday. A
 * Monday before `from` counts when `from` is inside its week, because the
 * grid starts on a Monday and never cuts a week.
 */
export function dayExtras(stores, first, last, now) {
  // The days the store knows: a grid at either end of the calendar reaches beyond them.
  const from = first < FIRST_DAY ? FIRST_DAY : first;
  const to = last > LAST_DAY ? LAST_DAY : last;
  const extras = new Map();
  const at = day => {
    if (!extras.has(day)) extras.set(day, { chores: [], waste: [], fixed: [] });
    return extras.get(day);
  };
  for (let monday = weekStart(from); monday <= to; monday = addDays(monday, 7)) {
    if (monday < FIRST_DAY) continue;
    const rows = stores.chores.board(monday).filter(row => row.status !== 'skipped');
    if (rows.length > 0) at(monday).chores = rows;
  }
  for (const entry of stores.waste.days({ from, to })) at(entry.day).waste.push(entry);
  // The grid of the first or the last month reaches past the days a window may hold; the days outside it have no entry.
  const lo = first < '2000-01-01' ? '2000-01-01' : first;
  const hi = last > '2099-12-31' ? '2099-12-31' : last;
  if (lo <= hi) for (const due of stores.repeating.dueOn({ from: lo, to: hi, now })) at(due.day).fixed.push(due);
  return extras;
}

/**
 * The two small marks of a day's corner, with their counts. The chores take the
 * colour of the household kind and the collection that of the city kind, so the
 * two differ in colour as well as in shape; the title says that the count of
 * the chores is for the whole week (a phone shows no title, the cell's label
 * says the same).
 */
export function extraMarks(extra, language) {
  if (!extra) return [];
  const mark = (path, n, kind, title) => `<span class="cal-mark cal-cat-${kind}" title="${esc(title)}">${icon(path, 12)}<span class="cal-mark-n">${n}</span></span>`;
  return [
    ...(extra.chores.length ? [mark(ICONS.chores, extra.chores.length, 'household', t(language, 'chores.cal_mark', { n: extra.chores.length }))] : []),
    ...(extra.waste.length ? [mark(ICONS.bin, extra.waste.length, 'city', t(language, 'waste.cal_mark', { names: extra.waste.map(w => wasteName(w, language)).join(', ') }))] : []),
    ...(extra.fixed.length ? [mark(COIN, extra.fixed.length, 'other', t(language, 'cal.fixed_mark', { n: extra.fixed.length }))] : []),
  ];
}

/** What the cell's label says about them. */
export function extraLabel(extra, language) {
  if (!extra) return [];
  return [
    ...(extra.chores.length ? [t(language, 'chores.cal_mark', { n: extra.chores.length })] : []),
    ...(extra.waste.length ? [t(language, 'waste.cal_mark', { names: extra.waste.map(w => wasteName(w, language)).join(', ') })] : []),
    ...(extra.fixed.length ? [t(language, 'cal.fixed_mark', { n: extra.fixed.length })] : []),
  ];
}

/**
 * The rows of the fixed costs that fall due on a day, as words: the purpose, the
 * amount ("about" for an estimate), and what became of the due day (booked, or
 * waits for its amount). A standing order has no amount to show as a cost: it
 * says who pays whom. Each row links to its entry.
 */
export function fixedRows(due, { language, members, base }) {
  const name = id => members.find(m => m.id === id)?.name ?? t(language, 'expenses.someone');
  const items = due.map(d => {
    // A standing order says who pays whom, with its purpose in front when it has one.
    const who = d.kind === 'settlement' ? t(language, 'settle.row', { from: name(d.from_member), to: name(d.to_member) }) : '';
    const title = d.kind === 'settlement' ? (d.purpose ? `${d.purpose} (${who})` : who) : d.purpose;
    const words = t(language, d.approx && d.kind === 'expense' ? 'cal.fixed_row_approx' : 'cal.fixed_row', { purpose: title, amount: formatAmount(d.amount) });
    const state = d.state === 'waiting' ? t(language, 'cal.fixed_waiting') : d.state === 'booked' ? t(language, 'cal.fixed_booked') : '';
    return `<li class="waste-day fixed-day">${icon(COIN, 18)}<span class="waste-what"><a href="${esc(base)}/repeating/${d.id}">${esc(words)}</a>${state ? ` <span class="hint">${esc(state)}</span>` : ''}</span></li>`;
  });
  return `<ul class="waste-days">${items.join('')}</ul>`;
}

/** The day panel's part for chores and waste collection, in words; an empty text when the day has none. */
export function extraPanel(extra, { language, member, members, timeZone, base }) {
  if (!extra) return '';
  const ctx = { member, language, members, hues: hueMap(members), viewer: member, timeZone };
  const chores = extra.chores.length === 0 ? ''
    : `<h3 class="cal-extra-title">${esc(t(language, 'chores.cal_title'))}</h3>
<ul class="chores chores-preview">${extra.chores.map(row => lineRow(row, ctx)).join('\n')}</ul>
<p><a href="${esc(base)}/chores">${esc(t(language, 'chores.open'))}</a></p>`;
  const waste = extra.waste.length === 0 ? ''
    : `<h3 class="cal-extra-title">${esc(t(language, 'chores.waste_title'))}</h3>
<ul class="waste-days">${extra.waste.map(w => `<li class="waste-day">${icon(ICONS.bin, 18)}<span class="waste-what">${esc(wasteName(w, language))}</span></li>`).join('')}</ul>`;
  const fixed = extra.fixed.length === 0 ? ''
    : `<h3 class="cal-extra-title">${esc(t(language, 'cal.fixed_title'))}</h3>
${fixedRows(extra.fixed, { language, members, base })}
<p><a href="${esc(base)}/repeating">${esc(t(language, 'cal.fixed_open'))}</a></p>`;
  return `<div class="cal-extra">${chores}${waste}${fixed}</div>`;
}
