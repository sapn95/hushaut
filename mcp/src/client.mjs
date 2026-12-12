// The HTTP client of the app's own API, acting as the signed-in person.
//
// What it keeps to:
// - Only the configured origin is ever called. A path is built here from fixed
//   parts and whole numbers, and the finished address is compared with the
//   origin again before it is fetched.
// - A redirect is never followed. With Cloudflare Access a redirect is the
//   login page of a session that has ended: it counts as a refused sign-in.
// - Every request has a time limit, and an answer is read only up to a limit.
// - The token goes in one header, the one the setup names, and nowhere else.
// - A write carries the headers the app asks of a page's own calls
//   (`X-Requested-With`, and `Origin` equal to the instance's own origin,
//   which the app compares with its PUBLIC_ORIGIN). Nothing here skips a
//   check of the app: the app answers every request as it answers a browser.
import { EXPECTED } from './version.mjs';

/** The most an answer may hold: 1 MiB. The largest honest answer is a month of expenses. */
export const MAX_ANSWER_BYTES = 1024 * 1024;

/** Reads a body up to `limit` bytes. Resolves with the text, or null when it is longer (the rest is not read). */
async function readLimited(res, limit) {
  if (!res.body) return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Creates the client. `tokens` is what `createTokens` made, or null when the
 * instance needs no token (AUTH_MODE=none on this machine). `fetchImpl` is
 * injectable for tests.
 *
 * `request(method, path, body)` resolves with `{ status, data, problem }`.
 * `status` is the HTTP status, or 0 when there was none, and then `problem` is
 * `timeout`, `network`, `too_large` or `unreadable`. `data` is the parsed JSON
 * of the answer, or null when it was none. It rejects only with the TokenError
 * of a token that could not be had.
 */
export function createClient({ config, tokens = null, fetchImpl = fetch }) {
  async function once(method, path, body, token) {
    const url = new URL(path, config.origin);
    if (url.origin !== config.origin) throw new TypeError('a request must stay on the configured origin');
    const writes = method !== 'GET';
    const headers = {
      accept: 'application/json',
      'x-requested-with': 'hushaut-mcp',
      'user-agent': `hushaut-mcp/${EXPECTED.version}`,
      ...(writes ? { origin: config.origin, 'content-type': 'application/json' } : {}),
      ...(token ? { [config.tokenHeader]: token } : {}),
    };
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(config.requestTimeoutMs),
        ...(writes ? { body: JSON.stringify(body ?? {}) } : {}),
      });
    } catch (err) {
      return { status: 0, data: null, problem: err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network' };
    }
    let text;
    try {
      text = await readLimited(res, MAX_ANSWER_BYTES);
    } catch (err) {
      return { status: 0, data: null, problem: err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network' };
    }
    if (text === null) {
      await res.body?.cancel().catch(() => {});
      return { status: 0, data: null, problem: 'too_large' };
    }
    let data = null;
    if (text !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        // Not JSON: an error page of something in front of the app.
      }
    }
    return { status: res.status, data, ...(res.status >= 200 && res.status < 300 && data === null ? { problem: 'unreadable' } : {}) };
  }

  /**
   * A refused sign-in: 401, the redirect to a login page, or a 403 that is not
   * the app's own JSON answer. The app itself says 403 to a person with no
   * household: that is an answer, and another token would not change it.
   */
  const refused = res => res.status === 401 || (res.status === 403 && typeof res.data?.error !== 'string') || (res.status >= 300 && res.status < 400);

  return {
    async request(method, path, body) {
      const sent = tokens ? await tokens.get() : null;
      let res = await once(method, path, body, sent);
      // The token may have ended. A refused request was not carried out, so
      // asking again with a fresh token cannot do a write twice. Once only.
      if (tokens && refused(res)) {
        // Only the token this request sent: a newer one, got meanwhile by a concurrent request, stays.
        tokens.invalidate(sent);
        res = await once(method, path, body, await tokens.get());
      }
      return res;
    },
  };
}
