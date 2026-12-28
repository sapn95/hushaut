import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, DEV_EMAIL, loadConfig } from '../src/config.mjs';
import { generateVapidKeys } from '../src/push/crypto.mjs';

const ACCESS = {
  PUBLIC_ORIGIN: 'https://hushaut.example.com',
  CF_ACCESS_TEAM_DOMAIN: 'example-team.cloudflareaccess.com',
  CF_ACCESS_AUD: 'aud-tag',
  ALLOWED_EMAILS: 'Luca@Example.com, mara@example.com ,',
};

/** The message loadConfig refuses with. */
function refusal(env) {
  try {
    loadConfig(env);
  } catch (err) {
    assert.ok(err instanceof ConfigError);
    return err.message;
  }
  assert.fail('expected a ConfigError');
}

test('access mode with everything set: defaults, normalisation, and a frozen result', () => {
  const config = loadConfig(ACCESS);
  assert.deepEqual({ ...config, allowedEmails: [...config.allowedEmails] }, {
    authMode: 'access',
    workload: null,
    publicOrigin: 'https://hushaut.example.com',
    teamDomain: 'example-team.cloudflareaccess.com',
    audience: 'aud-tag',
    allowedEmails: ['luca@example.com', 'mara@example.com'],
    dataDir: '/data',
    port: 8080,
    host: '0.0.0.0',
    internalPort: 8081,
    dumpToken: null,
    timeZone: 'Europe/Zurich',
    signInPicture: false,
    vapid: null,
    vapidMissing: [],
    receiptModel: null,
    receiptModelMissing: [],
    commit: 'unknown',
  });
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.allowedEmails));
});

test('each setting access mode needs is named when it is missing', () => {
  for (const name of Object.keys(ACCESS)) {
    assert.equal(refusal({ ...ACCESS, [name]: undefined }), `${name} must be set`);
    assert.equal(refusal({ ...ACCESS, [name]: '' }), `${name} must be set`, 'empty counts as missing');
  }
  assert.equal(refusal({}), 'PUBLIC_ORIGIN must be set');
  assert.equal(refusal({ ...ACCESS, ALLOWED_EMAILS: ' , ,' }), 'ALLOWED_EMAILS must list at least one address that may start a household');
});

test('the app refuses to start with access and no audience tag', () => {
  assert.equal(refusal({ ...ACCESS, CF_ACCESS_AUD: undefined }), 'CF_ACCESS_AUD must be set');
});

test('values are normalised: origin without path, team domain without scheme', () => {
  const config = loadConfig({ ...ACCESS, PUBLIC_ORIGIN: 'https://hushaut.example.com/some/path/', CF_ACCESS_TEAM_DOMAIN: 'https://example-team.cloudflareaccess.com/' });
  assert.equal(config.publicOrigin, 'https://hushaut.example.com');
  assert.equal(config.teamDomain, 'example-team.cloudflareaccess.com');
});

test('wrong values are refused with the name in the message', () => {
  assert.equal(refusal({ ...ACCESS, AUTH_MODE: 'open' }), 'AUTH_MODE must be "access" or "none"');
  assert.match(refusal({ ...ACCESS, PUBLIC_ORIGIN: 'not a url' }), /^PUBLIC_ORIGIN must be a URL/);
  assert.match(refusal({ ...ACCESS, PUBLIC_ORIGIN: 'data:text/plain,x' }), /^PUBLIC_ORIGIN must be an http or https URL/);
  // These have an origin of their own, unlike data:, but no page is served from one.
  for (const other of ['wss://hushaut.example.com', 'ws://hushaut.example.com', 'ftp://hushaut.example.com']) {
    assert.match(refusal({ ...ACCESS, PUBLIC_ORIGIN: other }), /^PUBLIC_ORIGIN must be an http or https URL/, other);
  }
  assert.equal(loadConfig({ ...ACCESS, PUBLIC_ORIGIN: 'HTTPS://Hushaut.Example.com:443' }).publicOrigin, 'https://hushaut.example.com');
  assert.equal(loadConfig({ ...ACCESS, PUBLIC_ORIGIN: 'http://hushaut.example.com:8080' }).publicOrigin, 'http://hushaut.example.com:8080');
  assert.match(refusal({ ...ACCESS, DISPLAY_TIME_ZONE: 'Mars/Olympus' }), /^DISPLAY_TIME_ZONE must be an IANA zone/);
  for (const bad of ['abc', '-1', '65536', '8080.5', '1e3', ' 80']) {
    assert.match(refusal({ ...ACCESS, PORT: bad }), /^PORT must be a port number/, bad);
    assert.match(refusal({ ...ACCESS, INTERNAL_PORT: bad }), /^INTERNAL_PORT must be a port number/, bad);
  }
  assert.equal(refusal({ ...ACCESS, PORT: '9000', INTERNAL_PORT: '9000' }), 'INTERNAL_PORT must differ from PORT');
  assert.match(refusal({ ...ACCESS, HUSHAUT_COMMIT: 'a b\nc' }), /^HUSHAUT_COMMIT must be/);
  assert.match(refusal({ ...ACCESS, HUSHAUT_COMMIT: 'x'.repeat(65) }), /^HUSHAUT_COMMIT must be/);
});

