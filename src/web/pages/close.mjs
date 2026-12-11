// The month close page: the open month, what each member has at its end, what
// closing does, and the way back for the latest closed month. The writes are
// two questions in dialogs that `public/close.js` sends to the API.
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { amountHtml, dayDate, plainName } from './money.mjs';
import { banner, bannerSlot, button, card, formAttrs, leader, receipt } from './parts.mjs';
import { formatDate } from './dates.mjs';

/** A month `YYYY-MM` as `Dezember 2026`. */
export const monthName = (month, language, timeZone) => formatDate(dayDate(`${month}-15`), language, timeZone, 'month');

/** A dialog with one question and two answers; the form carries the month the page showed, which is the version of the write. */
function question({ id, month, title, text, confirm, language }) {
  return `<dialog class="dialog" id="${id}-dialog" aria-labelledby="${id}-title">
<form id="${id}-form" data-month="${esc(month)}"${formAttrs(language)}>
<h2 class="dialog-title" id="${id}-title">${esc(title)}</h2>
<p>${esc(text)}</p>
${bannerSlot()}
<div class="dialog-actions">
${button({ label: t(language, 'close.cancel'), kind: 'secondary', id: `${id}-cancel`, extra: { autofocus: true } })}
${button({ label: confirm, type: 'submit' })}
</div>
</form>
</dialog>`;
}

/**
 * The page. `state` is `stores.close.state()`, `members` the household's
 * members. `notice` is `closed` or `reopened` after the write, from the query:
 * it is a green notice, and right after a close the button for the next one is
 * not the main button, so that a late close does not invite a second one.
 */
export function closePage({ member, language, version, timeZone, nav, state, members, notice = null }) {
  const text = (key, values) => t(language, key, values);
  const name = month => monthName(month, language, timeZone);
  const open = name(state.open);
  const next = name(state.next);
  const who = plainName(members, language);
  const shown = state.balances
    .filter(row => members.find(m => m.id === row.member)?.active === 1 || row.balance !== 0)
    .sort((a, b) => (b.member === member.id) - (a.member === member.id) || a.member - b.member);
  const rows = shown.map(row => leader({
    label: row.member === member.id ? text('settle.member_you', { name: who(row.member) }) : who(row.member),
    valueHtml: amountHtml(row.balance, language),
    strong: true,
  })).join('\n');
  const status = banner({
    kind: 'info',
    text: state.ended ? text('close.status_ended', { month: open }) : text('close.status_running', { month: open, day: formatDate(dayDate(state.last_day), language, timeZone, 'full') }),
  });
  const balances = receipt({
    label: text('close.open_title'),
    meta: open,
    body: `<p class="eyebrow">${esc(text(state.ended ? 'close.balance_ended' : 'close.balance_running'))}</p>\n${rows}`,
  });
  const what = card({
    title: text('close.what_title'),
    body: `<ul class="plain-list">
<li>${esc(text('close.what_carry', { next }))}</li>
<li>${esc(text('close.what_lock', { month: open }))}</li>
<li>${esc(text('close.what_same'))}</li>
<li>${esc(text('close.what_reopen', { next }))}</li>
</ul>
${button({ label: text('close.action', { month: open }), kind: notice === 'closed' ? 'secondary' : 'primary', id: 'close-open', block: true, extra: { disabled: !state.ended } })}`,
  });
  let back = '';
  let dialogs = question({
    id: 'close', month: state.open, title: text('close.dialog_title', { month: open }), text: text('close.dialog_text', { month: open, next }), confirm: text('close.confirm', { month: open }), language,
  });
  if (state.closed) {
    const closed = name(state.closed);
    back = card({
      title: text('close.reopen_title'),
      body: `<p>${esc(text('close.reopen_text', { closed, open }))}</p>
${state.can_reopen ? '' : banner({ kind: 'info', text: text('close.reopen_blocked', { closed, open }) })}
${button({ label: text('close.reopen_action', { closed }), kind: 'secondary', id: 'reopen-open', block: true, extra: { disabled: !state.can_reopen } })}`,
    });
    dialogs += `\n${question({
      id: 'reopen', month: state.open, title: text('close.reopen_dialog_title', { closed }), text: text('close.reopen_dialog_text', { closed, open }), confirm: text('close.reopen_confirm'), language,
    })}`;
  }
  const said = notice === 'closed' ? banner({ kind: 'success', text: text('close.done', { month: open }) })
    : notice === 'reopened' ? banner({ kind: 'success', text: text('close.reopened', { month: open }) }) : '';
  return appPage({
    member,
    language,
    version,
    title: text('close.title'),
    current: 'more',
    header: { title: text('close.title'), back: '/more' },
    body: `${said}${said ? '\n' : ''}${status}
<div class="page-cols">
<div class="col">
${balances}
</div>
<div class="col">
${what}
${back}
</div>
</div>
${dialogs}`,
    script: 'close.js',
    nav,
  });
}
