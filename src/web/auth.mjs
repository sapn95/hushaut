// Who is asking? Cloudflare Access answers that before a request reaches the
// cluster, and hands the answer over as a signed JWT in the
// Cf-Access-Jwt-Assertion header. Checking that signature here means the app
// does not rely on the tunnel being the only way in: a request that reaches
// the pod some other way (a port-forward, a NodePort somebody adds later)
// still has to carry a token Access signed, for this application, for an
// address on the list.
import { createPublicKey, verify } from 'node:crypto';

const SKEW_MS = 60_000;
const KEYS_TTL_MS = 60 * 60_000;
// A team's key set is a few hundred bytes per key. 64 KiB is far more than it
// ever needs, and caps what a wrong or hostile answer can make the pod hold.
const MAX_KEYS_BYTES = 64 * 1024;

/**
 * Why a token was refused. The message is fixed text, safe for the log: it
 * never carries a piece of the token or an address, because the token is a
 * credential and the address is a person.
 */
export class AccessError extends Error {}

/** Decodes one base64url JWT segment as a JSON object. */
function segment(part) {
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Falls through to the error below. The parser's own message quotes the
    // text it choked on, which here is part of the token.
  }
  throw new AccessError('malformed Access token');
}

/**
 * The body of `res` as text, refused once it passes `limit` bytes. The limit
 * is enforced while reading, so an endless answer is cut off, not buffered.
 */
async function readLimited(res, limit) {
  const tooBig = () => new AccessError('Access certs answer is too large');
  if (Number(res.headers?.get?.('content-length')) > limit) throw tooBig();
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    // Leaving the loop by throwing cancels the stream.
    if (size > limit) throw tooBig();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Creates a verifier for one Access application.
 *
 * `teamDomain` is `<team>.cloudflareaccess.com`, `audience` the application's
 * AUD tag, `allowedEmails` the addresses that may in (compared without case).
 * `fetchImpl` and `now` are injectable for tests.
 */
export function createAccessVerifier({ teamDomain, audience, allowedEmails, fetchImpl = fetch, now = Date.now }) {
  if (!teamDomain || !audience || !allowedEmails?.length) {
    throw new Error('Access verification needs a team domain, an audience and at least one allowed email');
  }
  const issuer = `https://${teamDomain}`;
  const allowed = new Set(allowedEmails.map(e => e.trim().toLowerCase()));
  let keys = new Map();
  let fetchedAt = 0;
  let attemptedAt = -Infinity;
  let inFlight = null;

  /**
   * One fetch of the team's keys, with a timeout. The held keys are replaced
   * only when the answer holds at least one usable RSA key with a kid: an
   * empty or broken answer must not lock everybody out.
   */
  async function fetchKeys() {
    attemptedAt = now();
    try {
      const res = await fetchImpl(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new AccessError(`Access certs answered ${Number(res.status)}`);
      const body = JSON.parse(await readLimited(res, MAX_KEYS_BYTES));
      const fresh = new Map();
      for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
        // One bad entry is skipped, not allowed to spoil the good ones.
        try {
          if (typeof jwk?.kid !== 'string' || !jwk.kid) continue;
          const key = createPublicKey({ key: jwk, format: 'jwk' });
          // Node takes a JWK with a nonsense modulus without complaint, and
          // reports no modulus at all for other key types. Access signs with
          // RSA keys of 2048 bits or more, so only those are kept.
          if (key.asymmetricKeyDetails?.modulusLength >= 2048) fresh.set(jwk.kid, key);
        } catch {
          // Unusable key: left out.
        }
      }
      if (!fresh.size) throw new AccessError('Access certs held no usable key');
      keys = fresh;
      fetchedAt = now();
    } catch (err) {
      throw err instanceof AccessError ? err : new AccessError(`Access keys could not be fetched (${err.name})`);
    }
  }

  /**
   * Loads the signing keys when they are older than an hour (or `force`, for
   * an unknown kid), at most once a minute and one fetch at a time. When the
   * fetch fails, the keys already held stay in use: Cloudflare being briefly
   * unreachable must not lock out a valid session.
   */
  async function loadKeys(force) {
    const stale = now() - fetchedAt >= KEYS_TTL_MS || !keys.size;
    if (!stale && !force) return;
    if (now() - attemptedAt < 60_000) {
      if (inFlight) await inFlight.catch(() => {});
      return;
    }
    inFlight = inFlight ?? fetchKeys().finally(() => { inFlight = null; });
    try {
      await inFlight;
    } catch (err) {
      if (!keys.size) throw err;
    }
  }

  /**
   * Verifies `token` and resolves with `{ email }`, or rejects with an
   * AccessError whose message is fit for a log line (never for the reply,
   * which only says 403).
   */
  return async function verifyToken(token) {
    const parts = String(token ?? '').split('.');
    if (parts.length !== 3) throw new AccessError('no Access token');
    const header = segment(parts[0]);
    const claims = segment(parts[1]);
    // Only RS256 is acceptable. Taking `alg` from the token itself is how
    // "none" and HMAC-with-the-public-key forgeries get in.
    if (header.alg !== 'RS256') throw new AccessError('unexpected signing algorithm');
    await loadKeys(false);
    if (!keys.has(header.kid)) await loadKeys(true);
    // After loading with an empty cache the cause is the keys, not the token.
    if (!keys.size) throw new AccessError('Access keys are not available');
    const key = keys.get(header.kid);
    if (!key) throw new AccessError('token signed by an unknown key');
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    if (!verify('RSA-SHA256', signed, key, Buffer.from(parts[2], 'base64url'))) throw new AccessError('bad signature');

    const t = now();
    if (typeof claims.exp !== 'number' || claims.exp * 1000 + SKEW_MS < t) throw new AccessError('token expired');
    if (typeof claims.nbf === 'number' && claims.nbf * 1000 - SKEW_MS > t) throw new AccessError('token not yet valid');
    if (claims.iss !== issuer) throw new AccessError('unexpected issuer');
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(audience)) throw new AccessError('token is for another application');
    if (typeof claims.email !== 'string') throw new AccessError('token carries no address');
    const email = claims.email.toLowerCase();
    if (!allowed.has(email)) throw new AccessError(email ? 'address is not on the allow list' : 'token carries no address');
    return { email };
  };
}