test('ports: 0 for the public server picks one, 0 for the internal one turns it off', () => {
  const config = loadConfig({ ...ACCESS, PORT: '0', INTERNAL_PORT: '0' });
  assert.equal(config.port, 0);
  assert.equal(config.internalPort, 0);
  assert.equal(loadConfig({ ...ACCESS, PORT: '0', INTERNAL_PORT: '8081' }).internalPort, 8081);
});

test('DUMP_TOKEN: none by default, and one that is set has to be long and made of plain characters', () => {
  assert.equal(loadConfig(ACCESS).dumpToken, null);
  assert.equal(loadConfig({ ...ACCESS, DUMP_TOKEN: '' }).dumpToken, null, 'an empty value counts as not set');
  assert.equal(loadConfig({ AUTH_MODE: 'none', DUMP_TOKEN: 'k'.repeat(40) }).dumpToken, 'k'.repeat(40), 'none mode takes one too');
  const taken = ['a'.repeat(32), 'aB3._~+/-'.repeat(4), `${'b'.repeat(43)}=`, `${'c'.repeat(254)}==`, 'd'.repeat(256)];
  for (const token of taken) assert.equal(loadConfig({ ...ACCESS, DUMP_TOKEN: token }).dumpToken, token, token);
  const refused = [
    'a'.repeat(31),
    'a'.repeat(257),
    `${'a'.repeat(40)} b`,
    ` ${'a'.repeat(40)}`,
    `${'a'.repeat(40)}"`,
    `${'a'.repeat(40)}'`,
    `${'a'.repeat(40)}\\`,
    `${'a'.repeat(40)}$`,
    `${'a'.repeat(40)}\n`,
    `${'a'.repeat(40)}\u00e9`,
    `${'a'.repeat(20)}=${'a'.repeat(20)}`,
    '='.repeat(40),
  ];
  for (const token of refused) {
    const message = refusal({ ...ACCESS, DUMP_TOKEN: token });
    assert.equal(message, 'DUMP_TOKEN must be 32 to 256 characters out of A-Z a-z 0-9 . _ ~ + / - and may end in =', JSON.stringify(token));
  }
  // The refusal goes to the terminal and into a pod's log, so it must not carry what was set.
  assert.ok(!refusal({ ...ACCESS, DUMP_TOKEN: 'secret-but-too-short' }).includes('secret-but-too-short'));
});

test('DUMP_TOKEN takes the characters of a bearer token and no other, tried one by one', () => {
  const allowed = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~+/-');
  const pad = 'a'.repeat(20);
  for (let code = 0; code < 256; code += 1) {
    const char = String.fromCharCode(code);
    const token = `${pad}${char}${pad}`;
    const name = `U+${code.toString(16).padStart(4, '0')}`;
    if (allowed.has(char)) assert.equal(loadConfig({ ...ACCESS, DUMP_TOKEN: token }).dumpToken, token, name);
    else assert.match(refusal({ ...ACCESS, DUMP_TOKEN: token }), /^DUMP_TOKEN must be /, `${name} in the middle`);
  }
});

test('none mode needs nothing, and the only address is the development one', () => {
  const config = loadConfig({ AUTH_MODE: 'none' });
  assert.equal(config.authMode, 'none');
  assert.deepEqual([...config.allowedEmails], [DEV_EMAIL]);
  assert.equal(config.publicOrigin, null);
  assert.equal(config.teamDomain, null);
  assert.equal(loadConfig({ AUTH_MODE: 'none', PUBLIC_ORIGIN: 'http://localhost:8080' }).publicOrigin, 'http://localhost:8080');
  assert.equal(loadConfig({ AUTH_MODE: 'none', DATA_DIR: '/x', HOST: '127.0.0.1', HUSHAUT_COMMIT: 'abc123' }).commit, 'abc123');
});

