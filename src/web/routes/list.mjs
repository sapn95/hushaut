// The shopping list of a household.
//
// - GET  /list                     the page ("?removed=<id>" offers the undo of that removal)
// - GET  /api/list                 the items and the suggestions
// - POST /api/list                 add an item (`{ text, note }`); 201 when it is new, 200 when it was listed already.
//                                  `reopen_version` (optional) reopens a checked item only at that version
// - PUT  /api/list/:id             change the text and the note (`{ text, note, version }`)
// - POST /api/list/:id/check       put it in the cart (`{ version }`), and `/uncheck`
// - POST /api/list/:id/remove      take it off the list (`{ version }`), and `/restore`
// - POST /api/list/clear-done      remove every checked item in one step
//
// Any member may do all of it, as any member may book an expense. The store
// checks every field and the version, so a handler here only passes on what it
// was given. A GET changes nothing.
import { NotFoundError } from '../../store/errors.mjs';
import { json, page } from '../answers.mjs';
import { listPage } from '../pages/list.mjs';

/** What a write needs to know about who is acting and when. */
const writer = ({ member, now, via }) => ({ by: member.id, now, via });

/** The id after `?removed=`, or null. Anything else is ignored: the page is only a read. */
const removedId = query => (/^[1-9][0-9]{0,14}$/.test(query.get('removed') ?? '') ? Number(query.get('removed')) : null);

export const routes = [
  {
    method: 'GET',
    path: '/list',
    handler: ctx => {
      const { stores, query } = ctx;
      let removed = null;
      const id = removedId(query);
      if (id) {
        try {
          const stored = stores.list.get(id);
          if (stored.removed) removed = stored;
        } catch (err) {
          if (!(err instanceof NotFoundError)) throw err;
        }
      }
      return page(listPage({ ...ctx, items: stores.list.list(), suggestions: stores.list.suggestions(), members: stores.members.list(), removed }));
    },
  },
  {
    method: 'GET',
    path: '/api/list',
    handler: ctx => json(200, { items: ctx.stores.list.list(), suggestions: ctx.stores.list.suggestions() }),
  },
  {
    method: 'POST',
    path: '/api/list',
    handler: ctx => {
      const { item, created } = ctx.stores.list.add(ctx.body, writer(ctx));
      return json(created ? 201 : 200, item);
    },
  },
  {
    method: 'POST',
    path: '/api/list/clear-done',
    handler: ctx => json(200, ctx.stores.list.clearDone(writer(ctx))),
  },
  {
    method: 'PUT',
    path: '/api/list/:id',
    handler: ctx => json(200, ctx.stores.list.update(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/list/:id/check',
    handler: ctx => json(200, ctx.stores.list.check(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/list/:id/uncheck',
    handler: ctx => json(200, ctx.stores.list.uncheck(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/list/:id/remove',
    handler: ctx => json(200, ctx.stores.list.remove(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/list/:id/restore',
    handler: ctx => json(200, ctx.stores.list.restore(ctx.params.id, ctx.body, writer(ctx))),
  },
];
