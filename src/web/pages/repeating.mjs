// The pages of repeating entries: the list, the form for a new entry and the
// page of one entry (its form, its state, pause, resume and end, and what it
// has booked). A repeating expense is written with the expense form
// (`expenseFormHtml`, in repeating mode); a standing order has a small form of
// its own here. The server writes every field and every sentence, and
// public/repeating.js sends the calls.
import { formatAmount } from '../../../public/lib/money.js';
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, bannerSlot, button, card, empty, field, formAttrs, leader, peoplePath } from './parts.mjs';
import { describeSplit } from './expense-detail.mjs';
import { expenseFormHtml } from './expense-form.mjs';
import { scheduleCard, scheduleText, weekendText } from './repeating-parts.mjs';
import { categoryText, people, showDay } from './expenses.mjs';

const WAYS = ['twint', 'bank', 'cash'];

/** The texts of a state, by status: the three words the list and the page use. */
const statusText = (language, status) => t(language, status === 'ended' ? 'repeating.status_ended' : status === 'paused' ? 'repeating.status_paused' : 'repeating.status_active');

/** The word for the kind of an entry. */
const kindText = (language, kind) => t(language, kind === 'expense' ? 'repeating.kind_expense' : 'repeating.kind_settlement');

/** What an entry is called in a list: its purpose, or for a standing order its label, else "from to to". */
function titleOf(entry, who, language) {
  if (entry.purpose) return entry.purpose;
  return t(language, 'settle.row', { from: who.name(entry.from_member), to: who.name(entry.to_member) });
}

/** One row of the list: a link to the entry with its state, its rhythm and what comes next. */
function row(entry, { language, who, base, waits = false }) {
  const next = waits ? t(language, 'repeating.row_waiting')
    : entry.status === 'ended'
    ? t(language, 'repeating.ended_on', { day: showDay(entry.last_day, language, 'full') })
    : entry.status === 'paused' ? '' : entry.next_due ? t(language, 'repeating.next_due', { day: showDay(entry.next_due, language, 'full') }) : t(language, 'repeating.no_next');
  const who2 = entry.kind === 'settlement'
    ? t(language, 'settle.row', { from: who.name(entry.from_member), to: who.name(entry.to_member) })
    : entry.direct ? t(language, 'repeating.d_pay_direct') : t(language, 'expenses.paid', { name: who.name(entry.paid_by) });
  return `<li class="row"><a class="repeat-row" href="${esc(base)}/repeating/${entry.id}" data-status="${esc(waits ? 'waiting' : entry.status)}">
<span class="c-purpose">${esc(titleOf(entry, who, language))}</span>
<span class="c-meta"><span>${esc(kindText(language, entry.kind))}</span>${entry.approx ? `<span>${esc(t(language, 'repeating.tag_approx'))}</span>` : ''}<span>${esc(who2)}</span><span>${esc(scheduleText(entry, language))}</span>${next ? `<span>${esc(next)}</span>` : ''}</span>
<span class="c-amount"><span class="sr-only">CHF </span>${esc(formatAmount(entry.amount))}</span>
<span class="badge badge-${esc(waits ? 'waiting' : entry.status)}">${esc(waits ? t(language, 'repeating.status_waiting') : statusText(language, entry.status))}</span>
</a></li>`;
}

/** The small words under a row's title that say how an entry differs: an estimate, or paid by each person. */
function tagsOf(entry, language) {
  const tags = [];
  if (entry.approx) tags.push(t(language, 'repeating.tag_approx'));
  if (entry.direct) tags.push(t(language, 'repeating.tag_direct'));
  return tags;
}

/**
 * What the running entries add up to per month, on top of the list: the
 * household's sum, the viewer's own part, and a line for each entry. An
 * approximate entry says so in words (the sums are then an estimate), and an
 * entry that each person pays directly shows the viewer's own part.
 */
