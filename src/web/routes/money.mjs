// The money routes: the statement page, the settlement API, the export page
// and the three downloads.
//
// - GET  /settle                          the statement and the settlements (`?undo=<id>` offers an undo, `?saved=1` says "Saved", with `?closed=YYYY-MM` it adds that the payment moved to the open month, `?pay=<member>&amount=<Rappen>` opens the dialog for a payment, as the QR bill page links to it)
// - GET  /api/balance                     who owes whom in the open month: the balances and the payments that settle them
// - POST /api/settlements                 record one (201, or 200 for a repeat of the same client id)
// - PUT  /api/settlements/:id             change one
// - POST /api/settlements/:id/remove      delete one softly
// - POST /api/settlements/:id/restore     bring a deleted one back
// - GET  /more/export                     the download links
// - GET  /export/expenses.csv, /export/settlements.csv, /export/hushaut.json
//
// The store checks every field and answers a wrong one with an error the
// dispatcher turns into 400, 404 or 409, so a handler here only passes on
// what it was given.
import { localDate } from '../../cal/zone.mjs';
import { expensesCsv, settlementsCsv } from '../../export/csv.mjs';
import { download, json, page } from '../answers.mjs';
import { exportPage, settlePage } from '../pages/money.mjs';
import { className } from '../store-errors.mjs';

/** The settlement `?undo=` names, when it is there and deleted: `{ id, version }`, else null. */
function undoTarget(stores, query) {
  const wanted = query.get('undo');
  if (!/^[1-9][0-9]{0,14}$/.test(wanted ?? '')) return null;
  try {
    const row = stores.settlements.get(Number(wanted));
    return row.deleted_at ? { id: row.id, version: row.version } : null;
  } catch (err) {
    if (className(err) === 'NotFoundError') return null;
    throw err;
  }
}

/** The context of a write: who did it and when. */
const writer = ({ member, now }) => ({ by: member.id, now });

/** The file name of a download: what it is and the day it was made, in the household's zone. */
const fileName = (what, ext, { now, timeZone }) => `hushaut-${what}-${localDate(now, timeZone)}.${ext}`;

/** The month after `?closed=`, or null: only a valid month before the open one is shown, anything else is ignored. */
function closedMonth(query, stores) {
  const month = query.get('closed') ?? '';
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month < stores.household.get().open_month ? month : null;
}

/** The payment `?pay=<member>&amount=<Rappen>` asks the dialog to open with, or null for anything else. The dialog still checks everything when it is saved. */
function payTarget(query, stores, viewer) {
  const to = /^[1-9][0-9]{0,14}$/.test(query.get('pay') ?? '') ? Number(query.get('pay')) : null;
  const amount = /^[1-9][0-9]{0,8}$/.test(query.get('amount') ?? '') ? Number(query.get('amount')) : null;
  if (to === null || amount === null || amount > 10_000_000 || to === viewer) return null;
  return stores.members.list().some(m => m.id === to && m.active === 1) ? { to, amount } : null;
}

export const routes = [
  {
    // The two numbers the statement page leads with, as JSON (whole Rappen, positive = the others owe that member).
    method: 'GET',
    path: '/api/balance',
    handler: ({ stores }) => json(200, {
      month: stores.household.get().open_month,
      balances: stores.ledger.balances().map(b => ({ member: b.member, balance: b.balance })),
      transfers: stores.ledger.transfers().map(t => ({ from: t.from, to: t.to, amount: t.amount })),
    }),
  },
  { method: 'GET', path: '/settle', handler: ctx => page(settlePage({ ...ctx, undo: undoTarget(ctx.stores, ctx.query), saved: ctx.query.get('saved') === '1', closed: closedMonth(ctx.query, ctx.stores), pay: payTarget(ctx.query, ctx.stores, ctx.member.id) })) },
  {
    method: 'POST',
    path: '/api/settlements',
    handler: ctx => {
      const { settlement, created } = ctx.stores.settlements.create(ctx.body, writer(ctx));
      return json(created ? 201 : 200, settlement);
    },
  },
  { method: 'PUT', path: '/api/settlements/:id', handler: ctx => json(200, ctx.stores.settlements.update(ctx.params.id, ctx.body, writer(ctx))) },
  { method: 'POST', path: '/api/settlements/:id/remove', handler: ctx => json(200, ctx.stores.settlements.remove(ctx.params.id, ctx.body, writer(ctx))) },
  { method: 'POST', path: '/api/settlements/:id/restore', handler: ctx => json(200, ctx.stores.settlements.restore(ctx.params.id, ctx.body, writer(ctx))) },
  { method: 'GET', path: '/more/export', handler: ctx => page(exportPage(ctx)) },
  {
    method: 'GET',
    path: '/export/expenses.csv',
    handler: ctx => {
      const labels = {
        id: ctx.t('export.col_id'),
        date: ctx.t('export.col_date'),
        purpose: ctx.t('export.col_purpose'),
        category: ctx.t('export.col_category'),
        paid_by: ctx.t('export.col_paid_by'),
        amount: ctx.t('export.col_amount'),
        split: ctx.t('export.col_split'),
        share: name => ctx.t('export.col_share', { name }),
        period_from: ctx.t('export.col_period_from'),
        period_to: ctx.t('export.col_period_to'),
        // The words the pages use, so that a German file does not say `groceries`.
        category_name: key => ctx.t(`expenses.cat_${key}`),
        mode_name: key => ctx.t(`expenses.mode_${key}`),
      };
      return download('text/csv', fileName('expenses', 'csv', ctx), expensesCsv(ctx.stores.exporter.data(), labels));
    },
  },
  {
    method: 'GET',
    path: '/export/settlements.csv',
    handler: ctx => {
      const labels = {
        id: ctx.t('export.col_id'),
        date: ctx.t('export.col_date'),
        from: ctx.t('export.col_from'),
        to: ctx.t('export.col_to'),
        amount: ctx.t('export.col_amount'),
        way: ctx.t('export.col_way'),
        way_name: key => ctx.t(`settle.way_${key}`),
      };
      return download('text/csv', fileName('settlements', 'csv', ctx), settlementsCsv(ctx.stores.exporter.data(), labels));
    },
  },
  {
    method: 'GET',
    path: '/export/hushaut.json',
    handler: ctx => download('application/json', fileName('export', 'json', ctx), JSON.stringify(ctx.stores.exporter.data(), null, 2)),
  },
];
