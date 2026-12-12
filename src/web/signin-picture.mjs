// The picture of the account a person signs in with, as an option that is off
// by default (`SIGNIN_PICTURE=1`). Once a day per member, after a page of the
// app was opened, the server asks the Access identity endpoint of the team
// with that member's own `CF_Authorization` cookie, takes a picture address
// from what the identity provider passed along, fetches the picture and keeps
// it next to the member's own upload (the upload wins; see
// `src/store/pictures.mjs`).
//
// This is a request from the server to an address that comes out of a token,
// so it is built as narrowly as it can be:
//
// - The cookie goes to one address only, the identity endpoint of the team
//   domain from the configuration. It never goes to the picture host.
// - The picture address is not fetched as given. Its host must be one of two
//   fixed names, it must be https without credentials or a port, and the
//   address that is fetched is built again from its path. Because the host is a
//   name in a short fixed list that belongs to Google and GitHub, nobody who
//   can write a claim can point the server at a private or loopback address,
//   which is why the resolved address is not looked at a second time. A
//   check of the resolved address would only add a race between the lookup
//   and the connection.
// - A redirect is followed only to the same host, to an address that passes the
//   same check, and at most twice. The picture request carries no cookie and
//   no credentials.
// - Every answer is read with a size limit applied while reading, under a
//   short timeout, and the picture goes through the same checks as an upload.
//
// A failure is silent for the person while it happens, and is one log line with
// a fixed label and no address, no query and no personal data. How the last try
// ended is kept per member as one word of a small fixed set (`outcome`) and
// shown on the profile page.
import { PICTURE_MAX } from '../store/pictures.mjs';

/** The only hosts a picture is fetched from. */
export const PICTURE_HOSTS = Object.freeze({ google: 'lh3.googleusercontent.com', github: 'avatars.githubusercontent.com' });

/** How long one request may take, reading the answer included. */
const TIMEOUT_MS = 5000;

/** The most an identity answer may hold: 64 KiB. It is a few hundred bytes in practice. */
const IDENTITY_MAX = 64 * 1024;

/** A member's picture is asked for at most once in this time: a day. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** How many redirects of the picture host are followed. */
const MAX_REDIRECTS = 2;

/** What a picture address may hold in its path: the characters Google and GitHub use. */
const SAFE_PATH = /^\/[A-Za-z0-9_\-/.=]{1,500}$/;

/** A GitHub account picture lives at `/u/<numeric id>`. */
const GITHUB_PATH = /^\/u\/[1-9][0-9]{0,15}$/;

/** What a cookie value of Access looks like: a JWT, so base64url groups and dots. */
const COOKIE_VALUE = /^[A-Za-z0-9._~+/-]{1,8192}=*$/;

/** A step that went wrong; `label` is fixed text fit for the log. */
class Failure extends Error {
  constructor(label) {
    super(label);
    this.label = label;
  }
}

/** The value of the `CF_Authorization` cookie in a `Cookie` header, or null when it is missing or does not look like a token. */
export function accessCookie(header) {
  for (const part of String(header ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === 'CF_Authorization') {
      const value = rest.join('=');
      return COOKIE_VALUE.test(value) ? value : null;
    }
  }
  return null;
}

/**
 * The address to fetch for a picture address from a claim, or null when it is
 * not one we fetch. https, no credentials, no port, one of the two hosts, a
 * path of the right shape. The query and the fragment are dropped, and the
 * size is asked for in the way each host documents: `=s256-c` for Google
 * (any size suffix the claim carries is replaced), `?s=256` for GitHub.
 */
export function checkedPictureUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!SAFE_PATH.test(url.pathname)) return null;
  if (url.hostname === PICTURE_HOSTS.google) return `https://${PICTURE_HOSTS.google}${url.pathname.replace(/=[A-Za-z0-9-]+$/, '')}=s256-c`;
  if (url.hostname === PICTURE_HOSTS.github && GITHUB_PATH.test(url.pathname)) return `https://${PICTURE_HOSTS.github}${url.pathname}?s=256`;
  return null;
}

/** The first of `values` that is a non-empty string, the first element of an array included. */
const firstText = (...values) => values.flat().find(v => typeof v === 'string' && v !== '');

/**
 * The picture address to fetch for an identity, or null. The parsing is
 * tolerant, because where an identity provider's claims end up depends on how
 * it is set up: a generic OIDC provider passes them under `oidc_fields` or
 * `custom`. A claim `picture` (Google) is used as an address. For GitHub there
 * is no such claim, so the public avatar of a numeric account id is built
 * when the identity names one. Anything else, a wrong shape included, is null.
 */
export function pictureUrl(identity) {
  return pictureClaim(identity).url;
}

/**
 * What an identity says about a picture: `named` is true when it carries a
 * picture claim or a GitHub account id, `url` is the checked address or null.
 * `named` with no `url` is a claim that was refused, which is not the same as
 * an identity that names no picture.
 */
