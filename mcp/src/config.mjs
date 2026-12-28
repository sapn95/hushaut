// The environment, read once into one frozen object, or a ConfigError whose
// message names the variable and never repeats its value: a value here may be
// a command line with a secret in it.

/** A setting that is missing or wrong; the message is meant for the person who registers the server. */
export class ConfigError extends Error {}

/** The hosts that may be reached over plain http: the machine itself. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The header the token is sent in when HUSHAUT_TOKEN_HEADER says nothing. Cloudflare Access accepts it on the edge. */
export const DEFAULT_TOKEN_HEADER = 'cf-access-token';

/** The header of a workload token (HUSHAUT_TOKEN_FILE), and the in-cluster names that may be reached over http with one. */
export const WORKLOAD_HEADER = 'x-workload-token';
const CLUSTER_HOST = /\.svc(\.cluster\.local)?$/;

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_TOKEN_TIMEOUT_MS = 20_000;

/**
 * Splits a command line into an argument list, the same way everywhere, with no shell:
 *
 * - A value that starts with `[` is a JSON array of strings, taken as it is.
 * - Anything else is cut at spaces and tabs. A part in double or single
 *   quotes keeps its spaces and loses the quotes, and a quote may sit in the
 *   middle of a word (`-app="https://a b"`). There is no escape character, no
 *   variable, no `~`, no glob and no operator: `|`, `;`, `&`, `$` and `*` are
 *   ordinary letters.
 */
export function splitCommand(text) {
  const value = String(text).trim();
  if (value === '') throw new ConfigError('the command is empty');
  if (value.includes('\0')) throw new ConfigError('the command holds a NUL character');
  if (value.startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new ConfigError('the command looks like a JSON array but is not valid JSON');
    }
    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 32 || !parsed.every(part => typeof part === 'string') || parsed[0] === '') {
      throw new ConfigError('a JSON command must be an array of 1 to 32 strings with a program first');
    }
    return parsed;
  }
  const parts = [];
  let current = '';
  let inWord = false;
  let quote = null;
  for (const ch of value) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === ' ' || ch === '\t') {
      if (inWord) parts.push(current);
      current = '';
      inWord = false;
    } else {
      current += ch;
      inWord = true;
    }
  }
  if (quote) throw new ConfigError('the command has a quote that is never closed');
  if (inWord) parts.push(current);
  if (parts.length < 1 || parts.length > 32 || parts[0] === '') throw new ConfigError('the command must name a program and at most 31 arguments');
  return parts;
}

/** A whole number from `min` to `max` in a variable, or the fallback when it is not set. */
function number(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!/^\d{1,9}$/.test(raw) || n < min || n > max) throw new ConfigError(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

/** Reads `env` into the configuration. Pure: the caller passes process.env, a test passes an object. */
export function loadConfig(env) {
  const raw = env.HUSHAUT_URL;
  if (!raw) throw new ConfigError('HUSHAUT_URL must be set to the address of the instance, such as https://hushaut.example.com');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError('HUSHAUT_URL must be a URL such as https://hushaut.example.com');
  }
  const tokenFile = env.HUSHAUT_TOKEN_FILE || null;
  // Two ways to sign in at once would leave open which identity a request has.
  if (tokenFile && env.HUSHAUT_TOKEN_COMMAND) throw new ConfigError('set HUSHAUT_TOKEN_FILE or HUSHAUT_TOKEN_COMMAND, not both');
  if (tokenFile && env.HUSHAUT_TOKEN_HEADER) throw new ConfigError('HUSHAUT_TOKEN_HEADER belongs to HUSHAUT_TOKEN_COMMAND; a token from HUSHAUT_TOKEN_FILE goes in x-workload-token');
  const cluster = Boolean(tokenFile) && CLUSTER_HOST.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (LOCAL_HOSTS.has(url.hostname) || cluster))) {
    throw new ConfigError('HUSHAUT_URL must be an https address (http is accepted only for localhost, 127.0.0.1 and [::1], and with HUSHAUT_TOKEN_FILE for names ending in .svc or .svc.cluster.local)');
  }
  if (url.username || url.password) throw new ConfigError('HUSHAUT_URL must not carry a user name or a password');
  if (url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new ConfigError('HUSHAUT_URL must be the bare address of the instance, without a path, a query or a fragment');

  let household = null;
  if (env.HUSHAUT_HOUSEHOLD) {
    if (!/^[1-9][0-9]{0,14}$/.test(env.HUSHAUT_HOUSEHOLD)) throw new ConfigError('HUSHAUT_HOUSEHOLD must be the number of a household, such as 1');
    household = Number(env.HUSHAUT_HOUSEHOLD);
  }

  let tokenCommand = null;
  if (env.HUSHAUT_TOKEN_COMMAND) {
    try {
      tokenCommand = splitCommand(env.HUSHAUT_TOKEN_COMMAND);
    } catch (err) {
      throw new ConfigError(`HUSHAUT_TOKEN_COMMAND: ${err.message}`);
    }
  }
  const tokenHeader = tokenFile ? WORKLOAD_HEADER : (env.HUSHAUT_TOKEN_HEADER || DEFAULT_TOKEN_HEADER).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(tokenHeader)) throw new ConfigError('HUSHAUT_TOKEN_HEADER must be a header name such as cf-access-token');

  return Object.freeze({
    origin: url.origin,
    household,
    tokenCommand: tokenCommand ? Object.freeze(tokenCommand) : null,
    tokenHeader,
    tokenFile,
    requestTimeoutMs: number(env, 'HUSHAUT_REQUEST_TIMEOUT_MS', DEFAULT_REQUEST_TIMEOUT_MS, 500, 120_000),
    tokenTimeoutMs: number(env, 'HUSHAUT_TOKEN_TIMEOUT_MS', DEFAULT_TOKEN_TIMEOUT_MS, 200, 120_000),
  });
}
