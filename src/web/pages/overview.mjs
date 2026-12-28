// The overview: the first page of the app. The balance receipt with the last
// five bookings at the left, "this month" and the recent changes at the right
// (from 64rem), and above them the onboarding card while the household is not
// set up yet.
import { formatAmount } from '../../../public/lib/money.js';
import { viaNote } from '../../../public/lib/list-meta.js';
import { t } from '../../i18n/index.mjs';
import { addDays, localDate } from '../../cal/zone.mjs';
import { weekStart } from '../../cal/week.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { CATEGORIES } from '../../store/expenses.mjs';
import { attrs, button, card, leader, peoplePath, receipt, rule } from './parts.mjs';
import { formatDate } from './dates.mjs';
import { categoryText } from './expenses.mjs';
import { standing } from '../../store/budgets.mjs';
import { choresCard } from './chores-parts.mjs';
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
  budget: {
    set: ['home.budget_set', 'home.budget_set_you'],
    clear: ['home.budget_clear', 'home.budget_clear_you'],
  },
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

/**
 * The rows of the category bars: every category that has spending or a budget
 * in force, the biggest spending first and then by the order of the list.
 * `view` is what `budgets.view` returns. A category of an older release that
 * has spending but is not in the list shows as "other", as it always did.
 */
function categoryRows(totals, view) {
  const rows = new Map(view.filter(row => row.budget !== null).map(row => [row.category, { category: row.category, spent: 0, budget: row.budget }]));
  for (const { category, amount } of totals.byCategory) {
    const key = CATEGORIES.includes(category) ? category : 'other';
    const row = rows.get(key) ?? { category: key, spent: 0, budget: view.find(v => v.category === key)?.budget ?? null };
    row.spent += amount;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.spent - a.spent || CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
}

/**
 * One bar. Without a budget it is as it has always been: the amount and a bar
 * of the month's total. With one the bar is the share of the budget used, it
 * changes state from 80 percent (`warn`) and past 100 (`over`), and a line of
 * words says what is left or by how much it is exceeded, so the state is never
 * told by colour alone.
 */
function categoryBar(row, { language, total }) {
  const text = (key, values) => t(language, key, values);
  const label = esc(categoryText(language, row.category));
  const value = `<span class="bar-value">${esc(formatAmount(row.spent))}</span>`;
  if (row.budget === null) {
    return `<div class="bar"><span class="bar-label">${label}</span>${value}<meter aria-hidden="true"${attrs({ min: 0, max: Math.max(total, row.spent, 1), value: Math.max(row.spent, 0) })}></meter></div>`;
  }
  const { state, left, over } = standing(row.spent, row.budget);
  const words = [text('home.budget_of', { budget: formatAmount(row.budget) }), state === 'over' ? text('home.budget_over', { amount: formatAmount(over) }) : text('home.budget_left', { amount: formatAmount(left) })];
  if (state === 'warn') words.push(text('home.budget_warn'));
  return `<div class="bar bar-${state}"><span class="bar-label">${label}</span>${value}<meter aria-hidden="true"${attrs({ min: 0, max: row.budget, value: Math.min(Math.max(row.spent, 0), row.budget) })}></meter><span class="bar-state">${esc(words.join(' \u00b7 '))}</span></div>`;
}

/** "This month": the total, what each person paid, and the categories as bars, with their budgets. */
function monthCard({ member, language, timeZone, now, members, totals, budgets, base }) {
  const text = key => t(language, key);
  const name = nameOf(members, member, language);
  const rows = categoryRows(totals, budgets);
  const body = totals.total === 0 && rows.length === 0
    ? `<p>${esc(text('home.month_empty'))}</p>`
    : `${leader({ label: text('home.month_total'), value: chf(totals.total), strong: true })}
<p class="eyebrow">${esc(text('home.paid_by'))}</p>
${totals.byMember.map(row => leader({ label: name(row.member), value: formatAmount(row.paid) })).join('\n')}
<p class="eyebrow">${esc(text('home.by_category'))}</p>
<div class="bars">
${rows.map(row => categoryBar(row, { language, total: totals.total })).join('\n')}
</div>`;
  const links = `<p><a href="${esc(base)}/budgets">${esc(text('budget.manage'))}</a></p>\n<p><a href="${esc(base)}/year">${esc(text('year.title'))}</a></p>`;
  return card({ title: `${text('home.month_title')} · ${formatDate(now, language, timeZone, 'month')}`, body: `${body}\n${links}` });
}

/** How many items the shopping card names before it says "and n more". */
const LIST_ITEMS = 5;

/** "Shopping list": how many items are still to buy, the first few of them, and the way to the list. `items` are the open ones, oldest first. */
function listCard({ language, count, items = [], base }) {
  const text = key => t(language, key);
  const sentence = count === 0 ? text('home.list_none') : count === 1 ? text('home.list_one') : t(language, 'home.list_many', { count });
  const shown = items.slice(0, LIST_ITEMS);
  const peek = shown.length === 0 ? '' : `<ul class="list-peek">${shown.map(item => `<li>${esc(item.text)}${item.note ? ` <span class="hint">${esc(item.note)}</span>` : ''}</li>`).join('')}</ul>${count > shown.length ? `<p class="hint">${esc(t(language, 'home.list_more', { count: count - shown.length }))}</p>` : ''}`;
  return card({
    title: text('home.list_title'),
    body: `<p>${esc(sentence)}</p>\n${peek}\n<div class="btn-row">${button({ label: text('home.list_open'), kind: 'secondary', href: `${base}/list` })}</div>`,
  });
}

/**
 * "Fixed costs waiting": the entries whose due day waits for an amount, each a
 * link to its form on the fixed-costs page with the last amount as the hint.
 * Nothing is shown when nothing waits.
 */
function waitingCard({ language, waiting, base, today, timeZone }) {
  if (waiting.length === 0) return '';
  const text = key => t(language, key);
  // Each row is a link of its own with the room of a touch target, and the amount sits on a line of its own so that it never breaks in the middle.
  const items = waiting.map(item => `<li><a class="wait-link" href="${esc(base)}/repeating#wait-${item.id}"><span>${esc(t(language, 'home.fixed_row', { purpose: item.purpose, day: dayLabel(item.day, { today, language, timeZone }) }))}</span> <span class="hint">${esc(t(language, item.has_booked ? 'home.fixed_suggest' : 'home.fixed_first', { amount: formatAmount(item.amount) }))}</span></a></li>`).join('\n');
  return card({ title: text('home.fixed_title'), body: `<ul class="wait-links">\n${items}\n</ul>` });
}

/** One recent change as a sentence: who did what to which booking. A change by the person looking says "you". */
function changeSentence(op, { member, language, members }) {
  const keys = CHANGE_KEYS[op.entity]?.[op.action];
  if (!keys) return null;
  const snapshot = op.after ?? op.before ?? {};
  const mine = op.by === member.id;
  const values = {
    name: members.find(m => m.id === op.by)?.name ?? t(language, 'home.someone'),
    what: op.entity === 'budget' ? categoryText(language, snapshot.category) : snapshot.purpose ?? '',
    amount: Number.isSafeInteger(snapshot.amount) ? formatAmount(snapshot.amount) : '',
  };
  return t(language, keys[mine ? 1 : 0], values) + viaNote(op.via);
}

/** "Recent changes", newest first, each a link to the booking it is about. */
function changesCard({ member, language, timeZone, members, ops, base }) {
  const text = key => t(language, key);
  const items = ops.map(op => {
    const sentence = changeSentence(op, { member, language, members });
    const href = op.entity === 'expense' ? `${base}/expenses/${op.entity_id}` : op.entity === 'budget' ? `${base}/budgets` : `${base}/settle`;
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
  const budgets = stores.budgets.view(today.slice(0, 7));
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
  // The chores need nobody to split with either, so the card is on the page of a person on their own as well.
  const chores = choresCard({ language, member, members, board: stores.chores.board(weekStart(today)), base, timeZone });
  // The list needs nobody to split with, so a person on their own gets the way to it too.
  const openItems = stores.list.list().filter(item => !item.done);
  const waiting = alone ? [] : stores.repeating.waiting({ now });
  const body = alone ? `${onboarding({ member, language, steps, base })}\n${chores}\n${listCard({ language, count: openItems.length, items: openItems, base })}` : `${setUp ? '' : onboarding({ member, language, steps, base })}
<div class="page-grid overview-grid">
<div class="col">
${balanceReceipt({ member, language, timeZone, now, members, balances, bookings, today, base })}
</div>
<div class="col">
<div class="chores-first">${chores}</div>
${waitingCard({ language, waiting, base, today, timeZone })}
${listCard({ language, count: openItems.length, items: openItems, base })}
${monthCard({ member, language, timeZone, now, members, totals, budgets, base })}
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