function monthCard({ entries, totals, language, who }) {
  const text = key => t(language, key);
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  if (totals.entries.length === 0) return card({ title: text('repeating.month_title'), body: `<p>${esc(text('repeating.month_empty'))}</p>` });
  const lines = totals.entries.map(line => {
    const entry = byId.get(line.id);
    const notes = [...tagsOf(entry, language), ...(line.direct ? [t(language, 'repeating.month_own', { amount: formatAmount(line.mine) })] : [])];
    return leader({ label: titleOf(entry, who, language), note: notes.join(', ') || undefined, value: formatAmount(line.month) });
  }).join('\n');
  return card({
    title: text('repeating.month_title'),
    body: `${leader({ label: text('repeating.month_household'), value: `CHF ${formatAmount(totals.household)}`, strong: true })}
${leader({ label: text('repeating.month_you'), value: `CHF ${formatAmount(totals.mine)}`, strong: true })}
${totals.estimate ? `<p class="hint">${esc(text('repeating.month_estimate'))}</p>` : ''}
${lines}
<p class="hint">${esc(text('repeating.month_hint'))}</p>`,
  });
}

/**
 * The entries that wait for an amount: one card, one form per entry with the
 * last amount as the suggestion. `waiting` is what the store returns. The
 * script is public/repeating-wait.js.
 */
export function waitingCard({ waiting, language }) {
  const text = key => t(language, key);
  if (waiting.length === 0) return '';
  const items = waiting.map(item => `<li class="wait-item" id="wait-${item.id}">
<p class="wait-title"><strong>${esc(item.purpose)}</strong></p>
<p class="hint">${esc(t(language, 'repeating.wait_due', { day: showDay(item.day, language, 'full') }))} ${esc(t(language, item.has_booked ? 'repeating.wait_last' : 'repeating.wait_first', { amount: formatAmount(item.amount) }))}${item.later > 0 ? ` ${esc(t(language, 'repeating.wait_later', { count: item.later }))}` : ''}</p>
<form class="wait-form" id="wait-form-${item.id}" novalidate data-id="${item.id}" data-version="${item.version}" data-due-day="${esc(item.due_day)}" data-msg-stale="${esc(text('repeating.stale'))}" data-msg-amount="${esc(text('error.expense.amount'))}"${formAttrs(language)}>
${field({ id: `wait_amount_${item.id}`, name: 'amount', label: text('repeating.wait_amount'), value: formatAmount(item.amount), extra: { inputmode: 'decimal', autocomplete: 'off', class: 'input-amount', 'aria-required': 'true' } })}
${bannerSlot()}
<div class="form-actions">${button({ label: text('repeating.wait_book'), type: 'submit' })}</div>
</form>
</li>`).join('\n');
  return card({ title: text('repeating.wait_title'), body: `<p class="hint">${esc(text('repeating.wait_intro'))}</p>\n<ul class="wait-list">\n${items}\n</ul>` });
}

/** The list. Running entries first, then the paused ones, then the ended ones. */
export function repeatingListPage({ member, language, version, nav, entries, members, waiting = [], totals = { household: 0, mine: 0, estimate: false, entries: [] }, booked = null, saved = false, base = '' }) {
  const text = key => t(language, key);
  const who = people({ members, viewer: member.id, language });
  const order = { active: 0, paused: 1, ended: 2 };
  const waitingIds = new Set(waiting.map(item => item.id));
  const sorted = [...entries].sort((a, b) => order[a.status] - order[b.status] || a.id - b.id);
  const actions = `<div class="btn-row">
${button({ label: text('repeating.new_expense'), href: `${base}/repeating/new?kind=expense` })}
${button({ label: text('repeating.new_settlement'), kind: 'secondary', href: `${base}/repeating/new?kind=settlement` })}
</div>`;
  const list = sorted.length
    ? `<ul class="rows" aria-label="${esc(text('repeating.list_label'))}">\n${sorted.map(e => row(e, { language, who, base, waits: waitingIds.has(e.id) })).join('\n')}\n</ul>`
    : empty({ title: text('repeating.empty_title'), text: text('repeating.empty_text') });
  return appPage({
    member,
    language,
    version,
    title: text('repeating.title'),
    current: 'more',
    header: { title: text('repeating.title'), back: '/more' },
    body: `${saved ? `${banner({ kind: 'info', text: text('repeating.saved') })}\n` : ''}${booked === null ? '' : `${banner({ kind: 'info', text: text(booked ? 'repeating.wait_done' : 'repeating.wait_already') })}\n`}${monthCard({ entries, totals, language, who })}
${waitingCard({ waiting, language })}
<p class="hint">${esc(text('repeating.intro'))}</p>
${actions}
${list}
<p><a href="${esc(base)}/year">${esc(text('year.title'))}</a></p>`,
    script: waiting.length > 0 ? 'repeating-wait.js' : [],
    nav,
  });
}

