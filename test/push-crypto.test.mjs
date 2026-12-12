import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createPublicKey, randomBytes, verify } from 'node:crypto';
import {
  PAYLOAD_MAX, decryptMessage, encryptMessage, fromBase64Url, generateVapidKeys, importVapidKeys, isPublicKey, toBase64Url, vapidAuthorization,
} from '../src/push/crypto.mjs';

// The example of RFC 8291, appendix A. The keys and secrets are the RFC's own
// published test values, not keys of anybody's: they are not used for anything
// but this vector.
const VECTOR = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg', // gitleaks:allow (RFC 8291, appendix A)
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

const bytes = fromBase64Url;

/** An ECDH object that holds the key `privateBase64`. */
function holding(privateBase64) {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(bytes(privateBase64));
  return ecdh;
}

test('RFC 8291 appendix A: our encryption of the example gives the RFC\'s message, byte for byte', () => {
  const sender = holding(VECTOR.asPrivate);
  assert.equal(toBase64Url(sender.getPublicKey()), VECTOR.asPublic);
  assert.equal(toBase64Url(holding(VECTOR.uaPrivate).getPublicKey()), VECTOR.uaPublic);
  const body = encryptMessage({ plaintext: Buffer.from(VECTOR.plaintext), uaPublic: bytes(VECTOR.uaPublic), authSecret: bytes(VECTOR.auth), salt: bytes(VECTOR.salt), ephemeral: sender });
  assert.equal(toBase64Url(body), VECTOR.body);
});

test('RFC 8291 appendix A: the RFC\'s message decrypts to its plaintext, and a changed byte or key does not', () => {
  const open = (body, uaPrivate = VECTOR.uaPrivate, auth = VECTOR.auth) => decryptMessage({ body, uaPrivate: bytes(uaPrivate), authSecret: bytes(auth) });
  assert.equal(open(bytes(VECTOR.body)).toString('utf8'), VECTOR.plaintext);
  const flipped = Buffer.from(bytes(VECTOR.body));
  flipped[flipped.length - 20] ^= 1;
  assert.throws(() => open(flipped), 'the tag refuses a changed record');
  assert.throws(() => open(bytes(VECTOR.body), toBase64Url(randomBytes(32))), 'another private key');
  assert.throws(() => open(bytes(VECTOR.body), VECTOR.uaPrivate, toBase64Url(randomBytes(16))), 'another auth secret');
});

test('a message round-trips for a fresh browser key, with a fresh salt and ephemeral key each time', () => {
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const auth = randomBytes(16);
  const plaintext = Buffer.from(JSON.stringify({ title: 'Neue Ausgabe', body: 'Luca: Example_Shop', path: '/h/1/expenses/7' }), 'utf8');
  const one = encryptMessage({ plaintext, uaPublic: browser.getPublicKey(), authSecret: auth });
  const two = encryptMessage({ plaintext, uaPublic: browser.getPublicKey(), authSecret: auth });
  assert.notDeepEqual(one, two, 'no value is reused');
  assert.equal(one.readUInt32BE(16), 4096, 'the record size');
  assert.equal(one[20], 65, 'the key id is the 65 byte sender key');
  assert.deepEqual(decryptMessage({ body: one, uaPrivate: browser.getPrivateKey(), authSecret: auth }), plaintext);
  assert.deepEqual(decryptMessage({ body: two, uaPrivate: browser.getPrivateKey(), authSecret: auth }), plaintext);
  // Multi-byte text and a payload with the delimiter value inside survive.
  const odd = Buffer.from([2, 0, 2, 2, 0xc3, 0xa4, 0]);
  assert.deepEqual(decryptMessage({ body: encryptMessage({ plaintext: odd, uaPublic: browser.getPublicKey(), authSecret: auth }), uaPrivate: browser.getPrivateKey(), authSecret: auth }), odd);
});

test('encryption refuses a message that is too long, a key that is no P-256 point and an auth secret of the wrong size', () => {
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const ok = { plaintext: Buffer.from('x'), uaPublic: browser.getPublicKey(), authSecret: randomBytes(16) };
  assert.doesNotThrow(() => encryptMessage({ ...ok, plaintext: Buffer.alloc(PAYLOAD_MAX) }));
  assert.throws(() => encryptMessage({ ...ok, plaintext: Buffer.alloc(PAYLOAD_MAX + 1) }), RangeError);
  assert.throws(() => encryptMessage({ ...ok, plaintext: 'text' }), RangeError);
  assert.throws(() => encryptMessage({ ...ok, uaPublic: Buffer.concat([Buffer.from([4]), randomBytes(64)]) }), TypeError, 'a point off the curve');
  assert.throws(() => encryptMessage({ ...ok, uaPublic: browser.getPublicKey().subarray(0, 33) }), TypeError);
  assert.throws(() => encryptMessage({ ...ok, authSecret: randomBytes(15) }), TypeError);
  assert.equal(isPublicKey(browser.getPublicKey()), true);
  assert.equal(isPublicKey(Buffer.alloc(65)), false);
  assert.equal(isPublicKey('x'), false);
});

