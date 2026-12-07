// The route table and the lookup in it. A route is
//   { method, path, handler, scope, admin, founder, body, limit }
// and nothing else: a key this file does not know stops the start, so no
// route can carry a flag that switches a rule of the dispatcher off.
//
// `scope` is 'household' (the default) or 'person'. A household route is
// written without its /h/<id> prefix and is reached only under it, by a
// member of that household; `admin: true` lets in the administrators of the
// household only. A person route has no household in its path: it is for an
// address that is signed in, whatever its memberships, and `founder: true`
// narrows it to the addresses that may start a household.
//
// A path is made of literal segments and `:name` segments. A `:name` takes
// the digits of an id and nothing more. The match is made on the raw path as
// the client sent it: nothing is decoded, no dot segment is resolved, a
// trailing slash is another path. That is how /cal/ is kept safe as well
// (ADR 4), and it is why `/expenses/%31` is not `/expenses/1`.

/** The methods a route may have. HEAD is not one: a GET route answers it. */
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const KEYS = new Set(['method', 'path', 'handler', 'scope', 'admin', 'founder', 'body', 'limit']);

/** The most a route may ask for as the size of its body: 1 MiB. */
export const LIMIT_MAX = 1024 * 1024;
export const SCOPES = ['household', 'person'];
const LITERAL = /^[A-Za-z0-9._~-]+$/;
const PARAM = /^:[a-z][A-Za-z0-9]*$/;
/** What a `:name` segment matches: a whole number from 1, without a leading zero. */
const ID = /^[1-9][0-9]{0,14}$/;

/** Splits a route path into its segments, or throws when it is not a path this router can match. */
function compile(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error(`route path must start with a slash: ${String(path)}`);
  if (path === '/') return [];
  const segments = path.slice(1).split('/').map(part => {
    if (PARAM.test(part)) return { param: part.slice(1) };
    // A literal of dots only would read as a dot segment, which nothing here resolves.
    if (LITERAL.test(part) && !/^\.+$/.test(part)) return { literal: part };
    throw new Error(`route path ${path} has a segment this router does not match: "${part}"`);
  });
  const names = segments.filter(s => s.param).map(s => s.param);
  if (new Set(names).size !== names.length) throw new Error(`route path ${path} names a parameter twice`);
  return segments;
}

/**
 * Checks the routes and returns the table. Throws for an unknown key, a
 * method that is not in METHODS, a handler that is no function, a body rule
 * other than JSON on a write, a path that is decided before the table is
 * consulted (/healthz and everything under /cal/), and for two routes with
 * the same method and shape (`/a/:x` and `/a/:y` are the same shape).
 */
export function buildTable(routes) {
  const table = [];
  const seen = new Set();
  for (const route of routes) {
    for (const key of Object.keys(route)) if (!KEYS.has(key)) throw new Error(`route ${route.method} ${route.path} has an unknown key "${key}"`);
    const { method, path, handler, scope = 'household', admin = false, founder = false, body, limit } = route;
    if (!METHODS.includes(method)) throw new Error(`route ${path} has an unsupported method ${String(method)}`);
    if (typeof handler !== 'function') throw new Error(`route ${method} ${path} has no handler`);
    if (!SCOPES.includes(scope)) throw new Error(`route ${method} ${path}: scope must be "household" or "person"`);
    if (typeof admin !== 'boolean' || typeof founder !== 'boolean') throw new Error(`route ${method} ${path}: admin and founder must be true or false`);
    // An administrator is somebody of a household, and a founder somebody
    // without one: a flag of the other scope would never be asked.
    if (admin && scope !== 'household') throw new Error(`route ${method} ${path}: admin belongs to a household route`);
    if (founder && scope !== 'person') throw new Error(`route ${method} ${path}: founder belongs to a person route`);
    // A write always carries a JSON object, and a read never carries a body.
    // The default follows the method; saying the other thing is an error.
    const wanted = method === 'GET' ? 'none' : 'json';
    if (body !== undefined && body !== wanted) throw new Error(`route ${method} ${path}: body must be ${wanted}`);
    // A bigger body is asked for by the route, in bytes, up to a fixed ceiling, and only where a body is read.
    if (limit !== undefined && (wanted !== 'json' || !Number.isSafeInteger(limit) || limit < 1 || limit > LIMIT_MAX)) throw new Error(`route ${method} ${path}: limit must be a size in bytes up to ${LIMIT_MAX}, on a route that reads a body`);
    // These two are answered before the dispatcher is reached (see handle() in
    // server.mjs), so a route there would never run. Worse, a route under /cal/
    // would look as if it were behind the sign-in. It is refused at start.
    if (path === '/healthz' || path.startsWith('/cal/')) throw new Error(`route ${method} ${path} is decided before the dispatcher and must not be in the table`);
    // The household prefix is the dispatcher's. A route that wrote it out
    // would be matched twice over, or never.
    if (path === '/h' || path.startsWith('/h/')) throw new Error(`route ${method} ${path} must be written without the /h/<id> prefix`);
    const segments = compile(path);
    // A person route and a household route may share a path (`GET /` is the
    // choice of household, `GET /h/2/` the overview): they are matched apart.
    const shape = `${scope} ${method} /${segments.map(s => (s.param ? ':' : s.literal)).join('/')}`;
    if (seen.has(shape)) throw new Error(`route ${method} ${path} is defined twice`);
    seen.add(shape);
    table.push(Object.freeze({ method, pattern: path, segments, handler, scope, admin, founder, body: wanted, limit }));
  }
  return table;
}

/** The ids of `segments` read from the raw `parts` of a path, or null when they do not fit. */
function read(segments, parts) {
  if (segments.length !== parts.length) return null;
  const params = {};
  for (const [i, segment] of segments.entries()) {
    if (segment.literal !== undefined) {
      if (parts[i] !== segment.literal) return null;
    } else if (ID.test(parts[i])) {
      params[segment.param] = Number(parts[i]);
    } else {
      return null;
    }
  }
  return params;
}

/**
 * Looks `method` and the raw `path` up among the routes of `scope`. Returns
 * `{ route, params }`, or `{ allowed }` with the methods the path does have (a
 * 405), or null (a 404). HEAD takes the GET route.
 */
export function lookup(table, method, path, scope = 'household') {
  const parts = path === '/' ? [] : path.slice(1).split('/');
  const wanted = method === 'HEAD' ? 'GET' : method;
  const allowed = new Set();
  for (const route of table) {
    if (route.scope !== scope) continue;
    const params = read(route.segments, parts);
    if (!params) continue;
    if (route.method === wanted) return { route, params };
    allowed.add(route.method);
  }
  if (!allowed.size) return null;
  // A GET route answers HEAD as well, so the Allow header says so.
  if (allowed.has('GET')) allowed.add('HEAD');
  return { allowed: [...allowed].sort() };
}