/** The form of a standing order. Its script is public/repeating.js. */
function settlementForm({ language, entry, members, today, base }) {
  const text = key => t(language, key);
  const named = new Set(entry ? [entry.from_member, entry.to_member] : []);
  const people2 = members.filter(m => m.active === 1 || named.has(m.id));
  const choices = selected => [{ value: '', label: text('settle.choose'), selected: !selected }, ...people2.map(m => ({ value: m.id, label: m.name, selected: m.id === selected }))];
  const way = entry?.way ?? 'twint';
  const ways = WAYS.map(key => `<button type="button" aria-pressed="${key === way}" data-way="${key}">${esc(t(language, `settle.way_${key}`))}</button>`).join('\n');
  const messages = [
    ['msg-amount', 'error.settlement.amount'],
    ['msg-from', 'error.settlement.from_member'],
    ['msg-to', 'error.settlement.to_member'],
    ['msg-repeat-first-day', 'error.repeat.first_day'],
    ['msg-repeat-last-day', 'error.repeat.last_day'],
    ['msg-repeat-day-of-month', 'error.repeat.day_of_month'],
    ['msg-repeat-interval', 'error.repeat.interval'],
    ['msg-repeat-weekend', 'error.repeat.weekend'],
    ['msg-stale', 'repeating.stale'],
    ['msg-reload', 'session.reload'],
  ].map(([name, key]) => ` data-${name}="${esc(text(key))}"`).join('');
  const left = card({
    body: `${field({ id: 'from_member', label: text('settle.from'), options: choices(entry?.from_member) })}
${field({ id: 'to_member', label: text('settle.to'), options: choices(entry?.to_member) })}
${field({ id: 'amount', label: text('settle.amount'), value: entry ? formatAmount(entry.amount) : '', extra: { inputmode: 'decimal', autocomplete: 'off', class: 'input-amount', 'aria-required': 'true' } })}
<div class="field" role="group" aria-labelledby="way-label">
<span class="field-label" id="way-label">${esc(text('settle.way'))}</span>
<div class="segmented">
${ways}
</div>
<input type="hidden" id="way" name="way" value="${esc(way)}">
<p class="field-error" id="way-error" aria-live="polite" hidden></p>
</div>
${field({ id: 'purpose', label: text('repeating.f_label'), value: entry?.purpose ?? '', hint: text('repeating.f_label_hint'), extra: { maxlength: 80, autocomplete: 'off' } })}`,
  });
  return `<form id="repeating-form" class="expense-form" novalidate data-repeating="settlement"${entry ? ` data-id="${entry.id}" data-version="${entry.version}"` : ''}${formAttrs(language)}${messages}>
<div class="form-cols">
<div class="col">${left}</div>
<div class="col">${scheduleCard({ language, entry, today })}</div>
</div>
${bannerSlot()}
<div class="form-actions">
${button({ label: text('expenses.cancel'), kind: 'quiet', href: `${base}/repeating${entry ? `/${entry.id}` : ''}` })}
${button({ label: text('expenses.save'), kind: 'primary', type: 'submit' })}
</div>
</form>`;
}

