// One event: when, where, whom it concerns, who added it, the history as
// sentences, and the buttons (edit, delete, restore). A deleted event gets the
// same page, read only, with the restore button in place of the others.
import { viaNote } from '../../../public/lib/list-meta.js';
import { t } from '../../i18n/index.mjs';
import { addDays, localDate } from '../../cal/zone.mjs';
import { daysBetween } from '../../cal/occurrences.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, bannerSlot, button, card, field, formAttrs, leader } from './parts.mjs';
import { formatDate } from './dates.mjs';
import { people, showDay } from './expenses.mjs';
import { categoryIcon, categoryName, skipIcon } from './calendar-categories.mjs';
import { badges, hueMap, namesOf, repeatLabel, repeatText, shortsOf } from './calendar-parts.mjs';

/** Names joined as a sentence does it: "Luca and Mara". */
const list = (items, language) => new Intl.ListFormat(language === 'en' ? 'en-GB' : 'de-CH', { style: 'long', type: 'conjunction' }).format(items);

/** When an event happens, in words: one day, a range of days, or a day with its times. */
export function whenText(event, language) {
  const text = (key, values) => t(language, key, values);
  const day = d => showDay(d, language, 'full');
  if (event.start_time === null) {
    return event.start_day === event.end_day ? day(event.start_day) : text('cal.when_range', { from: day(event.start_day), to: day(event.end_day) });
  }
  if (event.start_day === event.end_day) return text('cal.when_timed', { day: day(event.start_day), from: event.start_time, to: event.end_time });
  return text('cal.when_range', { from: `${day(event.start_day)} ${event.start_time}`, to: `${day(event.end_day)} ${event.end_time}` });
}

/** Whom an event concerns, in words. */
const concernsText = (event, { who, language }) => (event.members.length === 0 ? t(language, 'cal.everyone') : list(event.members.map(who.name), language));

/**
 * The sentences of one history row, one per changed field, from the `before`
 * and `after` snapshots the store keeps. A create, a delete and a restore are
 * one sentence each.
 */
export function eventSentences(op, { who, language }) {
  const text = (key, values) => t(language, key, values);
  if (op.action === 'create') return [text('cal.h_create', { title: op.after.title })];
  if (op.action === 'remove') return [text('cal.h_remove')];
  if (op.action === 'restore') return [text('cal.h_restore')];
  const day = d => showDay(d, language, 'full');
  if (op.action === 'skip') {
    const left = op.after.skips.find(s => !op.before.skips.some(b => b.day === s.day));
    return [left?.reason ? text('cal.h_skip_reason', { day: day(left.day), reason: left.reason }) : text('cal.h_skip', { day: day(left?.day ?? op.after.start_day) })];
  }
  if (op.action === 'unskip') {
    const back = op.before.skips.find(b => !op.after.skips.some(s => s.day === b.day));
    return [text('cal.h_unskip', { day: day(back?.day ?? op.after.start_day) })];
  }
  const { before, after } = op;
  const empty = value => value || text('cal.h_none');
  const out = [];
  if (before.title !== after.title) out.push(text('cal.h_title', { from: before.title, to: after.title }));
  const when = e => whenText(e, language);
  if (when(before) !== when(after)) out.push(text('cal.h_when', { from: when(before), to: when(after) }));
  if (before.place !== after.place) out.push(text('cal.h_place', { from: empty(before.place), to: empty(after.place) }));
  if (before.note !== after.note) out.push(text('cal.h_note', { from: empty(before.note), to: empty(after.note) }));
  const concerns = e => concernsText(e, { who, language });
  if (concerns(before) !== concerns(after)) out.push(text('cal.h_concerns', { from: concerns(before), to: concerns(after) }));
  if (repeatLabel(before, language) !== repeatLabel(after, language)) out.push(text('cal.h_repeat', { from: repeatLabel(before, language), to: repeatLabel(after, language) }));
  // Snapshots from before categories existed have none: they were "other".
  const category = e => categoryName(e.category ?? 'other', language);
  if (category(before) !== category(after)) out.push(text('cal.h_category', { from: category(before), to: category(after) }));
  const dropped = (before.skips ?? []).filter(b => !(after.skips ?? []).some(s => s.day === b.day)).length;
  if (dropped > 0) out.push(text('cal.h_skips_dropped', { n: dropped }));
  return out.length ? out : [text('cal.h_nothing')];
}

