// One expense: the receipt, who entered and who changed it, the history as
// sentences, and the buttons (edit, delete, restore). A deleted expense gets
// the same page, read only, with the restore button in place of the others.
import { formatAmount } from '../../../public/lib/money.js';
import { periodDays } from '../../../public/lib/period.js';
import { viaNote } from '../../../public/lib/list-meta.js';
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { amount, banner, bannerSlot, button, card, formAttrs, leader, receipt, rule } from './parts.mjs';
import { formatDate } from './dates.mjs';
import { categoryText, effectOf, people, showDay } from './expenses.mjs';
import { receiptDetailCard, uploadFailedNotice } from './receipt-parts.mjs';

/** Names joined as a sentence does it: "Luca and Mara". */
const names = (list, language) => new Intl.ListFormat(language === 'en' ? 'en-GB' : 'de-CH', { style: 'long', type: 'conjunction' }).format(list);

/** A split in words, for the receipt and for the history: who takes part, and by which rule. */
export function describeSplit(split, { who, language }) {
  const text = (key, values) => t(language, key, values);
  if (split.mode === 'equal') return text('expenses.how_equal', { names: names(split.members.map(who.name), language) });
  if (split.mode === 'percent') {
    return text('expenses.how_percent', { parts: split.members.map(id => text('expenses.part_percent', { name: who.name(id), percent: split.percent[String(id)] })).join(', ') });
  }
  const parts = split.members.map(id => (id === split.rest
    ? text('expenses.part_rest', { name: who.name(id) })
    : text('expenses.part_fixed', { name: who.name(id), amount: formatAmount(split.fixed[String(id)]) })));
  return text('expenses.how_fixed', { parts: parts.join(', ') });
}

/**
 * The sentences of one history row, one per changed field, from the
 * `before` and `after` snapshots the store keeps: "Amount changed from CHF
 * 187.00 to CHF 190.50". A create, a delete and a restore are one sentence.
 */
export function changeSentences(op, { who, language }) {
  const text = (key, values) => t(language, key, values);
  if (op.action === 'create') return [text('expenses.h_create', { purpose: op.after.purpose, amount: formatAmount(op.after.amount) })];
  if (op.action === 'remove') return [text('expenses.h_remove')];
  if (op.action === 'restore') return [text('expenses.h_restore')];
  // A receipt is a change of its own and never shows more than that it happened: the row holds no photo, no size and no digest.
  if (op.action === 'receipt_set') return [text('receipt.h_set')];
  if (op.action === 'receipt_replace') return [text('receipt.h_replace')];
  if (op.action === 'receipt_remove') return [text('receipt.h_remove')];
  const { before, after } = op;
  const out = [];
  if (before.amount !== after.amount) out.push(text('expenses.h_amount', { from: formatAmount(before.amount), to: formatAmount(after.amount) }));
  if (before.purpose !== after.purpose) out.push(text('expenses.h_purpose', { from: before.purpose, to: after.purpose }));
  if (before.day !== after.day) out.push(text('expenses.h_day', { from: showDay(before.day, language, 'full'), to: showDay(after.day, language, 'full') }));
  if (before.category !== after.category) out.push(text('expenses.h_category', { from: categoryText(language, before.category), to: categoryText(language, after.category) }));
  if (before.paid_by !== after.paid_by) out.push(text('expenses.h_paid_by', { from: who.name(before.paid_by), to: who.name(after.paid_by) }));
  if (JSON.stringify(before.period ?? null) !== JSON.stringify(after.period ?? null)) {
    const shown = period => (period ? t(language, 'expenses.period_line', { from: showDay(period.from, language, 'full'), to: showDay(period.to, language, 'full') }) : t(language, 'expenses.period_none'));
    out.push(text('expenses.h_period', { from: shown(before.period), to: shown(after.period) }));
  }
  if (JSON.stringify(before.split) !== JSON.stringify(after.split)) {
    out.push(text('expenses.h_split', { from: describeSplit(before.split, { who, language }), to: describeSplit(after.split, { who, language }) }));
  }
  return out.length ? out : [text('expenses.h_nothing')];
}