/** The form page for a new entry of `kind`. */
export function repeatingNewPage({ member, language, version, nav, timeZone, now, members, kind, openMonth, today, defaultSplit = null, source = null, scheduleStart = null, base = '' }) {
  const text = key => t(language, key);
  const active = members.filter(m => m.active === 1).length;
  const title = text(kind === 'settlement' ? 'repeating.new_title_settlement' : 'repeating.new_title_expense');
  let body;
  if (active < 2) {
    body = banner({ kind: 'info', text: text('repeating.few_members'), stack: true, action: { href: `${base}${peoplePath(member)}`, label: text('expenses.few_members_action') } });
  } else if (kind === 'settlement') {
    body = settlementForm({ language, entry: null, members, today, base });
  } else {
    body = expenseFormHtml({ member, language, timeZone, now, members, openMonth, expense: undefined, repeating: true, base, defaultSplit, source, scheduleStart });
  }
  return appPage({
    member,
    language,
    version,
    title,
    current: 'more',
    header: { title, back: '/repeating' },
    body,
    script: active < 2 ? [] : kind === 'settlement' ? 'repeating.js' : ['expense-form.js'],
    nav,
  });
}

/** The summary card: state, rhythm, next booking, and the buttons that change the state. */
function summaryCard({ entry, language, who }) {
  const text = key => t(language, key);
  const next = entry.status === 'ended'
    ? t(language, 'repeating.ended_on', { day: showDay(entry.last_day, language, 'full') })
    : entry.status === 'paused' ? '' : entry.next_due ? t(language, 'repeating.next_due', { day: showDay(entry.next_due, language, 'full') }) : t(language, 'repeating.no_next');
  const lines = [
    leader({ label: text('repeating.d_status'), value: statusText(language, entry.status) }),
    leader({ label: text('repeating.d_amount'), value: `CHF ${formatAmount(entry.amount)}` }),
    leader({ label: text('repeating.d_schedule'), value: scheduleText(entry, language) }),
    leader({ label: text('repeating.d_booked'), value: String(entry.booked) }),
  ];
  if (entry.weekend && entry.weekend !== 'on') lines.push(leader({ label: text('repeating.d_weekend'), value: weekendText(entry, language) }));
  if (entry.direct) lines.push(leader({ label: text('repeating.d_pay'), value: text('repeating.d_pay_direct') }));
  if (entry.kind === 'expense' && entry.period_of) lines.push(leader({ label: text('repeating.d_period_of'), value: t(language, entry.period_of === 'next' ? 'repeating.period_of_next' : 'repeating.period_of_same') }));
  if (entry.kind === 'expense' && entry.status === 'ended') {
    lines.push(`<p>${esc(describeSplit(entry.split, { who, language }))}</p>`);
    lines.push(leader({ label: text('expenses.f_category'), value: categoryText(language, entry.category) }));
  }
  const data = ` data-id="${entry.id}" data-version="${entry.version}"`;
  let actions = '';
  if (entry.status === 'active') {
    actions = `<form id="pause-form"${data}${formAttrs(language)} data-msg-stale="${esc(text('repeating.stale'))}">
${bannerSlot()}
<p class="hint">${esc(text('repeating.pause_hint'))}</p>
${button({ label: text('repeating.pause'), kind: 'secondary', type: 'submit' })}
</form>`;
  } else if (entry.status === 'paused') {
    actions = `<form id="resume-form"${data}${formAttrs(language)} data-msg-stale="${esc(text('repeating.stale'))}">
${bannerSlot()}
<p class="hint">${esc(text('repeating.resume_hint'))}</p>
${button({ label: text('repeating.resume'), kind: 'secondary', type: 'submit' })}
</form>`;
  }
  const end = entry.status === 'ended' ? '' : `\n${button({ label: text('repeating.end'), kind: 'danger', id: 'end-open' })}`;
  const notice = entry.status === 'ended' ? banner({ kind: 'info', text: text('repeating.ended_notice') })
    : entry.status === 'paused' ? banner({ kind: 'info', text: text('repeating.paused_notice') }) : '';
  return card({ title: titleOf(entry, who, language), body: `${notice}\n${lines.join('\n')}${entry.approx ? `\n<p class="hint">${esc(text('repeating.d_approx_value'))}</p>` : ''}${next ? `\n<p class="hint">${esc(next)}</p>` : ''}\n${actions}${end}` });
}

