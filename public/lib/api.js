// How a page script talks to the server: one function, `call`. It sends JSON
// with the header that makes Access answer an expired session with 401
// instead of a redirect to its login page (which fetch could not show), and
// it never throws: a failed call is a result, so a form can always show
// something.
//
// A household's pages and API live under /h/<id>/. The server writes that
// prefix on the body (`data-base`), and this file is the one place that adds
// it: `call` and `go` take a path as the pages know it (`/api/expenses`,
// `/expenses?saved=1`), so no other script knows the household.

/** Paths of the API that belong to no household, and so are never prefixed. */
const PERSON_PATHS = ['/api/households'];

/** The household prefix of this page, `/h/2`, or an empty text on a page that has none. */
export function baseOf() {
  return (typeof document !== 'undefined' && document.body?.dataset?.base) || '';
}

/**
 * `path` with this page's household in front. A path that names a household
 * already (`/h/3/expenses`, the way the server writes the addresses it puts
 * in a data attribute) is left as it is, so it never gets the prefix twice,
 * and so is a path of the API that has no household.
 */
export function withBase(path) {
  const base = baseOf();
  if (!base || /^\/h\/[0-9]/.test(path) || PERSON_PATHS.includes(path)) return path;
  return `${base}${path}`;
}

/** Goes to the page `path` of this household. Everything that leaves a page for another one uses this, not `location.assign`. */
export function go(path) {
  location.assign(withBase(path));
}

/** How long a call may take before it is given up, in milliseconds. */
export const TIMEOUT_MS = 15_000;

/**
 * `call(method, path, body)` resolves with `{ status, data }`: the HTTP
 * status and the JSON the server sent (null when the answer was not JSON).
 * Status 0 means no answer came: the network is down, or, with
 * `timeout: true`, the server did not answer within TIMEOUT_MS. A 401 means
 * the Access session has ended; the page shows the session notice (form.js).
 * `body` is sent for any method but GET and HEAD, `{}` when there is none,
 * because the server wants a JSON object from every write. A fourth argument
 * `{ timeoutMs }` gives a call another limit than TIMEOUT_MS: a photo upload
 * on a slow mobile line, and the model that reads a receipt, take longer.
 */
export async function call(method, path, body, { timeoutMs = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const writes = method !== 'GET' && method !== 'HEAD';
  try {
    const res = await fetch(withBase(path), {
      method,
      credentials: 'same-origin',
      signal: controller.signal,
      headers: { 'x-requested-with': 'XMLHttpRequest', ...(writes ? { 'content-type': 'application/json' } : {}) },
      ...(writes ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // Not JSON: an error page from something in front of the app.
    }
    return { status: res.status, data };
  } catch {
    return timedOut ? { status: 0, data: null, timeout: true } : { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}