/** The history, newest first: when and by whom, then what changed. */
function historyList({ history, who, language, timeZone }) {
  const items = [...history].reverse().map(op => {
    const when = formatDate(new Date(op.at), language, timeZone, 'rowTime');
    const sentences = changeSentences(op, { who, language }).map(s => `<li>${esc(s)}</li>`).join('');
    return `<li class="history-item"><span class="history-meta"><time datetime="${esc(op.at)}">${esc(when)}</time> · ${esc(who.actor(op.by) + viaNote(op.via))}</span><ul class="history-lines">${sentences}</ul></li>`;
  });
  return `<ol class="history">\n${items.join('\n')}\n</ol>`;
}

/** The sentence that says what deleting does to the viewer's balance. Deleting takes the effect away, so the balance moves the other way. */
const deleteEffect = (effect, language) => (effect > 0
  ? t(language, 'expenses.delete_down', { amount: formatAmount(effect) })
  : effect < 0 ? t(language, 'expenses.delete_up', { amount: formatAmount(-effect) }) : t(language, 'expenses.delete_same'));

/** The question before a delete, in a dialog the script opens. */
function deleteDialog({ expense, effect, language, base }) {
  const text = key => esc(t(language, key));
  return `<dialog class="dialog" id="delete-dialog" aria-labelledby="delete-title">
<form id="delete-form" data-id="${expense.id}" data-version="${expense.version}" data-next="${esc(base)}/expenses?month=${esc(expense.day.slice(0, 7))}&amp;deleted=${expense.id}"${formAttrs(language)}>
<h2 class="dialog-title" id="delete-title">${text('expenses.delete_title')}</h2>
<p>${esc(deleteEffect(effect, language))}</p>
<p class="hint">${text('expenses.delete_note')}</p>
${bannerSlot()}
<div class="dialog-actions">
${button({ label: t(language, 'expenses.cancel'), kind: 'secondary', id: 'delete-cancel', extra: { autofocus: true } })}
${button({ label: t(language, 'expenses.delete'), kind: 'danger-fill', type: 'submit', id: 'delete-confirm' })}
</div>
</form>
</dialog>`;
}

/**
 * The expense page. `locked` is true for an expense in a closed month, which
 * nobody can change any more. `history` is the store's, oldest first. `saved`
 * is true after a save (`?saved=1`). The effect of a deleted expense is the
 * one it would have if it were restored: it counts for nothing today.
 */
