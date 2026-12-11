// What the chore pages, the overview card and the calendar share: the icons,
// the week as words, who has a chore, and what became of it this week. Colour
// is never the only sign: every state has an icon and a sentence.
import { addDays } from '../../cal/zone.mjs';
import { isoWeek } from '../../cal/week.mjs';
import { KIND_KEYS } from '../../cal/waste.mjs';
import { t } from '../../i18n/index.mjs';
import { showDay } from './expenses.mjs';
import { formatDate } from './dates.mjs';
import { hueMap } from './calendar-parts.mjs';
import { esc, icon } from './layout.mjs';
import { button, card } from './parts.mjs';

export const ICONS = Object.freeze({
  chores: '<path d="M9 6h11M9 12h11M9 18h11"></path><path d="m3.5 6 1.2 1.2L7 5M3.5 12l1.2 1.2L7 11M3.5 18l1.2 1.2L7 17"></path>',
  tick: '<path d="m5 12 5 5 9-10"></path>',
  skip: '<circle cx="12" cy="12" r="8"></circle><path d="m6.5 17.5 11-11"></path>',
  hand: '<path d="M4 8h13l-3-3M20 16H7l3 3"></path>',
  open: '<circle cx="12" cy="12" r="8"></circle>',
  nobody: '<circle cx="12" cy="9" r="3"></circle><path d="M6 19c0-3 2.7-5 6-5s6 2 6 5M4 4l16 16"></path>',
  bin: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5"></path>',
  up: '<path d="m6 14 6-6 6 6"></path>',
  down: '<path d="m6 10 6 6 6-6"></path>',
});

/** The week as words: "Week 50, 7.12. to 13.12.". `week` is its Monday. The weekdays are left out: the week always runs from Monday to Sunday, and the shorter line does not wrap on a phone. */
export function weekWords(week, { language }) {
  const bare = day => showDay(day, language).replace(/^\S+ /, '');
  return t(language, 'chores.week_words', { n: isoWeek(week).week, from: bare(week), to: bare(addDays(week, 6)) });
}

/** The name of a collection entry in the person's language: the kind, or the label of "other". */
export const wasteName = (entry, language) => (entry.kind === 'other' ? entry.label : t(language, KIND_KEYS[entry.kind] ?? KIND_KEYS.other));

/** The initials of a person in their own hue, for the eye; the name is always next to it in words. */
export function whoBadge(id, { members, hues }) {
  const m = members.find(x => x.id === id);
  return `<span class="cal-badges" aria-hidden="true"><span class="cal-badge cal-hue-${hues.get(id) ?? 'blue'}">${esc(m?.short ?? '?')}</span></span>`;
}

/** A person's name, or "somebody" for one that is gone. The one looking is told apart by the caller, because "you" takes another form in each sentence. */
export const personName = (id, { members, language }) => members.find(m => m.id === id)?.name ?? t(language, 'home.someone');

/** A line of icon and words. */
export const stateLine = (iconPath, text, className = '') => `<span class="chore-state${className ? ` ${className}` : ''}">${icon(iconPath, 18)}<span>${esc(text)}</span></span>`;

/**
 * What became of a chore this week, as an icon and a sentence. `row` is a row of
 * `board()` of the chores store. Returns HTML.
 */
export function stateOf(row, { members, viewer, language, timeZone }) {
  const name = id => personName(id, { members, language });
  const you = id => id === viewer.id;
  if (row.status === 'done') {
    const when = formatDate(new Date(row.done.at), language, timeZone, 'rowTime');
    return stateLine(ICONS.tick, you(row.done.by) ? t(language, 'chores.s_done_you', { when }) : t(language, 'chores.s_done', { name: name(row.done.by), when }), 'is-done');
  }
  if (row.status === 'skipped') return stateLine(ICONS.skip, t(language, 'chores.s_skipped'), 'is-skipped');
  if (row.status === 'nobody') return stateLine(ICONS.nobody, t(language, 'chores.s_nobody'), 'is-nobody');
  if (row.handed) {
    // A hand-over is never from a person to themselves (the store refuses it), so at most one side is "you".
    const key = you(row.rotation) ? 'chores.s_handed_from_you' : you(row.handed_to) ? 'chores.s_handed_to_you' : 'chores.s_handed';
    return stateLine(ICONS.hand, t(language, key, { from: name(row.rotation), to: name(row.handed_to) }), 'is-handed');
  }
  return stateLine(ICONS.open, t(language, 'chores.s_open'), 'is-open');
}

/** Rows of the board with the caller's own chores first, the rest in the order they came. */
export const mineFirst = (rows, member) => [...rows.filter(r => r.holder === member.id), ...rows.filter(r => r.holder !== member.id)];

/**
 * The line that says who has the chore, in words with the person's initials in
 * front. A chore that is done or skipped has no such line: its state line says
 * what became of it, and "it is Mara's turn" next to "done by you" would be two
 * statements that disagree.
 */
export function whoLine(row, ctx) {
  const { language, member } = ctx;
  if (row.holder === null || row.status === 'done' || row.status === 'skipped') return '';
  const key = row.holder === member.id ? 'chores.who_you' : 'chores.who_other';
  return `<span class="chore-who">${whoBadge(row.holder, ctx)}<span>${esc(t(language, key, { name: personName(row.holder, ctx) }))}</span></span>`;
}


/** A chore as one line, read only: the name, who has it, and a skip, a hand-over or a tick that is already there. For next week and the overview. */
export function lineRow(row, ctx) {
  return `<li class="chore chore-${row.status}"><div class="chore-main"><span class="chore-name">${esc(row.name)}</span>${whoLine(row, ctx)}${row.status === 'open' && !row.handed ? '' : stateOf(row, ctx)}</div></li>`;
}


/** How many chores the overview card lists before it says "and n more". */
const CARD_ROWS = 6;

/**
 * The overview card "Chores this week": the caller's own chores first, each
 * with its state, then the others. `board` is `board()` of the chores store for this week.
 */
export function choresCard({ language, member, members, board, base, timeZone }) {
  const text = key => t(language, key);
  const ctx = { member, language, members, hues: hueMap(members), viewer: member, timeZone };
  const rows = mineFirst(board, member);
  const open = board.filter(r => r.holder === member.id && r.status === 'open').length;
  const sentence = rows.length === 0 ? text('chores.none') : open === 0 ? text('chores.mine_none') : open === 1 ? text('chores.mine_one') : t(language, 'chores.mine_many', { count: open });
  const list = rows.length === 0 ? '' : `<ul class="chores chores-preview">${rows.slice(0, CARD_ROWS).map(row => lineRow(row, ctx)).join('\n')}</ul>${rows.length > CARD_ROWS ? `<p class="hint">${esc(t(language, 'chores.more', { count: rows.length - CARD_ROWS }))}</p>` : ''}`;
  return card({
    title: text('chores.card_title'),
    body: `<p>${esc(sentence)}</p>\n${list}\n<div class="btn-row">${button({ label: text('chores.open'), kind: 'secondary', href: `${base}/chores` })}</div>`,
  });
}

export { hueMap };
