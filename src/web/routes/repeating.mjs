// Repeating entries and the year view.
//
// - GET  /repeating, /repeating/new?kind=, /repeating/:id   list, form, one entry
// - POST /api/repeating                                      make one
// - PUT  /api/repeating/:id                                  change one
// - POST /api/repeating/:id/pause, /resume, /end             change its state
// - GET  /year?year=YYYY                                     the year view
//
// A GET never books. What fell due is booked at start and every hour by the
// timer in bin/hushaut.mjs, and here right after a write that can make
// something due (a new entry with a first day in the past, a changed
// entry, a resumed one). The log line holds counts only.
import { localDate } from '../../cal/zone.mjs';
import { json, page } from '../answers.mjs';
import { repeatingDetailPage, repeatingListPage, repeatingNewPage } from '../pages/repeating.mjs';
import { yearPage } from '../pages/year.mjs';

const writer = ({ member, now }) => ({ by: member.id, now });

/** The year `?year=` names, else the current one. Anything but four digits is left to the store to refuse. */
const yearOf = ({ query, now, timeZone }) => {
  const asked = query.get('year');
  return asked === null || asked === '' ? Number(localDate(now, timeZone).slice(0, 4)) : Number(asked);
};

/** Books what is due after a write, and says how many in the log. Returns the entry as it stands afterwards. */
function bookAfter(ctx, id) {
  const done = ctx.stores.repeating.bookDue(writer(ctx));
  if (done.booked.length || done.blocked.length) ctx.log(`repeating: ${done.booked.length} booked, ${done.blocked.length} blocked after a change`);
  return ctx.stores.repeating.get(id);
}

export const routes = [
  {
    method: 'GET',
    path: '/repeating',
    handler: ctx => page(repeatingListPage({ ...ctx, entries: ctx.stores.repeating.list(), members: ctx.stores.members.list(), saved: ctx.query.get('saved') === '1' })),
  },
  {
    method: 'GET',
    path: '/repeating/new',
    handler: ctx => page(repeatingNewPage({
      ...ctx,
      members: ctx.stores.members.list(),
      kind: ctx.query.get('kind') === 'settlement' ? 'settlement' : 'expense',
      openMonth: ctx.stores.household.get().open_month,
      today: localDate(ctx.now, ctx.timeZone),
    })),
  },
  {
    method: 'GET',
    path: '/repeating/:id',
    handler: ctx => page(repeatingDetailPage({
      ...ctx,
      entry: ctx.stores.repeating.get(ctx.params.id),
      bookings: ctx.stores.repeating.bookings(ctx.params.id),
      members: ctx.stores.members.list(),
      openMonth: ctx.stores.household.get().open_month,
      today: localDate(ctx.now, ctx.timeZone),
      saved: ctx.query.get('saved') === '1',
    })),
  },
  {
    method: 'POST',
    path: '/api/repeating',
    handler: ctx => {
      const { entry, created } = ctx.stores.repeating.create(ctx.body, writer(ctx));
      return json(created ? 201 : 200, created ? bookAfter(ctx, entry.id) : entry);
    },
  },
  {
    method: 'PUT',
    path: '/api/repeating/:id',
    handler: ctx => {
      const entry = ctx.stores.repeating.update(ctx.params.id, ctx.body, writer(ctx));
      return json(200, bookAfter(ctx, entry.id));
    },
  },
  { method: 'POST', path: '/api/repeating/:id/pause', handler: ctx => json(200, ctx.stores.repeating.pause(ctx.params.id, ctx.body, writer(ctx))) },
  {
    method: 'POST',
    path: '/api/repeating/:id/resume',
    handler: ctx => {
      const entry = ctx.stores.repeating.resume(ctx.params.id, ctx.body, writer(ctx));
      return json(200, bookAfter(ctx, entry.id));
    },
  },
  { method: 'POST', path: '/api/repeating/:id/end', handler: ctx => json(200, ctx.stores.repeating.end(ctx.params.id, ctx.body, writer(ctx))) },
  {
    method: 'GET',
    path: '/year',
    handler: ctx => page(yearPage({ ...ctx, view: ctx.stores.ledger.yearView(yearOf(ctx), { now: ctx.now }), members: ctx.stores.members.list() })),
  },
];