export function expenseDetailPage({ member, language, version, nav, timeZone, expense, history, members, locked, saved = false, base = '', photo = null, uploadFailed = false, stayed = 0 }) {
  const text = key => t(language, key);
  const who = people({ members, viewer: member.id, language });
  const effect = effectOf(expense, member.id);
  const deleted = Boolean(expense.deleted_at);
  // The days come from the stored share, never from the stays as they are now: a stay may have been corrected since.
  const shares = expense.shares.map(s => leader({
    label: s.member === member.id ? text('expenses.share_you') : t(language, 'expenses.share_other', { name: who.name(s.member) }),
    note: expense.period && Number.isInteger(s.days) ? t(language, 'expenses.days_of', { days: s.days, total: periodDays(expense.period) }) : undefined,
    value: formatAmount(s.amount),
  })).join('\n');
  const periodLine = expense.period
    ? `<div class="detail-split"><span class="eyebrow">${esc(text('expenses.d_period'))}</span><p>${esc(t(language, 'expenses.period_line', { from: showDay(expense.period.from, language, 'full'), to: showDay(expense.period.to, language, 'full') }))}</p></div>\n`
    : '';
  const sign = Math.sign(effect);
  const paper = `<p class="detail-purpose">${esc(expense.purpose)}</p>
<p class="big-amount">CHF ${esc(formatAmount(expense.amount))}</p>
${rule()}
${leader({ label: text('expenses.d_paid_by'), value: who.actor(expense.paid_by) })}
${periodLine}<div class="detail-split"><span class="eyebrow">${esc(text('expenses.d_split'))}</span><p>${esc(describeSplit(expense.split, { who, language }))}</p></div>
${shares}
${rule()}
${leader({ label: text(deleted ? 'expenses.d_effect_restored' : 'expenses.d_effect'), valueHtml: amount({ text: formatAmount(Math.abs(effect)), sign, language }), strong: true })}`;

  const last = history.at(-1);
  const created = history[0];
  const stamp = op => formatDate(new Date(op.at), language, timeZone, 'rowTime');
  // "by you" is its own text: German says "von dir", not "von Du".
  const byLine = (key, by, when) => (by === member.id ? t(language, `${key}_you`, { when }) : t(language, key, { name: who.actor(by), when }));
  const lines = [byLine('expenses.entered_by', expense.created_by, stamp(created ?? { at: expense.created_at })) + viaNote(created?.via)];
  if (last && last.action !== 'create') lines.push(byLine(last.action === 'remove' ? 'expenses.deleted_by' : 'expenses.changed_by', last.by, stamp(last)) + viaNote(last.via));

  const month = expense.day.slice(0, 7);
  const fromEntry = expense.repeating_id
    ? `<p class="hint">${esc(text('expenses.d_repeating'))} <a href="${esc(base)}/repeating/${expense.repeating_id}">${esc(text('expenses.d_repeating_link'))}</a></p>`
    : '';
  let actions = '';
  if (deleted) {
    actions = `<form id="restore-form" data-id="${expense.id}" data-version="${expense.version}" data-next="${esc(base)}/expenses/${expense.id}"${formAttrs(language)}>
${bannerSlot()}
${button({ label: text('expenses.restore'), kind: 'primary', type: 'submit' })}
</form>`;
  } else if (!locked) {
    actions = `<div class="btn-row">
${button({ label: text('expenses.delete'), kind: 'danger', id: 'delete-open' })}
${button({ label: text('expenses.edit'), kind: 'primary', href: `${base}/expenses/${expense.id}/edit` })}
</div>`;
  }
  // Any live expense can start a fixed cost, also one in a closed month: the template books from today on.
  const repeat = !deleted && !expense.repeating_id
    ? `<div class="btn-row">${button({ label: text('expenses.repeat_action'), kind: 'secondary', href: `${base}/repeating/new?kind=expense&from=${expense.id}` })}</div>\n<p class="hint">${esc(text('expenses.repeat_hint'))}</p>`
    : '';
  const notice = [
    saved ? banner({ kind: 'info', text: text('expenses.saved') }) : '',
    // Items that stayed on the shopping list because somebody unchecked them while the form was open.
    stayed > 0 ? banner({ kind: 'info', text: t(language, 'expenses.finish_left', { count: stayed }) }) : '',
    // The expense was saved and its photo was not (`?receipt=failed`): said once, with the way to try again in the text.
    uploadFailed && !photo ? uploadFailedNotice(language) : '',
    deleted ? banner({ kind: 'info', text: text('expenses.deleted_notice') }) : locked ? banner({ kind: 'info', text: text('expenses.locked_notice'), action: { href: `${base}/close`, label: text('close.card_action') } }) : '',
  ].filter(Boolean).join('\n');

  const left = `${notice}
${receipt({ label: categoryText(language, expense.category), meta: showDay(expense.day, language, 'full'), body: paper, ariaLabel: text('expenses.receipt') })}
<div class="detail-meta">${lines.map(l => `<p class="hint">${esc(l)}</p>`).join('\n')}${fromEntry}</div>
${receiptDetailCard({ language, expense, receipt: photo, editable: !deleted && !locked, base })}
${actions}
${repeat}`;
  const right = card({ title: text('expenses.history'), body: historyList({ history, who, language, timeZone }) });
  return appPage({
    member,
    language,
    version,
    title: text('expenses.detail_title'),
    current: 'expenses',
    exact: false,
    header: { title: text('expenses.detail_title'), back: `/expenses?month=${month}` },
    body: `<div class="page-grid">\n<div class="col">\n${left}\n</div>\n<div class="col">\n${right}\n</div>\n</div>\n${!deleted && !locked ? deleteDialog({ expense, effect, language, base }) : ''}`,
    script: photo ? ['expense-detail.js', 'receipt-detail.js'] : 'expense-detail.js',
    nav,
  });
}
