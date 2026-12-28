// The environment, read and checked once into one frozen object. Nothing else
// in the program looks at process.env, so a wrong value stops the start with
// a message that names it instead of showing up later as a 403 for everybody.
import { importVapidKeys } from './push/crypto.mjs';

/** A setting that is missing or wrong; the message is meant for the operator. */
export class ConfigError extends Error {}

/** The address every request has with AUTH_MODE=none, for a laptop. */
export const DEV_EMAIL = 'dev@example.com';

/** The values of HOST that AUTH_MODE=none accepts without INSECURE_NO_SIGN_IN. */
export const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** Reads a setting that has no default; an empty value counts as missing. */
function required(env, name) {
  if (!env[name]) throw new ConfigError(`${name} must be set`);
  return env[name];
}

/** A TCP port from a setting: a whole number from 0 to 65535. */
function port(env, name, fallback) {
  const raw = env[name] || String(fallback);
  const n = Number(raw);
  if (!/^\d{1,5}$/.test(raw) || n > 65535) throw new ConfigError(`${name} must be a port number from 0 to 65535`);
  return n;
}

/**
 * The Web Push settings. All three missing is the normal case: push is off and
 * `vapid` is null. Some missing is a half-finished setup, which also leaves push
 * off, and `missing` names the variables so that the start can say so. A value
 * that is there but wrong is a ConfigError, like every other option: a key that
 * does not belong together would be found out only when the first send fails.
 * The message names the variable and never repeats its value.
 */
function vapidSettings(env) {
  const names = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'];
  const missing = names.filter(name => !env[name]);
  if (missing.length) return { vapid: null, missing: missing.length === names.length ? [] : missing };
  const subject = env.VAPID_SUBJECT;
  // RFC 8292: a mailto: address or an https: URL that the push service may use to reach the operator.
  const mail = /^mailto:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(subject);
  const https = (() => {
    try {
      const url = new URL(subject);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  })();
  if (!mail && !https) throw new ConfigError('VAPID_SUBJECT must be a mailto: address or an https: URL, such as mailto:admin@example.com');
  let keys;
  try {
    keys = importVapidKeys(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  } catch (err) {
    throw new ConfigError(`VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY: ${err.message}; make a pair with "hushaut vapid"`);
  }
  return { vapid: Object.freeze({ publicKey: env.VAPID_PUBLIC_KEY, publicBytes: keys.publicBytes, privateKey: keys.privateKey, subject }), missing: [] };
}

/** How long the receipt model may take, in seconds, when RECEIPT_MODEL_TIMEOUT says nothing. */
export const RECEIPT_MODEL_TIMEOUT_DEFAULT = 60;

/**
 * The settings of reading a receipt photo with the operator's own model. Both
 * RECEIPT_MODEL_URL and RECEIPT_MODEL missing is the normal case: the feature
 * is off and `receiptModel` is null. One of them missing is a half-finished
 * setup, which also leaves it off, and `missing` names the variable so that the
 * start can say so. A value that is there but wrong is a ConfigError, whichever
 * way the other one stands, because it would only show up when somebody presses
 * the button. The address is the operator's own: there is no list of hosts,
 * but it must be a bare base address (http or https, a host, no credentials, no
 * query, no fragment) and the message never repeats it.
 */
function receiptModelSettings(env) {
  let url = null;
  if (env.RECEIPT_MODEL_URL) {
    let parsed;
    try {
      parsed = new URL(env.RECEIPT_MODEL_URL);
    } catch {
      throw new ConfigError('RECEIPT_MODEL_URL must be a URL such as http://model.example.com:11434');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new ConfigError('RECEIPT_MODEL_URL must be an http or https URL');
    if (!parsed.hostname) throw new ConfigError('RECEIPT_MODEL_URL must name a host');
    if (parsed.username || parsed.password) throw new ConfigError('RECEIPT_MODEL_URL must not carry a user name or a password');
    if (parsed.search || parsed.hash) throw new ConfigError('RECEIPT_MODEL_URL must be a base address, without a query or a fragment');
    url = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  }
  if (env.RECEIPT_MODEL && !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/.test(env.RECEIPT_MODEL)) {
    throw new ConfigError('RECEIPT_MODEL must be a model name such as llava:13b (letters, digits and . _ : / @ -, at most 100)');
  }
  let timeoutS = RECEIPT_MODEL_TIMEOUT_DEFAULT;
  if (env.RECEIPT_MODEL_TIMEOUT) {
    timeoutS = Number(env.RECEIPT_MODEL_TIMEOUT);
    if (!/^\d{1,3}$/.test(env.RECEIPT_MODEL_TIMEOUT) || timeoutS < 1 || timeoutS > 300) throw new ConfigError('RECEIPT_MODEL_TIMEOUT must be a whole number of seconds from 1 to 300');
  }
  const missing = ['RECEIPT_MODEL_URL', 'RECEIPT_MODEL'].filter(name => !env[name]);
  if (missing.length) return { receiptModel: null, missing: missing.length === 2 ? [] : missing };
  return { receiptModel: Object.freeze({ url, model: env.RECEIPT_MODEL, timeoutMs: timeoutS * 1000 }), missing: [] };
}

const SERVICE_ACCOUNT_DIR = '/var/run/secrets/kubernetes.io/serviceaccount';

/** The accounts of WORKLOAD_ACCOUNTS, checked. No message repeats a value: the list holds an address. */
function workloadAccounts(raw) {
  const wrong = what => new ConfigError(`WORKLOAD_ACCOUNTS ${what}`);
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    throw wrong('must be a JSON array');
  }
  if (!Array.isArray(list) || list.length < 1 || list.length > 20) throw wrong('must be a JSON array of 1 to 20 accounts');
  const users = new Set();
  return Object.freeze(list.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).sort().join() !== 'email,households,user,via') {
      throw wrong('needs exactly "user", "email", "households" and "via" in every account');
    }
    const { user, email, households, via } = entry;
    if (typeof user !== 'string' || !/^[^\s]{1,253}$/.test(user) || users.has(user)) throw wrong('needs a "user" that is a Kubernetes user name, each one once');
    users.add(user);
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email)) throw wrong('needs an "email" that is the sign-in address of a member');
    if (!Array.isArray(households) || !households.length || !households.every(id => Number.isSafeInteger(id) && id >= 1)) throw wrong('needs "households" that is a list of household numbers');
    if (typeof via !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,19}$/.test(via)) throw wrong('needs a "via" of at most 20 lower-case letters, digits, - and _');
    return Object.freeze({ user, email: email.toLowerCase(), households: Object.freeze([...households]), via });
  }));
}

