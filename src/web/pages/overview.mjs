// The overview: the first page of the app. The balance receipt with the last
// five bookings at the left, "this month" and the recent changes at the right
// (from 64rem), and above them the onboarding card while the household is not
// set up yet.
import { formatAmount } from '../../../public/lib/money.js';
import { t } from '../../i18n/index.mjs';
import { addDays, localDate } from '../../cal/zone.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { CATEGORIES } from '../../store/expenses.mjs';
import { attrs, button, card, leader, peoplePath, receipt, rule } from './parts.mjs';
import { formatDate } from './dates.mjs';
import { categoryText } from './expenses.mjs';
import { balanceHead, balanceSentence, chf, dayDate, nameOf } from './money.mjs';

/** How many bookings the balance receipt lists. */
const LAST_BOOKINGS = 5;
/** How many changes the page lists. */
const CHANGES = 8;

/** The texts of a change of a booking, by what was changed and what was done: the second of each pair is for the person looking. */
const CHANGE_KEYS = {
  expense: {
    create: ['home.expense_create', 'home.expense_create_you'],
    update: ['home.expense_update', 'home.expense_update_you'],
    remove: ['home.expense_remove', 'home.expense_remove_you'],
    restore: ['home.expense_restore', 'home.expense_restore_you'],
  },
  settlement: {
    create: ['home.settlement_create', 'home.settlement_create_you'],
    update: ['home.settlement_update', 'home.settlement_update_you'],
    remove: ['home.settlement_remove', 'home.settlement_remove_you'],
    restore: ['home.settlement_restore', 'home.settlement_restore_you'],
  },
  start: { set: ['home.start_set', 'home.start_set_you'] },
};

/** The newest live expenses, across months, as far as `limit` reaches. */
function lastBookings(expenses, limit) {
  const found = [];
  for (const month of expenses.months()) {
    found.push(...expenses.list({ month }));
    if (found.length >= limit) break;
  }
  return found.slice(0, limit);
}

/** A day as a row of the receipt writes it: today and yesterday in words, the rest as a date. */
function dayLabel(day, { today, language, timeZone }) {
  if (day === today) return t(language, 'home.today');
  if (day === addDays(today, -1)) return t(language, 'home.yesterday');
  return formatDate(dayDate(day), language, timeZone, 'row');
}

/** The onboarding card: three steps, each a link to the page that does it. Done steps say so. */
function onboarding({ member, language, steps, base }) {
  const text = key => t(language, key);
  const items = steps.map((step, i) => `<li class="step"${attrs({ 'data-done': String(step.done) })}>
<a class="step-link" href="${esc(base + step.href)}">
<span class="step-mark" aria-hidden="true">${step.done ? icon('<path d="m5 12 5 5 9-10"></path>', 16) : i + 1}</span>
<span class="step-text"><span class="step-title">${esc(text(step.title))}</span><span class="step-hint">${esc(text(step.hint))}</span></span>${step.done ? `<span class="sr-only">${esc(text('home.step_done'))}</span>` : ''}
</a>
</li>`).join('\n');
  return card({
    title: t(language, 'home.hello', { name: member.name }),
    body: `<p>${esc(text('home.onboarding_intro'))}</p>\n<ol class="steps" aria-label="${esc(text('home.steps_label'))}">\n${items}\n</ol>`,
  });
}

/**
 * The balance receipt: the sentence, the last bookings and the two ways on.
 * It has no total: the bookings run across months and would not add up to
 * one, and "This month" has the month's total.
 */
function balanceReceipt({ member, language, timeZone, now, members, balances, bookings, today, base }) {
  const text = key => t(language, key);
  const name = nameOf(members, member, language);
  const rows = bookings.length
    ? bookings.map(b => leader({
      label: b.purpose,
      note: t(language, 'home.booking_note', { who: name(b.paid_by), when: dayLabel(b.day, { today, language, timeZone }) }),
      value: formatAmount(b.amount),
    })).join('\n')
    : `<p class="hint">${esc(text('home.no_bookings'))}</p>`;
  return receipt({
    label: text('home.balance_title'),
    meta: formatDate(now, language, timeZone, 'monthShort'),
    body: `${balanceHead(balanceSentence({ language, viewer: member, members, balances }), language)}
${rule()}
${rows}
${rule()}
<div class="btn-row">
${button({ label: text('home.settle'), href: `${base}/settle` })}
${button({ label: text('home.all_expenses'), kind: 'secondary', href: `${base}/expenses` })}
</div>`,
  });
}

