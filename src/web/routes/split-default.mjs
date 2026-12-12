// The standard split of the household.
//
// - GET /more/split       the page
// - PUT /api/split-default  save it (`{ version, mode: 'equal' }` or `{ version, mode: 'percent', percent }`)
//
// Any member may save it. The store checks every field and the version.
import { json, page } from '../answers.mjs';
import { splitDefaultPage } from '../pages/split-default.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/more/split',
    handler: ctx => page(splitDefaultPage({ ...ctx, members: ctx.stores.members.list().filter(m => m.active === 1), split: ctx.stores.household.defaultSplit() })),
  },
  {
    method: 'PUT',
    path: '/api/split-default',
    handler: ctx => json(200, ctx.stores.household.setDefaultSplit(ctx.body, { by: ctx.member.id, now: ctx.now })),
  },
];