/**
 * The settings of workload tokens. Nothing set is the normal case: `null`.
 * Unlike push or the receipt model, a half-finished setup stops the start: it
 * is about who gets in, and "off without a word" would be found out late.
 */
function workloadSettings(env, authMode) {
  const names = ['WORKLOAD_AUDIENCE', 'WORKLOAD_ACCOUNTS', 'WORKLOAD_API_URL', 'WORKLOAD_API_TOKEN_FILE', 'WORKLOAD_API_CA_FILE'];
  if (!names.some(name => env[name])) return null;
  const audience = required(env, 'WORKLOAD_AUDIENCE');
  const accounts = workloadAccounts(required(env, 'WORKLOAD_ACCOUNTS'));
  if (authMode !== 'access') throw new ConfigError('workload tokens need AUTH_MODE=access');
  let url;
  try {
    url = new URL(env.WORKLOAD_API_URL || 'https://kubernetes.default.svc');
  } catch {
    throw new ConfigError('WORKLOAD_API_URL must be an https URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw new ConfigError('WORKLOAD_API_URL must be an https URL without a user name');
  return Object.freeze({
    audience,
    accounts,
    apiUrl: url.origin,
    tokenFile: env.WORKLOAD_API_TOKEN_FILE || `${SERVICE_ACCOUNT_DIR}/token`,
    caFile: env.WORKLOAD_API_CA_FILE || `${SERVICE_ACCOUNT_DIR}/ca.crt`,
  });
}

/**
 * Turns `env` into the configuration, or throws a ConfigError. Pure: the
 * caller passes process.env, a test passes an object.
 */
export function loadConfig(env) {
  const authMode = env.AUTH_MODE || 'access';
  if (!['access', 'none'].includes(authMode)) throw new ConfigError('AUTH_MODE must be "access" or "none"');

  // A trailing slash or a path would never equal a browser's Origin header,
  // and the same-origin check would then refuse every write with nothing in
  // the log to say why. So only a bare origin is taken, and normalised.
  let publicOrigin = null;
  if (authMode === 'access') required(env, 'PUBLIC_ORIGIN');
  if (env.PUBLIC_ORIGIN) {
    let url;
    try {
      url = new URL(env.PUBLIC_ORIGIN);
    } catch {
      throw new ConfigError('PUBLIC_ORIGIN must be a URL such as https://hushaut.example.com');
    }
    // wss: and ftp: URLs have an origin too, but no page is ever served from
    // one, so every POST would be refused with nothing to say why.
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ConfigError('PUBLIC_ORIGIN must be an http or https URL');
    publicOrigin = url.origin;
  }

  let teamDomain = null;
  let audience = null;
  // With AUTH_MODE=none the one made-up address is the one founder.
  let allowedEmails = [DEV_EMAIL];
  if (authMode === 'access') {
    // A scheme on the team domain would never equal a token's issuer.
    teamDomain = required(env, 'CF_ACCESS_TEAM_DOMAIN').replace(/^https?:\/\//, '').replace(/\/+$/, '');
    audience = required(env, 'CF_ACCESS_AUD');
    // The addresses that may start a household (founders). Everybody else
    // gets in only by being invited, as a member with their address.
    allowedEmails = required(env, 'ALLOWED_EMAILS').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!allowedEmails.length) throw new ConfigError('ALLOWED_EMAILS must list at least one address that may start a household');
  }

  const timeZone = env.DISPLAY_TIME_ZONE || 'Europe/Zurich';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
  } catch {
    throw new ConfigError('DISPLAY_TIME_ZONE must be an IANA zone such as Europe/Zurich');
  }

  const listenPort = port(env, 'PORT', 8080);
  const internalPort = port(env, 'INTERNAL_PORT', 8081);
  if (internalPort !== 0 && internalPort === listenPort) throw new ConfigError('INTERNAL_PORT must differ from PORT');

  // With AUTH_MODE=none every request is the same made-up member, so the
  // server may only listen where the person at the keyboard is. Another
  // address needs INSECURE_NO_SIGN_IN=1, which says out loud that this is
  // wanted.
  const host = env.HOST || (authMode === 'none' ? '127.0.0.1' : '0.0.0.0');
  if (authMode === 'none' && !LOOPBACK.has(host) && env.INSECURE_NO_SIGN_IN !== '1') {
    throw new ConfigError(`HOST ${host} is not a loopback address, and with AUTH_MODE=none every request is the same made-up member; use 127.0.0.1, or set INSECURE_NO_SIGN_IN=1 if that is really meant`);
  }

  // The token /dump asks for. It is all that stands between the database and
  // whoever reaches the internal port, so a short one is refused. The
  // characters are the ones RFC 6750 gives a bearer token: no quote, no
  // backslash and no space, so a shell script or a curl config line carries
  // it without escaping. The message never repeats the value.
  const dumpToken = env.DUMP_TOKEN || null;
  if (dumpToken !== null && !(dumpToken.length >= 32 && dumpToken.length <= 256 && /^[A-Za-z0-9._~+/-]+=*$/.test(dumpToken))) {
    throw new ConfigError('DUMP_TOKEN must be 32 to 256 characters out of A-Z a-z 0-9 . _ ~ + / - and may end in =');
  }

  // The option that fetches the picture of the sign-in account. Off unless it
  // is "1". It asks Cloudflare Access for the identity, so it needs Access.
  const rawPicture = env.SIGNIN_PICTURE || '0';
  if (!['0', '1'].includes(rawPicture)) throw new ConfigError('SIGNIN_PICTURE must be 1 (on) or 0 (off, the default)');
  const signInPicture = rawPicture === '1';
  if (signInPicture && authMode !== 'access') throw new ConfigError('SIGNIN_PICTURE=1 needs AUTH_MODE=access, because the picture comes from the Access identity');

  // The commit goes into /version, so it is kept to what a commit id looks like.
  const commit = env.HUSHAUT_COMMIT || 'unknown';
  if (!/^[0-9A-Za-z._-]{1,64}$/.test(commit)) throw new ConfigError('HUSHAUT_COMMIT must be a short commit id');

  const { vapid, missing: vapidMissing } = vapidSettings(env);
  const { receiptModel, missing: receiptModelMissing } = receiptModelSettings(env);

  const workload = workloadSettings(env, authMode);

  return Object.freeze({
    authMode,
    workload,
    publicOrigin,
    teamDomain,
    audience,
    allowedEmails: Object.freeze(allowedEmails),
    dataDir: env.DATA_DIR || '/data',
    port: listenPort,
    host,
    internalPort,
    dumpToken,
    timeZone,
    signInPicture,
    vapid,
    vapidMissing: Object.freeze(vapidMissing),
    receiptModel,
    receiptModelMissing: Object.freeze(receiptModelMissing),
    commit,
  });
}