/** "This month": the total, what each person paid, and the categories as bars. */
function monthCard({ member, language, timeZone, now, members, totals, base }) {
  const text = key => t(language, key);
  const name = nameOf(members, member, language);
  const body = totals.total === 0 && totals.byCategory.length === 0
    ? `<p>${esc(text('home.month_empty'))}</p>`
    : `${leader({ label: text('home.month_total'), value: chf(totals.total), strong: true })}
<p class="eyebrow">${esc(text('home.paid_by'))}</p>
${totals.byMember.map(row => leader({ label: name(row.member), value: formatAmount(row.paid) })).join('\n')}
<p class="eyebrow">${esc(text('home.by_category'))}</p>
<div class="bars">
${totals.byCategory.map(row => `<div class="bar"><span class="bar-label">${esc(categoryText(language, CATEGORIES.includes(row.category) ? row.category : 'other'))}</span><span class="bar-value">${esc(formatAmount(row.amount))}</span><meter aria-hidden="true"${attrs({ min: 0, max: Math.max(totals.total, row.amount, 1), value: Math.max(row.amount, 0) })}></meter></div>`).join('\n')}
</div>`;
  const yearLink = `<p><a href="${esc(base)}/year">${esc(text('year.title'))}</a></p>`;
  return card({ title: `${text('home.month_title')} · ${formatDate(now, language, timeZone, 'month')}`, body: `${body}\n${yearLink}` });
}

/** One recent change as a sentence: who did what to which booking. A change by the person looking says "you". */
function changeSentence(op, { member, language, members }) {
  const keys = CHANGE_KEYS[op.entity]?.[op.action];
  if (!keys) return null;
  const snapshot = op.after ?? op.before ?? {};
  const mine = op.by === member.id;
  const values = {
    name: members.find(m => m.id === op.by)?.name ?? t(language, 'home.someone'),
    what: snapshot.purpose ?? '',
    amount: Number.isSafeInteger(snapshot.amount) ? formatAmount(snapshot.amount) : '',
  };
  return t(language, keys[mine ? 1 : 0], values);
}

/** "Recent changes", newest first, each a link to the booking it is about. */
function changesCard({ member, language, timeZone, members, ops, base }) {
  const text = key => t(language, key);
  const items = ops.map(op => {
    const sentence = changeSentence(op, { member, language, members });
    const href = op.entity === 'expense' ? `${base}/expenses/${op.entity_id}` : `${base}/settle`;
    const link = op.entity === 'start' ? esc(sentence) : `<a href="${esc(href)}">${esc(sentence)}</a>`;
    return `<li class="change">${link}<span class="change-when">${esc(formatDate(new Date(op.at), language, timeZone, 'rowTime'))}</span></li>`;
  });
  return card({
    title: text('home.changes_title'),
    body: items.length ? `<ul class="changes">\n${items.join('\n')}\n</ul>` : `<p>${esc(text('home.changes_empty'))}</p>`,
  });
}

/** The overview page. `stores` and `nav` come from the dispatcher, like everything else a handler gets. */
export function overviewPage({ member, language, version, timeZone, now, nav, stores, base = '' }) {
  const members = stores.members.list();
  const balances = stores.ledger.balances();
  const today = localDate(now, timeZone);
  const totals = stores.ledger.monthTotals(today.slice(0, 7));
  const bookings = lastBookings(stores.expenses, LAST_BOOKINGS);
  const ops = stores.ledger.recent(40).filter(op => CHANGE_KEYS[op.entity]?.[op.action]).slice(0, CHANGES);
  const active = members.filter(m => m.active === 1).length;
  const hasBooking = stores.expenses.months().length > 0;
  const setUp = active >= 2 && hasBooking;
  const steps = [
    { href: peoplePath(member), title: 'home.step_members', hint: 'home.step_members_hint', done: active >= 2 },
    { href: '/more/start', title: 'home.step_start', hint: 'home.step_start_hint', done: stores.household.start().balances.length > 0 },
    { href: '/expenses/new', title: 'home.step_expense', hint: 'home.step_expense_hint', done: hasBooking },
  ];
  // Nobody to split with: the card says how to start, and a balance of one person ("you are even") would be a lie.
  const alone = active < 2;
  const body = alone ? onboarding({ member, language, steps, base }) : `${setUp ? '' : onboarding({ member, language, steps, base })}
<div class="page-grid">
<div class="col">
${balanceReceipt({ member, language, timeZone, now, members, balances, bookings, today, base })}
</div>
<div class="col">
${monthCard({ member, language, timeZone, now, members, totals, base })}
${changesCard({ member, language, timeZone, members, ops, base })}
</div>
</div>`;
  return appPage({
    member,
    language,
    version,
    title: t(language, 'nav.overview'),
    current: 'overview',
    exact: true,
    header: { title: t(language, 'nav.overview'), date: formatDate(now, language, timeZone, 'header') },
    body,
    nav,
  });
}