/** The history, newest first: when and by whom, then what changed. */
function historyList({ history, who, language, timeZone }) {
  const items = [...history].reverse().map(op => {
    const when = formatDate(new Date(op.at), language, timeZone, 'rowTime');
    const sentences = eventSentences(op, { who, language }).map(s => `<li>${esc(s)}</li>`).join('');
    return `<li class="history-item"><span class="history-meta"><time datetime="${esc(op.at)}">${esc(when)}</time> · ${esc(who.actor(op.by) + viaNote(op.via))}</span><ul class="history-lines">${sentences}</ul></li>`;
  });
  return `<ol class="history">\n${items.join('\n')}\n</ol>`;
}

/** The question before a delete, in a dialog the script opens. */
function deleteDialog({ event, language, base }) {
  const text = key => esc(t(language, key));
  const next = `${base}/calendar?month=${event.start_day.slice(0, 7)}&day=${event.start_day}&deleted=${event.id}`;
  return `<dialog class="dialog" id="delete-dialog" aria-labelledby="delete-title">
<form id="delete-form" data-id="${event.id}" data-version="${event.version}" data-next="${esc(next)}"${formAttrs(language)}>
<h2 class="dialog-title" id="delete-title">${text('cal.delete_title')}</h2>
<p class="hint">${text('cal.delete_note')}</p>
${bannerSlot()}
<div class="dialog-actions">
${button({ label: t(language, 'cal.cancel'), kind: 'secondary', id: 'delete-cancel', extra: { autofocus: true } })}
${button({ label: t(language, 'cal.delete'), kind: 'danger-fill', type: 'submit', id: 'delete-confirm' })}
</div>
</form>
</dialog>`;
}

/** The question before one day is left out, with the optional reason, in a dialog the script opens. */
function skipDialog({ event, day, language, base }) {
  const text = key => esc(t(language, key));
  const next = `${base}/calendar?month=${day.slice(0, 7)}&day=${day}`;
  const date = showDay(day, language, 'full');
  return `<dialog class="dialog" id="skip-dialog" aria-labelledby="skip-title">
<form id="skip-form" novalidate data-id="${event.id}" data-version="${event.version}" data-day="${day}" data-next="${esc(next)}"${formAttrs(language)}>
<h2 class="dialog-title" id="skip-title">${esc(t(language, 'cal.skip_title', { date }))}</h2>
<p class="hint">${text('cal.skip_note')}</p>
${field({ id: 'reason', label: t(language, 'cal.f_reason'), hint: t(language, 'cal.f_reason_hint'), value: '', extra: { maxlength: 40, autocomplete: 'off' } })}
${bannerSlot()}
<div class="dialog-actions">
${button({ label: t(language, 'cal.cancel'), kind: 'secondary', id: 'skip-cancel' })}
${button({ label: t(language, 'cal.skip_confirm'), kind: 'primary', type: 'submit', id: 'skip-confirm' })}
</div>
</form>
</dialog>`;
}

/**
 * The card of one day of a repeating event: which day it is, in words, and the
 * button that leaves it out, or the notice that it is left out and the button
 * that takes it back. `skip` is the stored row of a left-out day, or undefined.
 */
function dayCard({ event, day, skip, language, base }) {
  const date = showDay(day, language, 'full');
  const next = `${base}/calendar?month=${day.slice(0, 7)}&day=${day}`;
  const occurrence = { start_day: day, end_day: addDays(day, daysBetween(event.start_day, event.end_day)), start_time: event.start_time, end_time: event.end_time };
  const notice = skip
    ? banner({ kind: 'info', text: skip.reason ? t(language, 'cal.skipped_on_reason', { date, reason: skip.reason }) : t(language, 'cal.skipped_on', { date }) })
    : '';
  const action = skip
    ? `<form id="unskip-form" data-id="${event.id}" data-version="${event.version}" data-day="${day}" data-next="${esc(next)}"${formAttrs(language)}>
${bannerSlot()}
${button({ label: t(language, 'cal.unskip_btn'), kind: 'primary', type: 'submit' })}
</form>`
    : button({ label: t(language, 'cal.skip_btn'), kind: 'secondary', id: 'skip-open', block: true, extra: { 'aria-label': t(language, 'cal.skip_title', { date }) } });
  return card({ title: t(language, 'cal.this_day'), body: `<p class="cal-this-day">${esc(whenText(occurrence, language))}</p>\n${notice}\n${action}`, className: 'cal-day-card' });
}

