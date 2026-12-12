// Web Push cryptography with node:crypto and nothing else.
//
// - Message encryption: RFC 8291 with the aes128gcm content coding of RFC 8188.
//   One record, no padding, an ephemeral sender key per message.
// - Sender identification: VAPID, RFC 8292, an ES256 JSON Web Token that names
//   the push service as audience, with the application server key next to it.
//
// A base64url value here is the unpadded form of RFC 4648 section 5. Nothing
// in this file logs, and nothing writes a key anywhere.
import { createECDH, createCipheriv, createDecipheriv, createPrivateKey, createSign, hkdfSync, randomBytes } from 'node:crypto';

const CURVE = 'prime256v1';

/** The size of one record. A message is one record, so this bounds the plaintext. */
const RECORD_SIZE = 4096;

/** The most plaintext one message may hold. Push services refuse about 4 KiB in all, and a notification needs far less. */
export const PAYLOAD_MAX = 2048;

/** base64url of bytes, without padding. */
export const toBase64Url = bytes => Buffer.from(bytes).toString('base64url');

/** The bytes of a base64url text, or null when it is not one (the alphabet, no padding, no stray length). */
export function fromBase64Url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  return Buffer.from(text, 'base64url');
}

/** True for a 65 byte uncompressed P-256 point that is on the curve. */
export function isPublicKey(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== 65 || bytes[0] !== 4) return false;
  try {
    // computeSecret refuses a point that is not on the curve.
    const probe = createECDH(CURVE);
    probe.generateKeys();
    probe.computeSecret(bytes);
    return true;
  } catch {
    return false;
  }
}

/** A fresh P-256 key pair as `{ publicKey, privateKey }`, both base64url. For `hushaut vapid`. */
export function generateVapidKeys() {
  const ecdh = createECDH(CURVE);
  ecdh.generateKeys();
  // `getPrivateKey()` drops leading zero bytes, which about one key in 256 has: the scalar is padded back to its 32 bytes, or the key would be refused at the next start.
  const scalar = Buffer.alloc(32);
  const raw = ecdh.getPrivateKey();
  raw.copy(scalar, 32 - raw.length);
  return { publicKey: toBase64Url(ecdh.getPublicKey()), privateKey: toBase64Url(scalar) };
}

/**
 * Reads a key pair from its two base64url texts. Returns `{ publicBytes,
 * privateKey }` (the 65 bytes, and a KeyObject for signing), or throws an Error
 * whose message names what is wrong and never repeats a value. The private key
 * must belong to the public one: a pair that does not match would sign tokens
 * that every push service refuses, which is found out only on the first send.
 */
export function importVapidKeys(publicText, privateText) {
  const publicBytes = fromBase64Url(publicText);
  const secret = fromBase64Url(privateText);
  if (!publicBytes || !isPublicKey(publicBytes)) throw new Error('the public key is not an uncompressed P-256 point in base64url');
  if (!secret || secret.length !== 32) throw new Error('the private key is not 32 bytes in base64url');
  const ecdh = createECDH(CURVE);
  try {
    ecdh.setPrivateKey(secret);
  } catch {
    throw new Error('the private key is not a valid P-256 key');
  }
  if (!ecdh.getPublicKey().equals(publicBytes)) throw new Error('the private key does not belong to the public key');
  const privateKey = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: toBase64Url(secret), x: toBase64Url(publicBytes.subarray(1, 33)), y: toBase64Url(publicBytes.subarray(33)) },
    format: 'jwk',
  });
  return { publicBytes, privateKey };
}

/**
 * The `Authorization` header of RFC 8292, `vapid t=<token>, k=<key>`. `audience`
 * is the origin of the push service (scheme and host), `expiresAt` the end of
 * the token in seconds since the epoch (at most 24 hours ahead, which the
 * caller keeps to), `subject` the `mailto:` or `https:` contact.
 */
export function vapidAuthorization({ privateKey, publicBytes, audience, subject, expiresAt }) {
  const part = value => toBase64Url(JSON.stringify(value));
  const signingInput = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: audience, exp: expiresAt, sub: subject })}`;
  // ieee-p1363 is the raw R || S of 64 bytes that a JWT wants, not DER.
  const signature = createSign('SHA256').update(signingInput).sign({ key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${signingInput}.${toBase64Url(signature)}, k=${toBase64Url(publicBytes)}`;
}

/** The keys and nonce of RFC 8291 section 3.4 for one message. */
function derive({ shared, authSecret, salt, uaPublic, asPublic }) {
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  return {
    cek: Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)),
    nonce: Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)),
  };
}

/**
 * Encrypts `plaintext` (a Buffer) for the browser that holds `uaPublic` (its
 * 65 byte `p256dh`) and `authSecret` (its 16 byte `auth`). Returns the body to
 * POST: the header of RFC 8188 (salt, record size, key id = our ephemeral
 * public key) and the one encrypted record. `salt` and `ephemeral` (an ECDH
 * object with a key) are parameters so that a test can use the vector of
 * RFC 8291 appendix A; the defaults are fresh random values.
 */
export function encryptMessage({ plaintext, uaPublic, authSecret, salt = randomBytes(16), ephemeral }) {
  if (!Buffer.isBuffer(plaintext) || plaintext.length > PAYLOAD_MAX) throw new RangeError('the message is too long');
  if (!isPublicKey(uaPublic)) throw new TypeError('the receiver key is not a P-256 point');
  if (!Buffer.isBuffer(authSecret) || authSecret.length !== 16) throw new TypeError('the auth secret is not 16 bytes');
  const sender = ephemeral ?? createECDH(CURVE);
  if (!ephemeral) sender.generateKeys();
  const asPublic = sender.getPublicKey();
  const { cek, nonce } = derive({ shared: sender.computeSecret(uaPublic), authSecret, salt, uaPublic, asPublic });
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 closes the last record (RFC 8188 section 2): the plaintext is followed by the delimiter and no padding.
  const record = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, record]);
}

/**
 * The opposite of `encryptMessage`, for the tests: what the browser does with
 * `uaPrivate` (the 32 byte private key of the subscription). Throws when the
 * body is not a message for this key.
 */
export function decryptMessage({ body, uaPrivate, authSecret }) {
  if (!Buffer.isBuffer(body) || body.length < 21 + 65 + 17) throw new Error('the message is too short');
  const salt = body.subarray(0, 16);
  const size = body.readUInt32BE(16);
  const idLength = body[20];
  if (idLength !== 65 || size < 18) throw new Error('the message header is not ours');
  const asPublic = body.subarray(21, 21 + idLength);
  const record = body.subarray(21 + idLength);
  if (record.length > size) throw new Error('more than one record');
  const receiver = createECDH(CURVE);
  receiver.setPrivateKey(uaPrivate);
  const uaPublic = receiver.getPublicKey();
  const { cek, nonce } = derive({ shared: receiver.computeSecret(asPublic), authSecret, salt, uaPublic, asPublic });
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  // Zeros may follow the delimiter as padding; the last byte that is not zero must be the delimiter.
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  if (end < 0 || padded[end] !== 2) throw new Error('the record has no delimiter');
  return padded.subarray(0, end);
}
