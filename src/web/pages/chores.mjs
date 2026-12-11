// The chores page: who has what this week, with the buttons to tick, hand over
// and skip; next week as a preview; the waste collection days of the next
// weeks; and the way to the management page. The server writes every row, and
// public/chores.js sends the taps to the API and reloads the page. A row
// carries the version of its week (`data-version`), which the write quotes.
import { addDays, localDate } from '../../cal/zone.mjs';
import { weekStart } from '../../cal/week.mjs';
import { t } from '../../i18n/index.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { banner, bannerSlot, button, card, formAttrs } from './parts.mjs';
import { showDay } from './expenses.mjs';
import { ICONS, hueMap, lineRow, mineFirst, stateOf, wasteName, weekWords, whoLine } from './chores-parts.mjs';

/** How many days of waste collection the page lists. */
export const WASTE_DAYS = 28;

const actionButton = (act, label, kind = 'secondary') => `<button type="button" class="btn btn-${kind} chore-btn" data-act="${act}">${esc(label)}</button>`;

/** The hand-over control: a native disclosure with the people who can take the chore, so it works with the keyboard and a screen reader as it is. */
function handOver(row, ctx) {
  const { language, members } = ctx;
  const options = members.filter(m => m.active === 1 && m.id !== row.rotation)
    .map(m => `<option value="${m.id}"${m.id === row.handed_to ? ' selected' : ''}>${esc(m.name)}</option>`).join('');
  if (!options) return '';
  return `<details class="chore-hand"><summary class="btn btn-secondary">${esc(t(language, 'chores.hand_over'))}</summary>
<div class="chore-hand-row"><label class="sr-only" for="hand-${row.id}">${esc(t(language, 'chores.hand_to'))}</label>
<select id="hand-${row.id}" name="to">${options}</select>
${actionButton('handover', t(language, 'chores.hand_action'), 'primary')}</div></details>`;
}

/** The buttons a row offers, by what became of the chore. */
function actions(row, ctx) {
  const text = key => t(ctx.language, key);
  if (row.status === 'done') return actionButton('undone', text('chores.undo_done'));
  if (row.status === 'skipped') return actionButton('unskip', text('chores.undo_skip'));
  if (row.status === 'nobody') return '';
  return `${actionButton('done', text('chores.done'), 'primary')}${row.handed ? actionButton('unhandover', text('chores.undo_hand')) : ''}${handOver(row, ctx)}${actionButton('skip', text('chores.skip'))}`;
}

function choreRow(row, ctx) {
  const mine = row.holder === ctx.member.id;
  return `<li class="chore chore-${row.status}${mine ? ' chore-mine' : ''}" data-chore="${row.id}" data-week="${esc(row.week)}" data-version="${row.state_version}" data-status="${row.status}">
<div class="chore-main"><span class="chore-name">${esc(row.name)}</span>${row.note ? `<span class="chore-note">${esc(row.note)}</span>` : ''}
${whoLine(row, ctx)}${stateOf(row, ctx)}</div>
<div class="chore-actions">${actions(row, ctx)}</div>
</li>`;
}

/** The waste collection days, one line each, with the day in words when it is close. */
function wasteList(days, { language, today }) {
  if (days.length === 0) return `<p class="hint">${esc(t(language, 'chores.waste_none'))}</p>`;
  const when = day => (day === today ? t(language, 'chores.today') : day === addDays(today, 1) ? t(language, 'chores.tomorrow') : '');
  return `<ul class="waste-days">${days.map(d => `<li class="waste-day">${icon(ICONS.bin, 18)}<span class="waste-what">${esc(wasteName(d, language))}</span><span class="waste-when">${esc(showDay(d.day, language))}${when(d.day) ? ` <span class="waste-soon">${esc(when(d.day))}</span>` : ''}</span></li>`).join('')}</ul>`;
}

/**
 * The page. `board` and `preview` are `board()` of the chores store for this week and the next
 * (`week`, `nextWeek`), `waste` is `days()` of the waste store for the coming WASTE_DAYS days
 * and `members` the household's members. `stale` is true when the person
 * came back from a write that found the chore changed.
 */
export function choresPage({ member, language, version, nav, timeZone, now, base = '', members, board, preview, waste, stale = false }) {
  const text = key => t(language, key);
  const today = localDate(now, timeZone);
  const week = weekStart(today);
  const ctx = { member, language, members, hues: hueMap(members), viewer: member, timeZone };
  const rows = mineFirst(board, member);
  const mineLeft = board.filter(r => r.holder === member.id && r.status === 'open').length;
  const head = rows.length === 0
    ? `<p class="hint">${esc(text('chores.none'))}</p>`
    : `<p class="hint" id="chores-summary">${esc(mineLeft === 0 ? text('chores.mine_none') : mineLeft === 1 ? text('chores.mine_one') : t(language, 'chores.mine_many', { count: mineLeft }))}</p>
<ul class="chores" id="chores-list" aria-label="${esc(text('chores.this_week'))}">${rows.map(row => choreRow(row, ctx)).join('\n')}</ul>`;
  const thisWeek = card({ title: text('chores.this_week'), body: `<p class="eyebrow">${esc(weekWords(week, ctx))}</p>\n${head}` });
  // A household without chores sees the sentence once, with the way to add one beside it, and no empty card for next week.
  const nothing = rows.length === 0 && preview.length === 0;
  const empty = card({
    title: text('chores.title'),
    body: `<p>${esc(text('chores.none'))}</p>\n<div class="btn-row">${button({ label: text('chores.manage'), kind: 'primary', href: `${base}/chores/manage` })}</div>`,
  });
  const next = card({
    title: text('chores.next_week'),
    body: `<p class="eyebrow">${esc(weekWords(addDays(week, 7), ctx))}</p>\n${preview.length ? `<ul class="chores chores-preview" aria-label="${esc(text('chores.next_week'))}">${preview.map(row => lineRow(row, ctx)).join('\n')}</ul>` : `<p class="hint">${esc(text('chores.none'))}</p>`}`,
  });
  const collection = card({ title: text('chores.waste_title'), body: `${wasteList(waste, { language, today })}\n<p class="hint">${esc(text('chores.waste_hint'))}</p>` });
  const manage = card({
    title: text('chores.manage_title'),
    body: `<p>${esc(text('chores.manage_text'))}</p>\n<div class="btn-row">${button({ label: text('chores.manage'), kind: 'secondary', href: `${base}/chores/manage` })}${button({ label: text('chores.to_calendar'), kind: 'quiet', href: `${base}/calendar` })}</div>`,
  });
  const body = `${stale ? `${banner({ kind: 'info', text: text('chores.stale') })}\n` : ''}<div id="chores-root"${formAttrs(language)}>
<p class="sr-only" id="chores-status" role="status" aria-live="polite"></p>
${bannerSlot()}
<div class="page-cols">
<div class="col">
${nothing ? empty : `${thisWeek}\n${next}`}
</div>
<div class="col">
${collection}
${nothing ? '' : manage}
</div>
</div>
</div>`;
  return appPage({
    member, language, version, title: text('chores.title'), current: 'more', header: { title: text('chores.title'), back: '/more' }, body, script: 'chores.js', nav,
  });
}