/** The dialog that asks for the last day before an entry ends for good. */
function endDialog({ entry, language, today }) {
  const text = key => t(language, key);
  return `<dialog class="dialog" id="end-dialog" aria-labelledby="end-title">
<form id="end-form" data-id="${entry.id}" data-version="${entry.version}"${formAttrs(language)} data-msg-stale="${esc(text('repeating.stale'))}">
<h2 class="dialog-title" id="end-title">${esc(text('repeating.end_title'))}</h2>
<p>${esc(text('repeating.end_text'))}</p>
${field({ id: 'end_day', name: 'day', label: text('repeating.end_day'), type: 'date', value: today, extra: { min: entry.first_day } })}
${bannerSlot()}
<div class="dialog-actions">
${button({ label: text('repeating.cancel'), kind: 'secondary', id: 'end-cancel' })}
${button({ label: text('repeating.end'), kind: 'danger-fill', type: 'submit' })}
</div>
</form>
</dialog>`;
}

/** What the entry has booked, newest first, as links to the expenses; a standing order's bookings are settlements and have no page of their own. */
function bookingsCard({ entry, bookings, language, base, who }) {
  const text = key => t(language, key);
  const shown = [...bookings].reverse().slice(0, 24);
  const items = shown.map(b => {
    const day = showDay(b.due_day, language, 'full');
    const mark = b.deleted ? ` <span class="hint">${esc(text('repeating.booking_deleted'))}</span>` : '';
    const part = b.member ? ` ${esc(who.name(b.member))}` : '';
    const link = entry.kind === 'expense' ? `<a href="${esc(base)}/expenses/${b.id}">${esc(day)}</a>${part}` : `<time datetime="${esc(b.due_day)}">${esc(day)}</time>`;
    return `<li>${link}${mark}</li>`;
  }).join('\n');
  const more = bookings.length > shown.length ? `<p class="hint">${esc(t(language, 'repeating.booking_more', { count: bookings.length - shown.length }))}</p>` : '';
  return card({ title: text('repeating.bookings_title'), body: bookings.length ? `<ul class="bookings">\n${items}\n</ul>\n${more}` : `<p>${esc(text('repeating.bookings_empty'))}</p>` });
}

/** The page of one entry. An ended one is read only. */
export function repeatingDetailPage({ member, language, version, nav, timeZone, now, members, entry, bookings, openMonth, today, saved = false, base = '' }) {
  const text = key => t(language, key);
  const who = people({ members, viewer: member.id, language });
  const editable = entry.status !== 'ended';
  const form = !editable ? ''
    : entry.kind === 'expense'
      ? expenseFormHtml({ member, language, timeZone, now, members, openMonth, expense: entry, repeating: true, base })
      : settlementForm({ language, entry, members, today, base });
  const scripts = editable ? [...(entry.kind === 'expense' ? ['expense-form.js'] : []), 'repeating.js'] : [];
  const title = titleOf(entry, who, language);
  return appPage({
    member,
    language,
    version,
    title,
    current: 'more',
    header: { title, back: '/repeating' },
    body: `${saved ? `${banner({ kind: 'info', text: text('repeating.saved') })}\n` : ''}<div class="page-grid">
<div class="col">
${summaryCard({ entry, language, who })}
${bookingsCard({ entry, bookings, language, base, who })}
</div>
<div class="col">
${form}
</div>
</div>
${editable ? endDialog({ entry, language, today }) : ''}`,
    script: scripts,
    nav,
  });
}