test('none mode listens on loopback by default, and refuses any other HOST unless told otherwise', () => {
  assert.equal(loadConfig({ AUTH_MODE: 'none' }).host, '127.0.0.1');
  assert.equal(loadConfig(ACCESS).host, '0.0.0.0', 'access mode keeps its default');
  for (const host of ['127.0.0.1', '::1', 'localhost']) assert.equal(loadConfig({ AUTH_MODE: 'none', HOST: host }).host, host);
  for (const host of ['0.0.0.0', '::', '192.0.2.5', '127.0.0.2', 'LOCALHOST', 'example.com']) {
    const message = refusal({ AUTH_MODE: 'none', HOST: host });
    assert.ok(message.startsWith(`HOST ${host} is not a loopback address`), message);
    assert.match(message, /every request is the same made-up member/);
    assert.match(message, /INSECURE_NO_SIGN_IN=1/);
  }
  assert.equal(loadConfig({ AUTH_MODE: 'none', HOST: '0.0.0.0', INSECURE_NO_SIGN_IN: '1' }).host, '0.0.0.0');
  for (const flag of ['true', '0', 'yes', '', '11']) {
    assert.match(refusal({ AUTH_MODE: 'none', HOST: '0.0.0.0', INSECURE_NO_SIGN_IN: flag }), /^HOST 0\.0\.0\.0 is not/, `flag ${flag}`);
  }
});

test('access mode takes any HOST, and INSECURE_NO_SIGN_IN changes nothing there', () => {
  assert.equal(loadConfig({ ...ACCESS, HOST: '192.0.2.5' }).host, '192.0.2.5');
  assert.equal(loadConfig({ ...ACCESS, HOST: '0.0.0.0', INSECURE_NO_SIGN_IN: '1' }).host, '0.0.0.0');
});

// -- Web Push ---------------------------------------------------------------

test('no VAPID setting at all: push is off, and that is no problem', () => {
  const config = loadConfig(ACCESS);
  assert.equal(config.vapid, null);
  assert.deepEqual(config.vapidMissing, []);
});

test('all three VAPID settings: a frozen pair and the contact, ready to sign with', () => {
  const pair = generateVapidKeys();
  const env = { ...ACCESS, VAPID_PUBLIC_KEY: pair.publicKey, VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: 'mailto:admin@example.com' };
  const { vapid, vapidMissing } = loadConfig(env);
  assert.deepEqual(vapidMissing, []);
  assert.equal(vapid.publicKey, pair.publicKey);
  assert.equal(vapid.subject, 'mailto:admin@example.com');
  assert.equal(vapid.publicBytes.length, 65);
  assert.equal(vapid.privateKey.type, 'private');
  assert.ok(Object.isFrozen(vapid));
  assert.equal(loadConfig({ ...env, VAPID_SUBJECT: 'https://hushaut.example.com/contact' }).vapid.subject, 'https://hushaut.example.com/contact');
  assert.ok(!JSON.stringify(Object.keys(vapid)).includes('private_key'));
});

test('some VAPID settings but not all: push stays off and the missing names are reported, never a value', () => {
  const pair = generateVapidKeys();
  const config = loadConfig({ ...ACCESS, VAPID_PUBLIC_KEY: pair.publicKey, VAPID_SUBJECT: 'mailto:admin@example.com' });
  assert.equal(config.vapid, null);
  assert.deepEqual([...config.vapidMissing], ['VAPID_PRIVATE_KEY']);
  assert.deepEqual([...loadConfig({ ...ACCESS, VAPID_PRIVATE_KEY: pair.privateKey }).vapidMissing], ['VAPID_PUBLIC_KEY', 'VAPID_SUBJECT']);
  assert.deepEqual([...loadConfig({ ...ACCESS, VAPID_SUBJECT: '', VAPID_PUBLIC_KEY: '' }).vapidMissing], [], 'empty counts as missing, and all three missing is simply off');
});

test('a VAPID setting that is there but wrong stops the start and names itself, without repeating the value', () => {
  const pair = generateVapidKeys();
  const other = generateVapidKeys();
  const good = { ...ACCESS, VAPID_PUBLIC_KEY: pair.publicKey, VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: 'mailto:admin@example.com' };
  for (const subject of ['admin@example.com', 'mailto:', 'mailto:nobody', 'http://hushaut.example.com', 'ftp://example.com', 'not a url', 'https://user@hushaut.example.com']) {
    assert.equal(refusal({ ...good, VAPID_SUBJECT: subject }), 'VAPID_SUBJECT must be a mailto: address or an https: URL, such as mailto:admin@example.com', subject);
  }
  const message = refusal({ ...good, VAPID_PRIVATE_KEY: other.privateKey });
  assert.match(message, /^VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY: the private key does not belong to the public key; make a pair with "hushaut vapid"$/);
  assert.match(refusal({ ...good, VAPID_PUBLIC_KEY: 'AAAA' }), /^VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY: the public key is not/);
  assert.match(refusal({ ...good, VAPID_PRIVATE_KEY: 'AAAA' }), /^VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY: the private key is not 32 bytes/);
  for (const text of [message, refusal({ ...good, VAPID_PRIVATE_KEY: 'AAAA' })]) for (const secret of [pair.privateKey, other.privateKey]) assert.ok(!text.includes(secret));
});
