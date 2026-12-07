// The budgets of a household.
//
// - GET /budgets       the page: one row per category, with the amount from the month shown
// - PUT /api/budgets   set the amounts from a month on (`{ month, items: [{ category, amount, version }] }`)
//
// Any member may set a budget, as any member may book an expense. The store
// checks every field and the version of each category, so a handler here only
// passes on what it was given.
import { json, page } from '../answers.mjs';
import { budgetsPage } from '../pages/budgets.mjs';

export const routes = [
  { method: 'GET', path: '/budgets', handler: ctx => page(budgetsPage({ ...ctx, saved: ctx.query.get('saved') === '1' })) },
  {
    method: 'PUT',
    path: '/api/budgets',
    handler: ctx => json(200, ctx.stores.budgets.set(ctx.body, { by: ctx.member.id, now: ctx.now })),
  },
];
