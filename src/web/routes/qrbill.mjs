// The QR bill for a payment between two members.
//
// - GET /settle/qr?to=<member>&amount=<CHF>   the page; the amount is optional (everything owed)
//
// It is a read, and it answers 404 for every reason there is nothing to pay
// (see `accounts.open`), so the page tells nobody whether somebody has an
// account. Each person gets a few requests a minute: drawing a code is cheap,
// but the page holds an IBAN and has no reason to be asked in a loop.
import { localDate, localTime } from '../../cal/zone.mjs';
import { parseAmount } from '../../../public/lib/money.js';
import { t } from '../../i18n/index.mjs';
import { page } from '../answers.mjs';
import { allowed } from '../limit.mjs';
import { qrBillBusyPage, qrBillPage } from '../pages/qrbill.mjs';
import { NotFoundError, ValidationError } from '../../store/errors.mjs';

/** A member id from the query: a plain positive number, or null. */
const idOf = text => (/^[1-9][0-9]{0,14}$/.test(text ?? '') ? Number(text) : null);

export const routes = [
  {
    method: 'GET',
    path: '/settle/qr',
    handler: ctx => {
      const { stores, member, query, now, timeZone } = ctx;
      if (!allowed(stores, member.id, now)) return page(qrBillBusyPage(ctx), 429);
      const to = idOf(query.get('to'));
      if (to === null) throw new NotFoundError();
      const typed = query.get('amount');
      const rappen = typed === null || typed.trim() === '' ? null : parseAmount(typed);
      const creditor = stores.members.list().find(m => m.id === to);
      let bill;
      let error = null;
      try {
        if (typed !== null && typed.trim() !== '' && rappen === null) throw new ValidationError('amount', 'error.account.amount');
        bill = stores.accounts.bill({ creditor: to, debtor: member.id, amount: rappen });
      } catch (err) {
        if (!(err instanceof ValidationError) || err.field !== 'amount') throw err;
        // A refused amount shows the form again, with the sum that is owed and no code.
        bill = { owed: stores.accounts.open(to, member.id).owed };
        error = t(ctx.language, err.key);
      }
      const month = localDate(now, timeZone).slice(0, 7);
      const asOf = { day: localDate(now, timeZone), time: localTime(now, timeZone) };
      return page(qrBillPage({ ...ctx, creditor, bill, typed: typed ?? '', error, month, asOf }));
    },
  },
];
