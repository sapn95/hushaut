// The people: the pages of the settings below "more" and the API calls that
// change who is in the household and how the books start. The sign-up and
// the claim of an existing member are in welcome.mjs.
import { json, page } from '../answers.mjs';
import { routePaths } from '../pages/more.mjs';
import { membersPage, privacyPage, profilePage, startPage } from '../pages/people.mjs';

/** The write context of the person who is looking. */
const by = ({ member, now }) => ({ by: member.id, now });

/**
 * The ids of everybody who appears in a booking, deleted ones included, or in
 * the start balance. The store refuses to remove them, so the page does not
 * offer it. The history is not read here: the store's own refusal covers a
 * person who only ever acted.
 */
function usedIds(stores) {
  const data = stores.exporter.data({ includeDeleted: true });
  const used = new Set(data.start.balances.map(row => row.member));
  for (const expense of data.expenses) {
    used.add(expense.paid_by);
    if (expense.created_by !== null) used.add(expense.created_by);
    for (const share of expense.shares) used.add(share.member);
  }
  for (const settlement of data.settlements) {
    used.add(settlement.from_member);
    used.add(settlement.to_member);
    if (settlement.created_by !== null) used.add(settlement.created_by);
  }
  return used;
}

export const routes = [
  {
    method: 'GET',
    path: '/more/members',
    handler: ctx => page(membersPage({ ...ctx, members: ctx.stores.members.list().filter(m => m.active), used: usedIds(ctx.stores) })),
  },
  {
    method: 'GET',
    path: '/more/profile',
    // The member of the request has no version; the form needs the stored one.
    handler: ctx => page(profilePage({ ...ctx, member: ctx.stores.members.get(ctx.member.id), saved: ctx.query.get('saved') === '1' })),
  },
  {
    method: 'GET',
    path: '/more/start',
    handler: ctx => {
      const { household, members } = ctx.stores;
      const start = household.start();
      const asked = new Set(start.balances.map(row => row.member));
      const { open_month: open, start_month: first } = household.get();
      return page(startPage({ ...ctx, members: members.list().filter(m => m.active || asked.has(m.id)), start, locked: open !== first }));
    },
  },
  {
    method: 'GET',
    path: '/more/privacy',
    handler: async ctx => page(privacyPage({ ...ctx, hasExport: (await routePaths()).includes('/more/export') })),
  },
  {
    method: 'POST',
    path: '/api/members/add',
    handler: ctx => {
      const added = ctx.stores.members.add(ctx.body, by(ctx));
      return json(201, { id: added.id, name: added.name, short: added.short, language: added.language });
    },
  },
  {
    method: 'PUT',
    path: '/api/members/me',
    handler: ctx => {
      const updated = ctx.stores.members.update(ctx.member.id, ctx.body, by(ctx));
      return json(200, { name: updated.name, short: updated.short, language: updated.language, version: updated.version });
    },
  },
  {
    // "This is not me": the address of this sign-in no longer belongs to the
    // member. The member stays and can be claimed again.
    method: 'POST',
    path: '/api/members/detach',
    handler: ctx => {
      ctx.stores.members.detach(ctx.email, by(ctx));
      return json(200, {});
    },
  },
  {
    method: 'POST',
    path: '/api/members/:id/remove',
    handler: ctx => {
      // Removing yourself would cut off the sign-in you are using. The page
      // does not offer it, and the call says no.
      if (ctx.params.id === ctx.member.id) return json(409, { error: ctx.t('members.remove_self'), field: 'member' });
      ctx.stores.members.remove(ctx.params.id, by(ctx));
      return json(200, { id: ctx.params.id });
    },
  },
  {
    method: 'PUT',
    path: '/api/start',
    handler: ctx => {
      const start = ctx.stores.household.setStart(ctx.body, by(ctx));
      return json(200, { start_month: start.start_month, balances: Object.fromEntries(start.balances.map(row => [String(row.member), row.amount])) });
    },
  },
];
