// The environment, read and checked once into one frozen object. Nothing else
// in the program looks at process.env, so a wrong value stops the start with
// a message that names it instead of showing up later as a 403 for everybody.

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

  return Object.freeze({
    authMode,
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
    commit,
  });
}
