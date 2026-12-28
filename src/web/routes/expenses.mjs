// The expense pages and the API behind them. A GET reads and never writes:
// the "Deleted. Undo" line of the list is made from a stored row, not from
// anything the address changes.
import { NotFoundError } from '../../store/errors.mjs';
import { localDate } from '../../cal/zone.mjs';
import { json, page, redirect } from '../answers.mjs';
import { expenseDetailPage } from '../pages/expense-detail.mjs';
import { expenseFormPage, fewMembersPage } from '../pages/expense-form.mjs';
import { expensesPage } from '../pages/expenses.mjs';
import { CATEGORIES } from '../../store/expenses.mjs';
import { cleanText, isLocked } from '../../store/shared.mjs';

/** What a write needs to know about who is acting and when. */
const writer = ({ member, now, via }) => ({ by: member.id, now, via });

/** A query value that is there and not empty, or undefined. An empty `?category=` means no filter. */
const given = (query, name) => query.get(name) || undefined;

/** Whether the page was reached by a save (`?saved=1`). Reading it changes nothing. */
const wasSaved = query => query.get('saved') === '1';

/**
 * What `?purpose=` and `?category=` put into the form of a new expense, as the
 * shopping list does for a trip: a clean purpose of at most 80 characters and
 * a category of the list. A value that is not one is left out, never an error,
 * because the page is only a read and the person still looks at the form
 * before saving.
 */
function prefillOf(query) {
  const purpose = cleanText(query.get('purpose'), 80) ?? '';
  const category = CATEGORIES.includes(query.get('category')) ? query.get('category') : '';
  return { purpose, category };
}

/**
 * The checked shopping-list items `?finish=3.5.9` names, as ids. A value that is
 * not such a list is no list, never an error (the page is a read). The ids are
 * only carried to the form: the store takes off the ones that are still checked
 * when the expense is saved.
 */
function finishOf(query) {
  const asked = query.get('finish') ?? '';
  if (!/^[1-9][0-9]{0,14}(\.[1-9][0-9]{0,14}){0,299}$/.test(asked)) return [];
  return [...new Set(asked.split('.').map(Number))];
}

/** How many checked items stayed on the list after a save (`?left=2`), or 0. Anything else is ignored: the page is only a read. */
const leftOf = query => (/^[1-9][0-9]{0,2}$/.test(query.get('left') ?? '') ? Number(query.get('left')) : 0);

/** The id after `?deleted=`, or null. Anything else is ignored: the page is only a read. */
const deletedId = query => (/^[1-9][0-9]{0,14}$/.test(query.get('deleted') ?? '') ? Number(query.get('deleted')) : null);

/**
 * One expense for the JSON reads, field by field: a column added to the store
 * reaches a client only when it is named here. No receipt (a photo is a route
 * of its own) and no retry key.
 */
const expenseOut = e => ({
  id: e.id,
  amount: e.amount,
  purpose: e.purpose,
  day: e.day,
  category: e.category,
  paid_by: e.paid_by,
  split: e.split,
  period: e.period,
  shares: e.shares.map(s => (s.days === undefined ? { member: s.member, amount: s.amount } : { member: s.member, amount: s.amount, days: s.days })),
  repeating_id: e.repeating_id,
  due_day: e.due_day,
  version: e.version,
  created_by: e.created_by,
  created_at: e.created_at,
  deleted_at: e.deleted_at,
});

export const routes = [
  {
    // The month's live expenses as the page lists them (the same store call,
    // the same `month` and `category` rules). No receipt: a photo is a route of its own.
    method: 'GET',
    path: '/api/expenses',
    handler: ({ stores, query, now, timeZone }) => {
      const month = given(query, 'month') ?? localDate(now, timeZone).slice(0, 7);
      return json(200, { month, expenses: stores.expenses.list({ month, category: given(query, 'category') }).map(expenseOut) });
    },
  },
  {
    method: 'GET',
    path: '/api/expenses/:id',
    handler: ({ stores, params }) => json(200, expenseOut(stores.expenses.get(params.id))),
  },
  {
    method: 'GET',
    path: '/expenses',
    handler: ctx => {
      const { stores, query, member, now, timeZone } = ctx;
      const month = given(query, 'month') ?? localDate(now, timeZone).slice(0, 7);
      const category = given(query, 'category');
      // An invalid month or category is the store's ValidationError, which the
      // dispatcher shows as the "request not possible" page.
      const rows = stores.expenses.list({ month, category });
      const months = stores.expenses.months();
      let undone = null;
      const id = deletedId(query);
      if (id) {
        try {
          const stored = stores.expenses.get(id);
          if (stored.deleted_at) undone = stored;
        } catch (err) {
          if (!(err instanceof NotFoundError)) throw err;
        }
      }
      return page(expensesPage({
        ...ctx,
        month,
        category,
        rows,
        members: stores.members.list(),
        bounds: { start: stores.household.get().start_month, oldest: months.at(-1), newest: months[0] },
        undone,
        saved: wasSaved(query),
        member,
      }));
    },
  },
  {
    method: 'GET',
    path: '/expenses/new',
    handler: ctx => {
      const members = ctx.stores.members.list();
      if (members.filter(m => m.active === 1).length < 2) return page(fewMembersPage(ctx));
      // `?shared=1` and `?shared=none` come from /share: a shared item the worker took, or one it did not. Anything else is no marker.
      const marker = ctx.query.get('shared');
      return page(expenseFormPage({ ...ctx, members, openMonth: ctx.stores.household.get().open_month, shared: marker === '1' || marker === 'none' ? marker : null, prefill: prefillOf(ctx.query), defaultSplit: ctx.stores.household.defaultSplit(), finish: finishOf(ctx.query) }));
    },
  },
  {
    method: 'GET',
    path: '/expenses/:id',
    handler: ctx => {
      const { stores, params } = ctx;
      const expense = stores.expenses.get(params.id);
      return page(expenseDetailPage({
        ...ctx,
        expense,
        history: stores.expenses.history(params.id),
        saved: wasSaved(ctx.query),
        members: stores.members.list(),
        locked: isLocked(expense.day, stores.household.get().open_month),
        photo: stores.receipts.meta(expense.id),
        uploadFailed: ctx.query.get('receipt') === 'failed',
        stayed: leftOf(ctx.query),
      }));
    },
  },
  {
    method: 'GET',
    path: '/expenses/:id/edit',
    handler: ctx => {
      const { stores, params } = ctx;
      const expense = stores.expenses.get(params.id);
      const openMonth = stores.household.get().open_month;
      // Nothing to edit on a deleted expense or one in a closed month: its page says why.
      if (expense.deleted_at || isLocked(expense.day, openMonth)) return redirect(`${ctx.base}/expenses/${expense.id}`);
      return page(expenseFormPage({ ...ctx, expense, members: stores.members.list(), openMonth, receipt: stores.receipts.meta(expense.id), lockedPayer: stores.expenses.partOf(expense.id) !== 0 }));
    },
  },
  {
    method: 'POST',
    path: '/api/expenses',
    handler: ctx => {
      const { expense, created, finished } = ctx.stores.expenses.create(ctx.body, writer(ctx));
      return json(created ? 201 : 200, finished === undefined ? expense : { ...expense, finished });
    },
  },
  {
    method: 'PUT',
    path: '/api/expenses/:id',
    handler: ctx => json(200, ctx.stores.expenses.update(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/expenses/:id/remove',
    handler: ctx => json(200, ctx.stores.expenses.remove(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/expenses/:id/restore',
    handler: ctx => json(200, ctx.stores.expenses.restore(ctx.params.id, ctx.body, writer(ctx))),
  },
];
