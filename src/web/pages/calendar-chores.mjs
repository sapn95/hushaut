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
import { ICONS, hueMap, lineRow, wasteName } from './chores-parts.mjs';

/**
 * The days of the window `from` to `to` that have chores or collections:
 * `Map<day, { chores: rows, waste: entries }>`. The chores of a week (the rows of
 * `board()` of the chores store, skipped ones left out: nobody has them) are on its Monday. A
 * Monday before `from` counts when `from` is inside its week, because the
 * grid starts on a Monday and never cuts a week.
 */
export function dayExtras(stores, first, last) {
  // The days the store knows: a grid at either end of the calendar reaches beyond them.
  const from = first < FIRST_DAY ? FIRST_DAY : first;
  const to = last > LAST_DAY ? LAST_DAY : last;
  const extras = new Map();
  const at = day => {
    if (!extras.has(day)) extras.set(day, { chores: [], waste: [] });
    return extras.get(day);
  };
  for (let monday = weekStart(from); monday <= to; monday = addDays(monday, 7)) {
    if (monday < FIRST_DAY) continue;
    const rows = stores.chores.board(monday).filter(row => row.status !== 'skipped');
    if (rows.length > 0) at(monday).chores = rows;
  }
  for (const entry of stores.waste.days({ from, to })) at(entry.day).waste.push(entry);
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
  ];
}

/** What the cell's label says about them. */
export function extraLabel(extra, language) {
  if (!extra) return [];
  return [
    ...(extra.chores.length ? [t(language, 'chores.cal_mark', { n: extra.chores.length })] : []),
    ...(extra.waste.length ? [t(language, 'waste.cal_mark', { names: extra.waste.map(w => wasteName(w, language)).join(', ') })] : []),
  ];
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
  return `<div class="cal-extra">${chores}${waste}</div>`;
}
