// The people: the pages of the settings below "more" and the API calls that
// change the person's own details and how the books start. Who is in the
// household (inviting, roles, removing) is the administrators' page, in
// admin.mjs, and the start of a household is in welcome.mjs.
import { localDate } from '../../cal/zone.mjs';
import { json, page } from '../answers.mjs';
import { routePaths } from '../pages/more.mjs';
import { membersPage, privacyPage, profilePage, startPage } from '../pages/people.mjs';

/** The write context of the person who is looking. */
const by = ({ member, now }) => ({ by: member.id, now });

export const routes = [
  {
    // What a client that is not a browser needs to know before it books: the
    // household, its zone and today in it, who the caller is and who is in it.
    // Fields are picked one by one, so no address and no role leave with it.
    method: 'GET',
    path: '/api/household',
    handler: ctx => {
      const { household, members } = ctx.stores;
      const { id, name, start_month: start, open_month: open } = household.get();
      return json(200, {
        household: { id, name, start_month: start, open_month: open },
        currency: 'CHF',
        time_zone: ctx.timeZone,
        today: localDate(ctx.now, ctx.timeZone),
        me: ctx.member.id,
        members: members.list().map(m => ({ id: m.id, name: m.name, short: m.short, active: m.active === 1 })),
        // The standard split as it applies today: `percent` (member id to whole percent) only for a percent split that still fits the active members.
        default_split: (({ mode, percent, fell_back: fellBack, version }) => ({ mode, percent, fell_back: fellBack, version }))(household.defaultSplit()),
      });
    },
  },
  {
    method: 'GET',
    path: '/more/members',
    handler: ctx => page(membersPage({ ...ctx, members: ctx.stores.members.list().filter(m => m.active) })),
  },
  {
    method: 'GET',
    path: '/more/profile',
    // The member of the request has no version; the form needs the stored one.
    handler: ctx => page(profilePage({
      ...ctx,
      member: (state => ({ ...ctx.stores.members.get(ctx.member.id), picture_source: ctx.stores.pictures.source(ctx.member.id), signin_picture: state.enabled, signin_outcome: state.outcome }))(ctx.stores.pictures.signInState(ctx.member.id)),
      saved: ctx.query.get('saved') === '1',
    })),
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
    method: 'PUT',
    path: '/api/members/me',
    handler: ctx => {
      const updated = ctx.stores.members.update(ctx.member.id, ctx.body, by(ctx));
      return json(200, { name: updated.name, short: updated.short, language: updated.language, version: updated.version });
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
