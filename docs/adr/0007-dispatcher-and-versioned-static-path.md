# 7. One dispatcher, and static files under the version

## Context

Until 0.1.x the public server was one function with an `if` per path. That
was fine for four pages. The expenses, the settlement and the export add
about thirty routes, written by three people who do not read each other's
code, and every one of them that changes something has to refuse a request
from another site, refuse a person the household does not know, cap the body,
and turn a store error into an answer without printing what the person typed.
A rule that each handler has to remember is a rule that one of them forgets.

Static files had a second problem. They were served under `/static/<name>`
with `?v=<version>` on the link, kept for five minutes. A page and its script
could come from two releases for five minutes after an update, and the script
imports its helpers with a relative path, which dropped the query.

## Decision

A route is a table entry, `{ method, path, handler, member, body }`, and the
dispatcher in `src/web/server.mjs` is the only code that reads a request and
the only code that writes an answer. It goes through the same steps in the
same order for every request:

1. Identify the caller from the Access token. No valid token is 403: a page
   for the browser, JSON under `/api/`.
2. Serve `/static/`, `/manifest.webmanifest` and `/sw.js` (GET only).
3. A method other than GET and HEAD must come from this site and carry
   `X-Requested-With`. "From this site" means `Sec-Fetch-Site: same-origin`
   when the browser sends it, and, when `PUBLIC_ORIGIN` is set, an `Origin`
   header that equals it. With neither to go by the request is refused.
   Otherwise it is 403, before the route is looked up.
4. Look up the route: 404 for no path, 405 with `Allow` for another method.
5. The member. A route is behind the check unless it says `member: false`, and
   a member set inactive is refused on every route. A page without a member
   goes to `/welcome`, an API call gets 403.
6. The body, for a route that says `body: 'json'`: the content type must be
   JSON (415), a `content-length` above 16 KiB is 413 before a byte is read
   and the connection is closed, a body that grows past it is 413 the same
   way, and anything but a JSON object is 400.
7. The handler. It returns `page()`, `json()`, `redirect()` or `download()`;
   anything else is a bug and a 500.
8. A store error becomes an answer by the name of its class and its fields
   (`ValidationError` 400, `ConflictError` 409, `StaleError` 409 with the
   stored version, `NotFoundError` 404), so the web layer does not import the
   store. Any other error is a 500, and the log holds the method, the route
   pattern and the class name, never the message.

A route cannot opt out of steps 1, 3 and 6: the table builder throws on a key
it does not know, so there is no flag to set. `member: false` is the only
relaxation, and it leaves the site check where it is. The path is matched on
the raw text. Nothing is decoded and a trailing slash is a different path, an
`:id` is one to fifteen digits without a leading zero, and the handler gets it
as a number. That is the rule `/cal/` already needed, now kept in one place.

Static files are served under `/static/<version>/<path>`, kept for a year as
immutable. Any other version is a 404. The stylesheet and the scripts reach
what they use by a relative path, so it carries the version by itself. The
unversioned `/static/<path>` stays for what an installed app or an old
manifest still names, kept for five minutes (scripts: asked for again each
time). The file map is made at start-up from `public/`, so a path that is not
in it is a 404 and the request is never turned into a file name. The service
worker stays at `/sw.js`, because a worker's scope is its path.

Texts moved from two files to a folder per language, one file per feature. A
key that two files define stops the start, so three people can add texts
without a merge conflict and without one overriding another.

## Consequences

- A new feature adds a file under `src/web/routes/`, one under
  `src/web/pages/` and one text file per language. It touches none of the
  files above, and the dispatcher's tests walk the whole route table, so it
  gets the site check, the member check and the body limits tested without
  writing them.
- Nothing can opt out by mistake, and nothing can opt out on purpose either:
  a feature that needs to receive a form from another site (a payment
  provider's call back, say) needs a change to the dispatcher and a new
  record here.
- The raw path rule means a link with an encoded id, a trailing slash or a
  leading zero is a 404. The app writes none of them.
- A page and its script and stylesheet always come from one release, and the
  browser never asks for them again within a year. The cost is a larger
  cache: each release leaves its files in the browser until the service
  worker's old cache is deleted on the next activation.
- The version is `package.json`'s, and a file under it is kept for a year, so
  every image that changes anything under `public/` must carry a new version.
  A hotfix image with the same version string would never reach an installed
  client that already holds the old files.
- A store error thrown while a page is read is answered as an error page
  (400 or 409), not as JSON, so a link with a value the store refuses does not
  show raw JSON. Under `/api/` and for a write it stays JSON.
- `/healthz` and everything under `/cal/` are decided before the dispatcher,
  so the route table refuses a route there at start.
- The 403, 404, 405, 413, 415 and 500 answers are pages or JSON in the
  person's language, not plain text. A script that read the old English
  `forbidden` text has to read the status.
- Part of the dispatcher is generic over its routes, which makes a mistake
  there affect every route. The tests are written against the table and not
  against single pages for that reason.
