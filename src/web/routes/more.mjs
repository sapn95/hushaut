// GET /more : the links to the settings pages, install hints, reset, version.
import { page } from '../answers.mjs';
import { morePage, routePaths } from '../pages/more.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/more',
    handler: async ctx => {
      const { stores } = ctx;
      const members = stores.members.list().filter(m => m.active).map(m => m.name);
      const { start_month: startMonth, open_month: openMonth } = stores.household.get();
      return page(morePage({ ...ctx, paths: await routePaths(), facts: { name: ctx.member.name, members, startMonth, openMonth, splitMode: stores.household.defaultSplit().mode, accountSet: stores.accounts.own({ by: ctx.member.id, now: ctx.now }).account !== null } }));
    },
  },
];
