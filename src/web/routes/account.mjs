// The payee account of the person asking, for the QR bill.
//
// - GET  /more/account         the page, with their own details
// - PUT  /api/account          set or replace them (`{ version, iban, name, street, number, postal_code, town, country }`)
// - POST /api/account/remove   remove them (`{ version }`)
//
// There is no read of an account as JSON: the owner sees it on the page and
// somebody who owes them sees it on the bill page (routes/qrbill.mjs), and
// nothing else. The answers carry the new version and no account.
import { json, page } from '../answers.mjs';
import { accountPage } from '../pages/account.mjs';

const writer = ({ member, now }) => ({ by: member.id, now });

export const routes = [
  {
    method: 'GET',
    path: '/more/account',
    handler: ctx => page(accountPage({ ...ctx, own: ctx.stores.accounts.own(writer(ctx)), saved: ctx.query.get('saved') === '1', removed: ctx.query.get('removed') === '1' })),
  },
  { method: 'PUT', path: '/api/account', handler: ctx => json(200, ctx.stores.accounts.set(ctx.body, writer(ctx))) },
  { method: 'POST', path: '/api/account/remove', handler: ctx => json(200, ctx.stores.accounts.remove(ctx.body, writer(ctx))) },
];
