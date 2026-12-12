// Web Push: the page where a person switches notifications on for this
// browser and chooses the kinds, and the API behind it.
//
// - GET    /more/notifications       the page
// - GET    /api/push                 `{ on, devices, kinds }` (`on`: the server has VAPID keys)
// - PUT    /api/push/kinds           `{ kinds: { expense: true, ... } }`
// - POST   /api/push/subscription    `{ endpoint, keys: { p256dh, auth } }`, 200; 409 `error.push.off` without keys on the server
// - POST   /api/push/check           `{ endpoint }`: `{ subscribed, elsewhere }`: whether that browser is this person's here, or is held by somebody else or in another household
// - DELETE /api/push/subscription    `{ endpoint }`: forgets that browser when it is this person's
//
// Every route is for the person asking, about their own browsers and kinds, in
// the household of the path. The dispatcher has already refused an inactive
// member and checked the same-origin rules, as for every write. No answer and
// no log line holds an endpoint or a key.
import { ConflictError } from '../../store/errors.mjs';
import { json, page } from '../answers.mjs';
import { notificationsPage } from '../pages/notifications.mjs';

const by = ({ member, now }) => ({ by: member.id, now });

/** What the page and the API say about the state: the kinds, and how many browsers this person has. */
const state = ctx => ({ on: ctx.push.on, devices: ctx.stores.push.count(ctx.member.id), kinds: ctx.stores.push.kinds(ctx.member.id) });

export const routes = [
  {
    method: 'GET',
    path: '/more/notifications',
    handler: ctx => page(notificationsPage({ ...ctx, ...state(ctx), publicKey: ctx.push.on ? ctx.push.publicKey : '' })),
  },
  {
    method: 'GET',
    path: '/api/push',
    handler: ctx => json(200, state(ctx)),
  },
  {
    method: 'PUT',
    path: '/api/push/kinds',
    handler: ctx => json(200, { kinds: ctx.stores.push.setKinds(ctx.body, by(ctx)) }),
  },
  {
    method: 'POST',
    path: '/api/push/subscription',
    handler: ctx => {
      // Without keys on the server nothing could ever be sent, so a subscription would only be stored for nothing.
      if (!ctx.push.on) throw new ConflictError('push', 'error.push.off');
      return json(200, ctx.stores.push.subscribe(ctx.body, by(ctx)));
    },
  },
  {
    method: 'POST',
    path: '/api/push/check',
    handler: ctx => json(200, ctx.stores.push.has(ctx.body, by(ctx))),
  },
  {
    method: 'DELETE',
    path: '/api/push/subscription',
    handler: ctx => json(200, ctx.stores.push.unsubscribe(ctx.body, by(ctx))),
  },
];
