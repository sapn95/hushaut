// The receipt photo of an expense, and reading it with the operator's model.
//
// - GET    /expenses/:id/receipt        the photo, for any member of the household
// - PUT    /api/expenses/:id/receipt    set or replace it (`{ image, version }`)
// - DELETE /api/expenses/:id/receipt    remove it for good (`{ version }`)
// - POST   /api/receipt/read            ask the model what a photo says (`{ image }`); 404 unless RECEIPT_MODEL_URL and RECEIPT_MODEL are set
//
// The browser scales the photo to 1600 pixels and sends it as base64 in a JSON
// body, like the member pictures. The store checks the size and the kind and
// reads the dimensions from the header; nothing here decodes an image. Nothing
// here logs a photo, its size, the model's answer or the model's address.
import { localDate } from '../../cal/zone.mjs';
import { NotFoundError } from '../../store/errors.mjs';
import { RECEIPT_MAX, checkReceipt } from '../../store/receipts.mjs';
import { image, json } from '../answers.mjs';
import { decode } from './picture.mjs';

const writer = ({ member, now }) => ({ by: member.id, now });

/** The body limit of an upload: the base64 of the biggest photo, and a little for the JSON around it. */
export const RECEIPT_BODY_LIMIT = Math.ceil(RECEIPT_MAX / 3) * 4 + 1024;

/** Whether the browser's `If-None-Match` names this version. */
const holds = (header, etag) => String(header ?? '').split(',').some(tag => tag.trim().replace(/^W\//, '') === `"${etag}"`);

/** The status and the text key of a reading that did not work, by its reason. Each key is written out, for the i18n test. */
const READ_FAILED = {
  busy: [429, 'receipt.read_busy'],
  timeout: [504, 'receipt.read_timeout'],
  unavailable: [502, 'receipt.read_unavailable'],
  unusable: [502, 'receipt.read_unusable'],
  // The client went away: nobody reads this answer, but the dispatcher still wants one.
  cancelled: [503, 'receipt.read_unavailable'],
};

/** The photo as a caller sees it after a write: no bytes. */
const shown = ({ etag, type, size, width, height }) => ({ etag, type, size, width, height });

export const routes = [
  {
    method: 'GET',
    path: '/expenses/:id/receipt',
    handler: ctx => {
      // The store looks in this household only: an expense of another one is a 404 like an id that does not exist.
      const found = ctx.stores.receipts.get(ctx.params.id);
      if (!found) throw new NotFoundError();
      return image(found.type, found.bytes, {
        etag: found.etag,
        // Never cached for good, unlike a member's picture: a receipt can show card or loyalty numbers, and a removal or a deactivation must reach the browser at its next look.
        immutable: false,
        unchanged: holds(ctx.req.headers['if-none-match'], found.etag),
      });
    },
  },
  {
    method: 'PUT',
    path: '/api/expenses/:id/receipt',
    limit: RECEIPT_BODY_LIMIT,
    handler: ctx => {
      const saved = ctx.stores.receipts.set(ctx.params.id, { bytes: decode(ctx.body.image, 'error.receipt.type'), version: ctx.body.version }, writer(ctx));
      return json(200, { receipt: shown(saved.receipt), version: saved.version, changed: saved.changed });
    },
  },
  {
    method: 'DELETE',
    path: '/api/expenses/:id/receipt',
    handler: ctx => json(200, ctx.stores.receipts.remove(ctx.params.id, { version: ctx.body.version }, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/receipt/read',
    limit: RECEIPT_BODY_LIMIT,
    handler: async ctx => {
      // Without the two variables there is nothing to ask, and the page has no button.
      if (!ctx.receiptReader) throw new NotFoundError();
      const bytes = decode(ctx.body.image, 'error.receipt.type');
      // The same checks as an upload, before the photo goes anywhere.
      const checked = checkReceipt(bytes);
      const { open_month: openMonth } = ctx.stores.household.get();
      // A client that disconnects while the model works drops its job. The socket outlives a request on a kept-alive connection, so the listener is taken off again.
      const gone = new AbortController();
      const socket = ctx.req.socket;
      const onClose = () => gone.abort();
      socket?.once('close', onClose);
      let done;
      try {
        done = await ctx.receiptReader.read(checked.bytes, { today: localDate(ctx.now, ctx.timeZone), earliest: `${openMonth}-01` }, { key: ctx.member.id, signal: gone.signal });
      } finally {
        socket?.off('close', onClose);
      }
      if (done.ok) return json(200, { values: done.values });
      const [status, key] = READ_FAILED[done.reason];
      return json(status, { error: ctx.t(key), reason: done.reason });
    },
  },
];
