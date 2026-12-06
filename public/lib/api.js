// How a page script talks to the server: one function, `call`. It sends JSON
// with the header that makes Access answer an expired session with 401
// instead of a redirect to its login page (which fetch could not show), and
// it never throws: a failed call is a result, so a form can always show
// something.

/** How long a call may take before it is given up, in milliseconds. */
export const TIMEOUT_MS = 15_000;

/**
 * `call(method, path, body)` resolves with `{ status, data }`: the HTTP
 * status and the JSON the server sent (null when the answer was not JSON).
 * Status 0 means no answer came: the network is down, or, with
 * `timeout: true`, the server did not answer within TIMEOUT_MS. A 401 means
 * the Access session has ended; the page shows the session notice (form.js).
 * `body` is sent for any method but GET and HEAD, `{}` when there is none,
 * because the server wants a JSON object from every write.
 */
export async function call(method, path, body) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  const writes = method !== 'GET' && method !== 'HEAD';
  try {
    const res = await fetch(path, {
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
