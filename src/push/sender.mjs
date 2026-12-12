// Sends one Web Push message: the request to the push service of a browser.
//
// This is a request from the server to an address a browser supplied, so it
// keeps the rules of src/push/endpoint.mjs and, beyond them:
//
// - no redirect is followed (`redirect: 'manual'`): a push service that
//   answers with one is treated as a failure, never obeyed;
// - no credentials and no cookies go along, only the VAPID header;
// - a short timeout covers the whole request;
// - the answer's body is never read, only its status;
// - the message is small (PAYLOAD_MAX), carries a TTL and an urgency, and may
//   carry a topic, which lets the service replace a message still waiting.
//
// Nothing here logs an address, a key or a payload. A failure is one line with
// a fixed label and the class of the status (`4xx`, `5xx`) or `no answer`. The
// caller decides what a result means for the subscription.
import { PAYLOAD_MAX, encryptMessage, fromBase64Url, vapidAuthorization } from './crypto.mjs';
import { checkedEndpoint } from './endpoint.mjs';

/** How long one request may take. */
export const TIMEOUT_MS = 8000;

/** A VAPID token is good for 12 hours; RFC 8292 allows 24. */
const TOKEN_SECONDS = 12 * 60 * 60;

const URGENCIES = ['very-low', 'low', 'normal', 'high'];
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/;

/** The texts a notification shows are cut to this many characters before they are sent. */
const TITLE_MAX = 80;
const BODY_MAX = 160;

/** The first `max` characters of `value`: whole code points, so an emoji at the cut is never split into a lone surrogate. */
const cut = (value, max) => Array.from(String(value)).slice(0, max).join('');

/**
 * What a send came to: `ok` (the service took it), `gone` (it says the
 * subscription does not exist any more: 404 or 410) or `failed` (anything
 * else, the subscription may still be good). `status` is the HTTP status, 0
 * when there was none.
 */
export function classify(status) {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 404 || status === 410) return 'gone';
  return 'failed';
}

/** The label for the log: the class of the status, never more. */
const label = status => (status ? `${Math.floor(status / 100)}xx` : 'no answer');

/**
 * Builds the sender. `vapid` is `{ publicBytes, privateKey, subject }` (see
 * `importVapidKeys`), `fetchImpl` the `fetch` to use (a test passes its own, and
 * no test touches the network), `now` gives the time in milliseconds.
 */
export function createSender({ vapid, fetchImpl = fetch, log = () => {}, timeoutMs = TIMEOUT_MS, now = Date.now }) {
  /**
   * Sends `message` (`{ title, body, path, tag }`) to `subscription`
   * (`{ endpoint, p256dh, auth }`). `ttl` is the seconds the service may keep
   * the message, `urgency` one of the four of RFC 8030, `topic` a short
   * replacement key. Never rejects.
   */
  async function send(subscription, message, { ttl, urgency = 'normal', topic } = {}) {
    const endpoint = checkedEndpoint(subscription?.endpoint);
    if (!endpoint) return { outcome: 'failed', status: 0 };
    let body;
    try {
      const uaPublic = fromBase64Url(subscription.p256dh);
      const authSecret = fromBase64Url(subscription.auth);
      const text = JSON.stringify({
        title: cut(message.title, TITLE_MAX),
        body: cut(message.body ?? '', BODY_MAX),
        path: message.path,
        tag: message.tag,
      });
      const plaintext = Buffer.from(text, 'utf8');
      if (plaintext.length > PAYLOAD_MAX) throw new RangeError('too long');
      body = encryptMessage({ plaintext, uaPublic, authSecret });
    } catch {
      // A bad key pair or a message that is too long: nothing was sent.
      log('push: message not built');
      return { outcome: 'failed', status: 0 };
    }
    const headers = {
      authorization: vapidAuthorization({
        privateKey: vapid.privateKey,
        publicBytes: vapid.publicBytes,
        audience: new URL(endpoint).origin,
        subject: vapid.subject,
        expiresAt: Math.floor(now() / 1000) + TOKEN_SECONDS,
      }),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(Math.max(0, Math.floor(ttl ?? 3600))),
      urgency: URGENCIES.includes(urgency) ? urgency : 'normal',
    };
    if (topic && TOPIC.test(topic)) headers.topic = topic;
    let status = 0;
    try {
      const res = await fetchImpl(endpoint, { method: 'POST', headers, body, redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(timeoutMs) });
      status = Number(res.status) || 0;
      // The answer's body is of no use and is not read; letting go of it frees the connection.
      await res.body?.cancel?.().catch?.(() => {});
    } catch {
      if (!status) {
        log('push: send failed (no answer)');
        return { outcome: 'failed', status: 0 };
      }
    }
    const outcome = classify(status);
    if (outcome === 'gone') log(`push: subscription gone (${label(status)})`);
    else if (outcome === 'failed') log(`push: send failed (${label(status)})`);
    return { outcome, status };
  }

  return { send };
}