test('decryption refuses what is not one of our messages', () => {
  const key = randomBytes(32);
  assert.throws(() => decryptMessage({ body: Buffer.alloc(10), uaPrivate: key, authSecret: randomBytes(16) }), /too short/);
  const header = Buffer.from(bytes(VECTOR.body));
  header[20] = 32;
  assert.throws(() => decryptMessage({ body: header, uaPrivate: bytes(VECTOR.uaPrivate), authSecret: bytes(VECTOR.auth) }), /header/);
  const two = Buffer.concat([Buffer.from(bytes(VECTOR.body)), Buffer.alloc(5000)]);
  assert.throws(() => decryptMessage({ body: two, uaPrivate: bytes(VECTOR.uaPrivate), authSecret: bytes(VECTOR.auth) }), /more than one record/);
});

test('base64url: the alphabet only, no padding, no impossible length', () => {
  assert.deepEqual(fromBase64Url('AQID'), Buffer.from([1, 2, 3]));
  assert.deepEqual(fromBase64Url(''), Buffer.alloc(0));
  for (const bad of ['AQI=', 'AQ+/', 'A', 'AQIDB', ' AQID', 42, null, undefined]) assert.equal(fromBase64Url(bad), null, String(bad));
  assert.equal(toBase64Url(Buffer.from([251, 255])), '-_8');
});

test('a VAPID key pair is made fresh, is a P-256 pair, and imports', () => {
  const one = generateVapidKeys();
  const two = generateVapidKeys();
  assert.notEqual(one.privateKey, two.privateKey);
  assert.equal(bytes(one.publicKey).length, 65);
  assert.equal(bytes(one.privateKey).length, 32);
  const { publicBytes, privateKey } = importVapidKeys(one.publicKey, one.privateKey);
  assert.equal(toBase64Url(publicBytes), one.publicKey);
  assert.equal(privateKey.asymmetricKeyType, 'ec');
});

test('importing refuses a pair that is wrong in each way, and the message never holds a value', () => {
  const pair = generateVapidKeys();
  const other = generateVapidKeys();
  const refused = (publicKey, privateKey) => {
    try {
      importVapidKeys(publicKey, privateKey);
    } catch (err) {
      for (const value of [pair.privateKey, other.privateKey]) assert.ok(!err.message.includes(value), 'no value in the message');
      return err.message;
    }
    return assert.fail('expected a refusal');
  };
  assert.match(refused('not base64url!', pair.privateKey), /public key/);
  assert.match(refused(toBase64Url(randomBytes(65)), pair.privateKey), /public key/);
  assert.match(refused(pair.publicKey.slice(0, -4), pair.privateKey), /public key/);
  assert.match(refused(pair.publicKey, toBase64Url(randomBytes(31))), /private key is not 32 bytes/);
  assert.match(refused(pair.publicKey, toBase64Url(Buffer.alloc(32))), /not a valid P-256 key/);
  assert.match(refused(pair.publicKey, other.privateKey), /does not belong/);
});

test('the VAPID header carries a token that verifies with the public key, for the audience and subject given', () => {
  const pair = generateVapidKeys();
  const keys = importVapidKeys(pair.publicKey, pair.privateKey);
  const header = vapidAuthorization({ ...keys, audience: 'https://fcm.googleapis.com', subject: 'mailto:admin@example.com', expiresAt: 1_800_000_000 });
  const m = /^vapid t=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(header);
  assert.ok(m, header);
  assert.equal(m[4], pair.publicKey);
  assert.deepEqual(JSON.parse(bytes(m[1])), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(bytes(m[2])), { aud: 'https://fcm.googleapis.com', exp: 1_800_000_000, sub: 'mailto:admin@example.com' });
  const signature = bytes(m[3]);
  assert.equal(signature.length, 64, 'R and S, 32 bytes each, not DER');
  const publicKey = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: toBase64Url(bytes(pair.publicKey).subarray(1, 33)), y: toBase64Url(bytes(pair.publicKey).subarray(33)) }, format: 'jwk' });
  assert.equal(verify('SHA256', Buffer.from(`${m[1]}.${m[2]}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature), true);
  assert.equal(verify('SHA256', Buffer.from(`${m[1]}.${m[2]}x`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature), false, 'the signature belongs to this token');
});

test('a generated key pair always reads back, also the one in 256 whose private scalar starts with a zero byte', () => {
  for (let i = 0; i < 3000; i += 1) {
    const { publicKey, privateKey } = generateVapidKeys();
    assert.equal(privateKey.length, 43, 'always 32 bytes');
    assert.doesNotThrow(() => importVapidKeys(publicKey, privateKey));
  }
});
