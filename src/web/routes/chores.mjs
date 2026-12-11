// Chores and waste collection days.
//
// - GET  /chores                      the week page ("?stale=1" says a write found the chore changed)
// - GET  /chores/manage               add, change, pause, delete and restore
// - GET  /api/chores                  this week's and next week's board and the collection days
// - POST /api/chores                  add a chore (`{ name, note, members, start_week }`), 201
// - PUT  /api/chores/:id              change it (`{ name, note, members, version }`)
// - POST /api/chores/:id/pause        `{ version }`, and `/resume`, `/remove`, `/restore`
// - POST /api/chores/:id/week         `{ week, action, to, version }`: done, undone, handover, unhandover, skip, unskip
// - POST /api/waste                   add a collection (`{ kind, label, day, every_weeks, until_day }`), 201
// - PUT  /api/waste/:id               change it (plus `version`)
// - POST /api/waste/:id/remove        `{ version }`, and `/restore`
//
// Any active member may do all of it, as with the shopping list. The store
// checks every field and the version; a handler only passes on what it was
// given. A GET changes nothing.
import { addDays, localDate } from '../../cal/zone.mjs';
import { weekStart } from '../../cal/week.mjs';
import { json, page } from '../answers.mjs';
import { choresPage, WASTE_DAYS } from '../pages/chores.mjs';
import { choresManagePage } from '../pages/chores-manage.mjs';

const writer = ({ member, now }) => ({ by: member.id, now });

/** The boards of this week and the next, and the coming collection days. */
function weekData({ stores, now, timeZone }) {
  const today = localDate(now, timeZone);
  const week = weekStart(today);
  return {
    week,
    board: stores.chores.board(week),
    next_week: addDays(week, 7),
    preview: stores.chores.board(addDays(week, 7)),
    waste: stores.waste.days({ from: today, to: addDays(today, WASTE_DAYS - 1) }),
  };
}

export const routes = [
  {
    method: 'GET',
    path: '/chores',
    handler: ctx => {
      const { board, preview, waste } = weekData(ctx);
      return page(choresPage({ ...ctx, members: ctx.stores.members.list(), board, preview, waste, stale: ctx.query.get('stale') === '1' }));
    },
  },
  {
    method: 'GET',
    path: '/chores/manage',
    handler: ctx => {
      const { stores, now } = ctx;
      return page(choresManagePage({
        ...ctx,
        members: stores.members.list(),
        chores: stores.chores.list({ now }),
        removedChores: stores.chores.list({ now, removed: true }).slice(0, 10),
        waste: stores.waste.list(),
        removedWaste: stores.waste.list({ removed: true }).slice(0, 10),
      }));
    },
  },
  {
    method: 'GET',
    path: '/api/chores',
    handler: ctx => json(200, weekData(ctx)),
  },
  {
    method: 'POST',
    path: '/api/chores',
    handler: ctx => json(201, ctx.stores.chores.create(ctx.body, writer(ctx))),
  },
  {
    method: 'PUT',
    path: '/api/chores/:id',
    handler: ctx => json(200, ctx.stores.chores.update(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/chores/:id/pause',
    handler: ctx => json(200, ctx.stores.chores.pause(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/chores/:id/resume',
    handler: ctx => json(200, ctx.stores.chores.resume(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/chores/:id/remove',
    handler: ctx => json(200, ctx.stores.chores.remove(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/chores/:id/restore',
    handler: ctx => json(200, ctx.stores.chores.restore(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/chores/:id/week',
    handler: ctx => json(200, ctx.stores.chores.mark(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/waste',
    handler: ctx => json(201, ctx.stores.waste.create(ctx.body, writer(ctx))),
  },
  {
    method: 'PUT',
    path: '/api/waste/:id',
    handler: ctx => json(200, ctx.stores.waste.update(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/waste/:id/remove',
    handler: ctx => json(200, ctx.stores.waste.remove(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/waste/:id/restore',
    handler: ctx => json(200, ctx.stores.waste.restore(ctx.params.id, ctx.body, writer(ctx))),
  },
];
