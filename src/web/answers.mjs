// What a route handler returns. Only the dispatcher writes to the socket, so
// a handler hands back one of these and every answer leaves through send(),
// with the same headers. The kinds are page, json, redirect, download and image.

const BRAND = Symbol('hushaut answer');

const make = fields => Object.freeze({ [BRAND]: true, ...fields });

/** True for what page(), json(), redirect() and download() made. */
export const isAnswer = value => Boolean(value && value[BRAND]);

/** An HTML page. */
export const page = (html, status = 200) => make({ kind: 'page', status, html: String(html) });

/** A JSON answer. */
export const json = (status, value) => make({ kind: 'json', status, value });

/** True when `text` holds no control character. */
const printable = text => [...text].every(c => c.codePointAt(0) > 0x1f && c.codePointAt(0) !== 0x7f);

/**
 * A redirect, 303 by default so that the browser follows it with a GET. The
 * target is a path of this site: a value that could point elsewhere (a host,
 * a backslash, a control character) is a bug in the handler and throws.
 */
export function redirect(location, status = 303) {
  if (typeof location !== 'string' || !/^\/(?![/\\])/.test(location) || !printable(location)) throw new TypeError('redirect needs a path of this site');
  return make({ kind: 'redirect', status, location });
}

/**
 * A file the browser saves: `type` is a media type, `name` a plain file name,
 * `body` a string or a Buffer.
 */
export function download(type, name, body) {
  if (!/^[a-z]+\/[a-z0-9.+-]+$/.test(type)) throw new TypeError('download needs a media type');
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) throw new TypeError('download needs a plain file name');
  return make({ kind: 'download', status: 200, type, name, body });
}

/**
 * A picture of a member: `bytes` of a media type the store sniffed itself.
 * `etag` is the digest the store keeps with it. `immutable` says the address
 * carries that digest, so the browser may keep the answer for good: a new
 * picture then has a new address. With `unchanged` the answer is the 304 for a
 * browser that already holds this version, with no body.
 */
export function image(type, bytes, { etag, immutable = false, unchanged = false }) {
  if (!/^image\/(?:jpeg|png|webp)$/.test(type)) throw new TypeError('image needs a media type of a picture the app stores');
  if (!/^[0-9a-f]{16}$/.test(etag)) throw new TypeError('image needs the etag the store gave');
  return make({ kind: 'image', status: unchanged ? 304 : 200, type, bytes: unchanged ? Buffer.alloc(0) : bytes, etag, immutable });
}