export function pictureClaim(identity) {
  const who = identity && typeof identity === 'object' ? identity : {};
  const claim = firstText(who.oidc_fields?.picture, who.custom?.picture, who.custom?.oidc_fields?.picture, who.picture);
  if (claim) return { named: true, url: checkedPictureUrl(claim) };
  if (who.idp?.type === 'github') {
    const id = String(firstText(String(who.oidc_fields?.id ?? ''), String(who.custom?.id ?? ''), String(who.github?.id ?? '')) ?? '');
    if (/^[1-9][0-9]{0,15}$/.test(id)) return { named: true, url: checkedPictureUrl(`https://${PICTURE_HOSTS.github}/u/${id}`) };
  }
  return { named: false, url: null };
}

/** The body of `res` as a Buffer. More than `limit` bytes is refused while reading, so an endless answer is cut off and never buffered. */
async function readLimited(res, limit, label) {
  const length = Number(res.headers?.get?.('content-length'));
  if (length > limit) throw new Failure(label);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    // Leaving the loop by throwing cancels the stream.
    if (size > limit) throw new Failure(label);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Builds the fetcher. `teamDomain` is `<team>.cloudflareaccess.com` from the
 * configuration, `fetchImpl` the `fetch` to use (a test passes its own, and no
 * test touches the network), `log` the logger, `timeoutMs` how long one request
 * may take (a test shortens it). `refresh` never rejects.
 */
export function createSignInPictures({ teamDomain, fetchImpl = fetch, log = () => {}, timeoutMs = TIMEOUT_MS }) {
  if (!teamDomain) throw new Error('the sign-in picture needs the Access team domain');
  const identityUrl = `https://${teamDomain}/cdn-cgi/access/get-identity`;

  /** A GET with a timeout and without redirects. No credentials: a request for a picture carries nothing of the member. */
  const get = (url, headers) => fetchImpl(url, { method: 'GET', headers, redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(timeoutMs) });

  /** The identity of the member, asked with their own cookie at the one address the cookie may go to. */
  async function identityOf(token) {
    let res;
    try {
      res = await get(identityUrl, { accept: 'application/json', cookie: `CF_Authorization=${token}` });
    } catch {
      throw new Failure('identity request');
    }
    if (!res.ok) throw new Failure('identity answer');
    try {
      return JSON.parse((await readLimited(res, IDENTITY_MAX, 'identity size')).toString('utf8'));
    } catch (err) {
      throw err instanceof Failure ? err : new Failure('identity parse');
    }
  }

  /** The bytes of the picture at `start`, following only redirects to the same host. */
  async function download(start) {
    const host = new URL(start).hostname;
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let res;
      try {
        res = await get(url, { accept: 'image/jpeg,image/png,image/webp,image/*;q=0.5' });
      } catch {
        throw new Failure('picture request');
      }
      if (res.status >= 300 && res.status < 400) {
        let next;
        try {
          const location = res.headers.get('location');
          if (!location) throw new Failure('picture redirect');
          next = new URL(location, url);
        } catch {
          throw new Failure('picture redirect');
        }
        if (next.protocol !== 'https:' || next.hostname !== host || next.username || next.password || next.port || !SAFE_PATH.test(next.pathname)) throw new Failure('picture redirect');
        url = next.href;
        continue;
      }
      if (!res.ok) throw new Failure('picture answer');
      try {
        return await readLimited(res, PICTURE_MAX, 'picture size');
      } catch (err) {
        throw err instanceof Failure ? err : new Failure('picture read');
      }
    }
    throw new Failure('picture redirect');
  }

  /**
   * Fetches the sign-in picture of a member when it is due. `stores` is the
   * bound set of the household, `member` the member's id, `cookie` the
   * request's `Cookie` header, `now` a Date. Returns once done, which a caller
   * that only wants it in the background does not wait for.
   */
  async function refresh({ stores, member, cookie, now }) {
    const at = now.getTime();
    try {
      const state = stores.pictures.signInState(member);
      if (!state.enabled) return;
      // The day's try lives in the database only. A copy in memory would outlive a switch off and on, which deletes the row, and hold back the fetch the person just asked for.
      if (state.checkedAt && at - Date.parse(state.checkedAt) < DAY_MS) return;
      const token = accessCookie(cookie);
      if (!token) return;
      // The try is written down first: a failure or a crash below still counts as the day's one.
      const ctx = { by: member, now };
      stores.pictures.markChecked(member, ctx);
      const { named, url } = pictureClaim(await identityOf(token));
      // A claim that was refused (a host that is not allowed, a wrong shape) is a failure, with a fixed label and not the address.
      if (named && !url) throw new Failure('picture address');
      if (!url) {
        // The usual case with Google behind Access: the identity names no picture at all. The profile page says so in words, so the person knows to upload one.
        stores.pictures.noteOutcome(member, 'none', ctx);
        return;
      }
      stores.pictures.setSignIn(member, await download(url), ctx);
    } catch (err) {
      // A fixed label and nothing else: no address, no query, no member.
      log(`sign-in picture: ${err instanceof Failure ? err.label : 'not stored'} failed`);
      try {
        stores.pictures.noteOutcome(member, 'failed', { by: member, now });
      } catch {
        // The outcome is a convenience for the profile page; the log line above is already written.
      }
    }
  }

  return { refresh };
}
