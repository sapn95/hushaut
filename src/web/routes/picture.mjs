// The pictures of the members, shown instead of the initials.
//
// - GET    /members/:id/picture     the picture, for any member of the household
// - PUT    /api/picture             the picture of the person asking
// - DELETE /api/picture             remove their own
// - PUT    /api/picture/signin      switch the sign-in picture on or off for the person asking
// - DELETE /api/members/:id/picture an administrator removes anybody's
//
// The browser scales the picture to 256 pixels and sends it as base64 in a
// JSON body, like every other write, which keeps the one body reader and the
// same-origin rules. The store checks the size and sniffs the type; nothing
// here decodes an image. Nothing here logs a picture, its size or its type.
import { image, json } from '../answers.mjs';
import { NotFoundError, ValidationError } from '../../store/errors.mjs';
import { PICTURE_MAX } from '../../store/pictures.mjs';

const by = ({ member, now }) => ({ by: member.id, now });

/** The body limit of an upload: the base64 of the biggest picture, and a little for the JSON around it. */
export const PICTURE_BODY_LIMIT = Math.ceil(PICTURE_MAX / 3) * 4 + 1024;

/** Strict base64, as `btoa` writes it: the alphabet, a length in whole groups of four, padding only at the end. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The bytes of a base64 text from the body, or a ValidationError on `image` with `key` (the receipt route passes its own). */
export function decode(text, key = 'error.picture.type') {
  if (typeof text !== 'string' || text === '' || !BASE64.test(text)) throw new ValidationError('image', key);
  return Buffer.from(text, 'base64');
}

/** Whether the browser's `If-None-Match` names this version. */
const holds = (header, etag) => String(header ?? '').split(',').some(tag => tag.trim().replace(/^W\//, '') === `"${etag}"`);

export const routes = [
  {
    method: 'GET',
    path: '/members/:id/picture',
    handler: ctx => {
      // The store looks in this household only, so a member of another one has no picture here.
      const found = ctx.stores.pictures.get(ctx.params.id);
      if (!found) throw new NotFoundError();
      return image(found.type, found.bytes, {
        etag: found.etag,
        // The pages write the digest into the address; a bare address is checked every time.
        immutable: ctx.query.get('v') === found.etag,
        unchanged: holds(ctx.req.headers['if-none-match'], found.etag),
      });
    },
  },
  {
    method: 'PUT',
    path: '/api/picture',
    limit: PICTURE_BODY_LIMIT,
    handler: ctx => {
      const saved = ctx.stores.pictures.set(ctx.member.id, decode(ctx.body.image), by(ctx));
      return json(200, { picture: saved.etag });
    },
  },
  {
    method: 'DELETE',
    path: '/api/picture',
    handler: ctx => json(200, { removed: ctx.stores.pictures.remove(ctx.member.id, by(ctx)).removed }),
  },
  {
    // The switch of the option's picture (SIGNIN_PICTURE). It is harmless while the option is off: nothing is fetched then.
    method: 'PUT',
    path: '/api/picture/signin',
    handler: ctx => json(200, ctx.stores.pictures.useSignIn(ctx.member.id, ctx.body.enabled, by(ctx))),
  },
  {
    method: 'DELETE',
    path: '/api/members/:id/picture',
    admin: true,
    handler: ctx => json(200, { removed: ctx.stores.pictures.remove(ctx.params.id, by(ctx)).removed }),
  },
];
