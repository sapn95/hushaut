// The month close.
//
// - GET  /close         the page (`?closed=1` and `?reopened=1` say what was just done)
// - POST /api/close     close the open month: `{ month }`, the month the page showed
// - POST /api/reopen    open the latest closed month again: `{ month }`, the month that is open now
//
// Any member may close or reopen, as any member may book. The store checks
// the month (a 409 when it is not the open one any more), the clock and the
// rules of a reopen, so a handler here only passes on what it was given.
import { json, page } from '../answers.mjs';
import { closePage } from '../pages/close.mjs';

const writer = ({ member, now }) => ({ by: member.id, now });

export const routes = [
  {
    method: 'GET',
    path: '/close',
    handler: ctx => {
      const asked = ctx.query.get('closed') === '1' ? 'closed' : ctx.query.get('reopened') === '1' ? 'reopened' : null;
      return page(closePage({ ...ctx, state: ctx.stores.close.state(ctx), members: ctx.stores.members.list(), notice: asked }));
    },
  },
  {
    method: 'POST',
    path: '/api/close',
    handler: ctx => {
      // What fell due is booked first, so that the balance that is carried over holds it.
      const done = ctx.stores.repeating.bookDue(writer(ctx));
      if (done.booked.length || done.blocked.length) ctx.log(`repeating: ${done.booked.length} booked, ${done.blocked.length} blocked before a close`);
      return json(200, ctx.stores.close.close(ctx.body, writer(ctx)));
    },
  },
  { method: 'POST', path: '/api/reopen', handler: ctx => json(200, ctx.stores.close.reopen(ctx.body, writer(ctx))) },
];