/** The days a repeating event leaves out from today on, each a link to its own day. */
function skipList({ event, today, language, base }) {
  const upcoming = event.skips.filter(s => s.day >= today).slice(0, 8);
  if (upcoming.length === 0) return '';
  const items = upcoming.map(s => `<li><a href="${esc(base)}/calendar/${event.id}?day=${s.day}"><span>${esc(showDay(s.day, language, 'full'))}</span>${s.reason ? `<span class="cal-meta">${esc(s.reason)}</span>` : ''}</a></li>`).join('');
  return card({ title: t(language, 'cal.skips'), body: `<ul class="cal-skip-list">${items}</ul>` });
}

/**
 * The event page. `history` is the store's, oldest first, `members` every
 * member of the household, `saved` is true after a save (`?saved=1`).
 */
export function eventDetailPage({ member, language, version, nav, timeZone, now, base = '', event, history, members, saved = false, day = null }) {
  const text = key => t(language, key);
  const who = people({ members, viewer: member.id, language });
  const deleted = Boolean(event.deleted_at);
  const stamp = op => formatDate(new Date(op.at), language, timeZone, 'rowTime');
  const created = history[0];
  const when = stamp(created ?? { at: event.created_at });
  const byLine = event.created_by === member.id ? t(language, 'cal.created_by_you', { when }) : t(language, 'cal.created_by', { name: who.actor(event.created_by), when });
  const through = viaNote(created?.via);
  const repeats = repeatText(event, language);
  const badgeData = { shorts: shortsOf(members), hues: hueMap(members), names: namesOf(members) };
  const concerned = badges(event, badgeData);
  // The values are in the app's own face: this is a page to read, not a receipt of amounts.
  const row = (label, value) => leader({ label, valueHtml: `<span class="cal-value">${esc(value)}</span>` });
  const paper = `<div class="cal-event-head"><p class="cal-kind-line cal-cat-${event.category}">${categoryIcon(event.category, 18)}<span>${esc(categoryName(event.category, language))}</span></p>${concerned ? `<span class="cal-who">${concerned}</span>` : ''}</div>
<h2 class="cal-event-title">${esc(event.title)}</h2>
${row(text('cal.d_when'), whenText(event, language))}
${repeats ? `<p>${esc(repeats)}</p>` : ''}
${event.place ? row(text('cal.f_place'), event.place) : ''}
${row(text('cal.f_concerns'), concernsText(event, { who, language }))}
${event.note ? `<div class="detail-split"><span class="eyebrow">${esc(text('cal.f_note'))}</span><p>${esc(event.note)}</p></div>` : ''}`;
  const actions = deleted
    ? `<form id="restore-form" data-id="${event.id}" data-version="${event.version}" data-next="${esc(base)}/calendar/${event.id}"${formAttrs(language)}>
${bannerSlot()}
${button({ label: text('cal.restore'), kind: 'primary', type: 'submit' })}
</form>`
    : `<div class="btn-row">
${button({ label: text('cal.delete'), kind: 'danger', id: 'delete-open' })}
${button({ label: text('cal.edit'), kind: 'primary', href: `${base}/calendar/${event.id}/edit` })}
</div>`;
  const notice = [
    saved ? banner({ kind: 'info', text: text('cal.saved') }) : '',
    deleted ? banner({ kind: 'info', text: text('cal.deleted_notice') }) : '',
  ].filter(Boolean).join('\n');
  const live = !deleted && day !== null;
  const today = localDate(now, timeZone);
  const hint = !deleted && event.recurrence !== 'none' && day === null ? `<p class="hint cal-skip-hint">${skipIcon(14)} ${esc(text('cal.skipped_none'))}</p>` : '';
  const left = `${notice}
${live ? `${dayCard({ event, day, skip: event.skips.find(s => s.day === day), language, base })}\n` : ''}${card({ body: paper, className: `cal-detail-card cal-cat-${event.category}` })}
${hint}
${deleted ? '' : skipList({ event, today, language, base })}
<div class="detail-meta"><p class="hint">${esc(byLine + through)}</p></div>
${actions}`;
  const right = card({ title: text('cal.history'), body: historyList({ history, who, language, timeZone }) });
  return appPage({
    member,
    language,
    version,
    title: text('cal.detail_title'),
    current: 'calendar',
    exact: false,
    header: { title: text('cal.detail_title'), back: `/calendar?month=${(day ?? event.start_day).slice(0, 7)}&day=${day ?? event.start_day}` },
    body: `<div class="page-grid cal-detail-grid">\n<div class="col">\n${left}\n</div>\n<div class="col">\n${right}\n</div>\n</div>\n${deleted ? '' : deleteDialog({ event, language, base })}${live && !event.skips.some(s => s.day === day) ? skipDialog({ event, day, language, base }) : ''}`,
    script: 'calendar-detail.js',
    nav,
  });
}
