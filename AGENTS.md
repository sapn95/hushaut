# Working on hushaut

`README.md` says what hushaut is and how to run it. Read it first. This file
is for an agent changing the code: how a change gets in, the conventions the
code keeps, and the traps that have already been stepped in.

## How a change gets in

1. A branch, never `main`. Commits carry the owner's GitHub noreply address
   (`sapn95@users.noreply.github.com`) and no co-author trailer.
2. `npm run gate`: lint, `scripts/hygiene.mjs`, and the tests with coverage
   (90 % lines and functions, 80 % branches). Hygiene reads tracked files, so
   `git add` a new file before the gate, or CI finds what the gate did not.
   The hygiene script and its tests need `git`.
3. A pull request with a plain-English body: what changed, why, and how it
   was checked. CI runs the gate on Node 22, 24 and 26, builds the image,
   checks the example manifests, lints the workflows and scans for secrets.
4. Review: the CodeRabbit CLI once on the final branch
   (`coderabbit review --agent --base main`). When it is rate limited, review
   the diff by hand and say so on the pull request.
5. `gh pr merge --rebase`.

A release is a commit of its own, last on the pull request it ships with:
`npm version <minor|patch> --no-git-tag-version`, then the same number as the
image tag in `deploy/kubernetes/example/` (`deployment.yaml` and
`kustomization.yaml`, a test compares them), committed as
`Release x.y.z`. After the merge, tag that commit on `main`
(`git tag -a vx.y.z -m vx.y.z`) and push the tag. `release.yml` builds the
image for amd64 and arm64, pushes it with a provenance attestation and makes
the GitHub release.

Dependency updates come from Dependabot: one grouped pull request per
ecosystem per week, which merges itself once the checks are green
(`.github/workflows/dependabot-auto-merge.yml`, the same file in every
repository of the owner; do not edit it here). The label `no-automerge` holds
one. `renovate.json` switches Renovate off here, so that the two never open
the same pull request. Neither reads `deploy/kubernetes/example/`: the images
pinned in `cronjob-dump.yaml` are bumped by hand.

## Conventions

- No runtime dependency, no framework, no build step. Node's own modules do
  the work: `node:http`, `node:crypto` for the Access token, `node:zlib` for
  the icons, `node:sqlite` for storage.
- Only `src/store/db.mjs` imports `node:sqlite`. A test enforces it.
- A household owns every row. Stores are bound: `stores.forHousehold(id)`
  returns `members`, `household`, `expenses`, `receipts`, `settlements`, `events`,
  `list`, `feeds` (a member's own link), `repeating`, `ledger`, `close` and `exporter` for that one household, and a handler reaches them through
  `ctx.stores`. Only `stores.access` is unbound (memberships, starting a
  household), and `stores.feeds.lookup(token)`, which has no household because
  the request that calls it carries only the token. A new table gets `household_id`, a trigger that refuses a
  cross-household row, and its store inside `forHousehold`. A query on a
  household table names `household_id`; `test/store-sql-net.test.mjs` fails
  on one that does not. The net reads its tables from the migrated schema
  (every table with the column), and it also fails for such a table that no
  file in `src/store/` reads or writes yet: a migration comes with its store.
- Pages, API calls and links live under `/h/<id>/`. Build a link from
  `ctx.base` (server) or `go()` and `call()` in `public/lib/api.js`
  (browser), never from a bare path. A route's `scope` is `'household'` (the
  default; the handler gets the bound stores) or `'person'` (`stores` is the
  unbound set, as for `/switch`), and `admin: true` means administrators only. A person who is
  no member of `<id>` gets the same 404 as for an id that does not exist.
- A sign-in address is read only by `members.adminList` for the administration
  page, and by the access check in `src/store/access.mjs`. No page, answer,
  export, log line or history row holds one. Admin handlers pick fields one by
  one; they never spread a row.
- Everything that goes into a page goes through `esc()` in
  `src/web/pages/layout.mjs`. Browser scripts set text with `textContent`.
  The CSP allows no inline script or style and no `style` attribute, so a
  page's behaviour is a file in `public/` and its data reaches the script
  through `data-` attributes or the API.
- A feature is a file per folder, picked up by name: its routes in
  `src/web/routes/`, its pages in `src/web/pages/`, its texts in
  `src/i18n/de/` and `src/i18n/en/`. No list to edit. A text key defined in
  two files stops the start.
- Handlers return `page()`, `json()`, `redirect()` or `download()` from
  `src/web/answers.mjs`. Only the dispatcher in `src/web/server.mjs` writes
  to the socket. A GET changes nothing.
- A store error (`src/store/errors.mjs`) becomes 400, 404, 409 or 423 in the
  dispatcher (`LockedError`, a booking in a closed month, is the 423). A new error key goes into `ERROR_KEYS` and gets a text in both
  languages: the refusals of one feature with that feature's texts, the
  shared ones in `store-errors.mjs`.
- Period arithmetic lives in `public/lib/period.js` (days, stays, the
  per-day weights), next to `split.js`; both stay free of Node and DOM names
  (the shared-modules block in `eslint.config.mjs` lists them, and
  `test/lib-modules.test.mjs` checks it). A period is split per day: each day
  carries amount/days, shared by those who were in the household that day. The
  rounding leftover goes by the `split.js` rule, to the payer.
- A repeating entry is not a booking. The store books each due day as an
  ordinary expense or settlement with `repeating_id` and `due_day`, and SQL
  allows one row per entry and due day. What is due is booked at start and
  every hour (`bin/hushaut.mjs`), and in the routes right after a write of an
  entry (`bookAfter()` in `src/web/routes/repeating.mjs`). A GET never books.
  The log line holds counts and nothing else. Due days come from `dueDays()`
  in `public/lib/repeat.js`, the one function that booking and projection
  share.
- The page of an expense with a period reads the days of each share from the
  stored share (`share.days`), never from the stays as they are now. A stay
  may have been corrected since the booking. The form gets the stays as
  `data-stays` and weighs the preview with the same `computeShares` the server
  uses.
- A repeating expense is written with the expense form: `expenseFormHtml()` in
  `src/web/pages/expense-form.mjs` with `repeating: true`, and the same
  `public/expense-form.js` (it reads `data-repeating`). A standing order has
  its own small form, in `public/repeating.js`. The schedule card and the
  words for a rhythm are in `src/web/pages/repeating-parts.mjs`, apart from
  `repeating.mjs`, because the expense form imports them.
- The year view marks a month still to come by tint, a dashed edge and the
  word "Projected", and every amount that no booking backs by a star and a
  hidden word. Colour is never the only sign. The table scrolls inside its own
  box (`.table-scroll`) and the first column sticks, so a phone scrolls the
  table and not the page.
- Money is whole Rappen in an integer, everywhere. It is read and printed
  only by `public/lib/money.js`, and shares come only from
  `public/lib/split.js`. Both run in the browser and on the server.
- The balance is never stored. `src/store/ledger.mjs` works it out from the
  rows.
- The month close (`src/store/close.mjs`, `forHousehold(id).close`, page
  `/close`, API `POST /api/close` and `POST /api/reopen`, texts in
  `i18n/*/close.mjs`). Closing writes, in one transaction, the balance of every
  member at the end of the open month as the carry of the next one (source
  `close`, one row per member with a balance, the sum is 0) and moves `open_month` on by one.
  The balance at the end of a month is `ledger.balances({ before })` with the
  first day of the next month: rows dated later (a booking may be dated
  tomorrow) are not in it, and a balance that counted them would carry them
  twice. Only the open month can be closed and only when today (the household's
  zone, `todayIn`) is past its last day. The month the page showed is the
  version: both writes take `{ month }`, and any other month than the open one
  is a 409 (`error.close.stale`, field `version`), so a repeat writes nothing.
  The route books what is due (`bookDue`) before it closes. A reopen needs a
  closed month (`open_month > start_month`), deletes the `close` carry of the
  open month and moves back, and is refused (`error.reopen.booked`) while any
  live booking of a person, one without `repeating_id`, is dated in the open
  month or after: system bookings and deleted rows do not count. The balance is
  one number before a close, after it and after a reopen. `test/close.test.mjs`
  proves it over periods, a fixed split, repeating entries and settlements,
  from the ledger, the statement, the settle-up, the export and the year view.
  A new place that shows a balance or a carry must be added to `everything()`
  in that test.
- A booking in a closed month is a `LockedError` (423, field `day`): a new or
  moved day (`checkDay`, `error.day.closed`) and every write on a stored row
  (`guardStored`, `error.expense.locked`, `error.settlement.locked`). The one
  exception is a new settlement (`settlements.create`): a payment entered after
  its month was closed is dated on the first open day, as the plan says, because
  it happened and the balance has to show it. Moving a settlement into a closed
  month is still refused. It is not
  a 400 or a 409, because nothing the caller can change makes it work. SQL says
  the same behind it: the day triggers of migration 2, and since migration 10
  the shares of such an expense and the carry rows of a month before the open
  one. A write that needs a carry row for a month before the open month moves
  the month first (`setStart`) or writes the row for the month after it
  (`close`).
- A repeating booking whose due day lies before the open month is booked on the
  first open day, for an expense as for a settlement (the rule
  of a settlement entered late; the plan is silent on an expense, and a dropped
  expense is money nobody is owed). The bound is the day the entry was made, the
  start month or its `skip_before`, whichever is latest, so a due day from
  before the entry existed or before the books began is never booked. Changing
  the schedule of an entry sets `skip_before` to the open month: the new
  schedule counts from there. The key stays the nominal `due_day`, and `bookingPeriod` still takes
  the nominal month. `bookFrom()` in `src/store/repeating.mjs` is the one place.
- The navigation (`src/web/nav.mjs`) and the links on the More page show an
  item only when the route table has its path. `test/links.test.mjs` follows
  every link.
- Every request that is not GET or HEAD is same-origin only and carries
  `X-Requested-With`; `public/lib/api.js` sends it. Everything but `/healthz`
  and `/cal/` is behind Access, which the server checks again.
- Nothing but calendar feeds lives under `/cal/`. A route there has no sign-in
  at all: Access lets `/cal/*` through unchecked and unlogged. Match the raw
  path exactly and never normalise it (no `startsWith`, no decoding, no
  `new URL`). `test/calendar-path.test.mjs` pins it with raw targets.
- A member's feed is `/cal/<43 characters>.ics`, matched by one exact regular
  expression in `calendar()` in `src/web/server.mjs`. The token is shown once,
  in the answer to `POST /api/calendar/feed`, and the database keeps only its
  SHA-256. A wrong token, a path of another shape and a failed lookup answer
  with the same bytes. `src/cal/feed.mjs` writes the feed: short codes only,
  no names, no notes, no `RRULE`, each occurrence an entry of its own. The
  answer keeps the default `cache-control: no-store`, so no copy outlives a
  link that was turned off or renewed. Turning a link off or renewing it only
  stops future fetches: what a calendar service has already copied stays
  there, and the app cannot remove it. Each UID ends in the host of
  `PUBLIC_ORIGIN`, so it is stable over refreshes and renewals and does not
  clash with another installation.
- The calendar pages live under `/h/<id>/calendar`, their API under
  `/h/<id>/api/events` and `/h/<id>/api/calendar/feed`. Editing or deleting an
  event changes the whole series. An event stores wall-clock days and times in
  the household's zone, never UTC instants.
- Which days an occurrence is shown on is decided in one place,
  `src/cal/span.mjs`: a timed event that starts at 12:00 or later and ends on the next
  day before 06:00 is one evening and belongs to its start day alone (`lastDay`, `isOvernight`),
  and `partOn` says what a day is of it (`range`, `overnight`, `from`,
  `through`, `until`, `all_day`). The month view, the agenda and the day panel
  all go through `byDay` in `calendar-parts.mjs`. The feed does not: it stays
  exact. A bar over several days keeps one line over its week
  (`weekSlots`), so its pieces meet.
- Left-out days (migration 8, table `event_skip`, one row per event and day with
  an optional reason of at most 40 characters). A day can only be left out if
  it is an occurrence of the event (`isOccurrenceDay`), and each skip or unskip
  is one version bump with a history row, so a stale page gets a conflict.
  Editing the series deletes the skips that are no longer an occurrence in the
  same transaction and says how many (`cal.h_skips_dropped`). `occurrences()`
  returns left-out days with `skipped: true` and the views draw them as a
  struck-through line, never as a chip. The feed writes one VEVENT per
  occurrence and has no RRULE, so a left-out day is simply no entry. An
  `EXDATE` would need the matching `RRULE` and a `DTSTART` of the same form,
  which the feed does not write, so the feed omits the day on purpose.
- Categories live in `src/cal/categories.mjs` (`CATEGORIES`, `DEFAULT_CATEGORY`,
  `ROUTINE`, `NAME_KEYS`). A new one needs its name keys in both languages, an
  icon in `pages/calendar-categories.mjs`, and a `--c-*` colour pair for both
  themes in `public/app.css`. `test/css.test.mjs` checks 4.5:1 for each pair.
  The category colour (`--c-*`) belongs to chips, rows, the icons of a phone cell and bands, the
  person hue (`--h-*`) only to the initials badge. Routine categories (`ROUTINE`)
  are drawn in the month grid as an icon mark with a count, never as chips.
- The filter is `?cat=` and `?who=` (parsed in `pages/calendar-filter.mjs`, a
  bad value is ignored). Chips are links that work without script, and
  `public/calendar-filter.js` swaps `#cal-live` from the fetched page and
  falls back to following the link on any failure. The month grid asks a
  container query at 46rem (the grid, not the window) to hide chip icons in
  narrow cells.
  The day panel stands beside the grid only from 100rem; below that it is under
  the grid, because a cell narrower than about 125px cannot hold a title. A
  timed chip has the icon, the time and the people on its first line and the
  title below, never hyphenated. A phone cell shows the icon of each kind (the
  shape tells the kind) and, from a fourth event, two icons and the count. The
  title of a bar over several days ends where its ribbon ends (`--day` is a
  seventh of the grid in container units), so its ellipsis is on the colour.
  Touch targets are 44px: filter chips on a phone, the kind choices of the form
  (radio buttons with icon, name and a tick), person toggles, the left-out days.
- A person's colour is a class `cal-hue-<name>` set by the member's place among
  the household's members by id (`hueMap`, six hues, then they repeat; ids are
  global, so the id itself would clash), with its three variables
  (`--hue-<name>-bg`, `-mark`, `-on`) in both themes. Text on the tint is the
  ink, text on the mark is the `-on` colour, and `test/css.test.mjs` checks
  both at 4.5:1. The colour is never alone: the legend and the rows carry the
  short code and the name.
- The subscription addresses for Google, Apple and Outlook contain the secret.
  `subscribeLinks()` in `public/lib/subscribe.js` builds them in the browser
  from the answer to the call that makes the link, and `calendar-feed.js` sets
  them on the buttons. They are in no markup the server sends, no log and no
  address of the app. The page stays `no-store`, and `test/calendar-views.test.mjs`
  checks that its HTML holds none of them. A `<a class="btn">` with `hidden`
  needs `.btn[hidden]`: the class sets `display`, which beats the attribute.
- A repeating expense has two settings besides its day. `period_of` (null,
  `same` or `next`) says which month a booking is for: `bookingPeriod` in
  `public/lib/repeat.js` turns the nominal due day into the whole calendar
  month, and the store and the projection both use it, so the cost lands in
  that month and the payment in the month it is made. `weekend` (`on`,
  `before`, `after`) moves a due day that falls on a Saturday or Sunday
  (`shiftWeekend`). The key of a booking is the nominal due day in `due_day`,
  never the shifted day, so changing the rule later cannot book a day twice.
  The clamp to the month end comes first, then the shift. A shift never leaves
  the month, and the period always comes from the nominal month. Public
  holidays are not known. `dueBookings` returns both days and is the only way
  to walk due days.
- A fixed split may carry a period. The typed amounts are for the whole period,
  stays change nothing, and `spreadShares` cuts each share evenly over the days
  of its months. Shares of a fixed split have no `days`.
- A member's picture is a row of `member_picture` (household id, cross
  household triggers) behind `forHousehold(id).pictures` in
  `src/store/pictures.mjs`. The browser scales it to 256 pixels on a canvas and
  sends base64 in a JSON body. The store checks the size (100 KiB), sniffs the
  magic bytes (JPEG, PNG, WebP) and decodes nothing. The type that is served
  comes from the bytes. Only the person sets it, an administrator may remove
  it. It is in no log line, no history row and no export (the export says
  `has_picture`), and the dump holds it. The pages write the digest into the
  address (`?v=`), which makes the cached answer `immutable`. A preview is the
  canvas, because `img-src` has no `blob:`.
- An expense's receipt photo is a row of `expense_receipt` (migration 13, key =
  expense id, cross-household trigger) behind `forHousehold(id).receipts` in
  `src/store/receipts.mjs`. It is a write on the expense: `set` and `remove`
  quote the expense `version`, go through `guardStored` (deleted is 409, a closed
  month 423), bump the version and write a history row (`receipt_set`,
  `receipt_replace`, `receipt_remove`, no snapshot). The limits live in that file
  (`RECEIPT_MAX` 700 KiB, because a base64 body has to stay under the 1 MiB
  `LIMIT_MAX` of a route; 2400 pixels, read from the header by
  `src/store/image-size.mjs`; 300 receipts and 100 MiB per household, a 409) and
  the table repeats the size check. `checkReceipt` is the one check, used by the
  store and by the reading route. The bytes are in no export (`receipt` is
  `null` or `{ type, size, digest, width, height }`), no log line and no history
  row, and the dump holds them. Expenses are only deleted softly, so a receipt
  stays with a deleted expense; if a purge is ever added it deletes the receipt in
  the same transaction. The browser scales (`public/receipt.js`: 1600 pixels,
  white background, JPEG, so EXIF is gone), the preview is a canvas, and the CSP
  has no `blob:`. The photo goes after the expense, in a request of its own:
  `expense-form.js` calls `form.afterSave({ id, version })` (set by `receipt.js`)
  and lands on `/expenses/<id>?saved=1&receipt=failed` when it answers `'failed'`.
  `checkReceipt` also walks the whole file (`cleanImage`: a header with no data or no end marker is refused) and cuts the metadata out, so the server does not rely on the browser for the location. The answer is `private, no-cache`, never `immutable`: a removal has to reach a browser. A page that shows the photo still writes `?v=<digest>` into its address.
- Reading a receipt is off unless `RECEIPT_MODEL_URL` and `RECEIPT_MODEL` are set
  (`receiptModel` in the config, null otherwise; one of the two alone is off and
  named at the start, a malformed value stops it). `src/receipt/reader.mjs` is the
  one place that talks to the model: a fixed prompt, `POST {url}/api/chat`,
  `redirect: 'manual'`, a deadline over the whole request, an answer read up to 64
  KiB, one request at a time and three waiting, one place per member (`key`), a time limit that counts from the ask, and a dropped job when the client disconnects (`signal`). The answer is untrusted:
  `parseReading` keeps four values under the rules of a typed entry (`parseAmount`,
  `isDay`, the purpose cut to 80 characters without control characters) and drops
  every other key. It logs one fixed line with the class of the status and never
  the photo, the answer or the address. `POST /api/receipt/read` is a 404 without
  the settings, checks the photo with `checkReceipt` before it goes anywhere and
  answers `{ values }` or 429, 502, 504 with a text. The page shows the button, the
  sentence about where the photo goes and the note that a model read it only when
  the reader exists, and `receipt.js` writes the values with `.value`, never
  markup. A new text key for a reading failure is written out in the route's table
  (the i18n test finds keys by their literal text).
- A member's payee account is a row of `member_account` (migration 15, cross
  household triggers) behind `forHousehold(id).accounts` in
  `src/store/accounts.mjs`. Only the owner writes it, taken from the sign-in and
  never from the body. It is read in two places: the owner's page
  `/more/account` and the bill page `/settle/qr`, through `accounts.open` and
  `accounts.bill`, which refuse every other case with the same
  `NotFoundError`: no account, nothing owed now (`ledger.transfers()`), a member
  who is not active, the same person. Do not add a second read. It is in no
  list, JSON read, export, feed, log line, MCP tool or history text (only
  `account_set`, `account_change`, `account_remove`), and the dump holds it in
  the clear. Writes quote `member.account_version`, which survives a removal.
  `checkAccount` and `buildQrBill` in `public/lib/qrbill.js` are the one check
  and the one payload. A QR-IBAN (30000 to 31999) is refused, and a curly
  apostrophe or an en or em dash is read as the plain sign (the one change
  `swissText` makes). One bill is for `MAX_AMOUNT` at most, so that the payment
  can be recorded as one settlement. The bill page says when its amount was
  worked out, shows each detail in a row of its own with a copy button
  (`public/qrbill.js`), and is limited by `src/web/limit.mjs` and never cached.
  The account page asks before it removes (a dialog, away from Save). `public/lib/qrcode.js` is
  the encoder (shared, no Node or DOM names); the test decoder in
  `test/fixtures/qr-decoder.mjs` must stay independent of it.
- Web Push is on only with all of `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. Sends go only to the hosts in `src/push/endpoint.mjs`, never follow redirects, and log fixed lines. Never log or export an endpoint, key or payload. A new push host or kind needs an ADR change (0012) and a README line.
- A member's sign-in picture is the option `SIGNIN_PICTURE=1`, off by default
  (`src/web/signin-picture.mjs`). It has its own table and flag
  (`member_signin_picture`, `member.signin_picture`), the own upload always wins
  (`shownEtagSql()` is the one place that says so, used by every query that
  reads a member's picture digest), and removing the upload falls back to it.
  It is the one request the server makes to an address that comes out of a
  token, so it keeps to this: the `CF_Authorization` cookie goes only to the
  team domain from the configuration, the picture host is one of two fixed
  names (`PICTURE_HOSTS`) and the fetched address is built again from its
  path, redirects stay on that host, every answer is read with a limit while
  reading, nothing is decoded, and a failure is one log line with a fixed
  label. A test injects `fetch`; none touches the network. A new host goes into
  `PICTURE_HOSTS` and `checkedPictureUrl()` together, with a test that names it.
  How the last try ended is `member_signin_picture.outcome` (migration 16):
  `stored` (written with the picture by `setSignIn`), `none` (the identity named
  no picture, which is what Google behind Access does today: no `picture`, no
  `oidc_fields`, no `custom`) or `failed` (a try that broke, and a `picture`
  claim that `checkedPictureUrl()` refused: `pictureClaim()` tells the two
  apart, the log line is `picture address failed`), NULL before a try has finished and
  after a switch off and on. `noteOutcome()` writes the two words and nothing
  else, never an address. The profile page says it in plain words next to the
  box (`signInStatus()` in `pages/people.mjs`) and offers the upload as a link to the file field, styled as a quiet button (`#signin-upload`), which the script then focuses. The log stays one fixed line per failure, and a
  `none` writes none.
- Budgets live in `src/store/budgets.mjs`: a row per category and month it
  starts in (amount 0 = none from then on), and the budget of a month is the
  latest row not after it. What counts against a budget is never worked out
  there: `view()` asks `ledger.monthTotals`, the arithmetic the month and the
  year view share. `standing()` is the one place that says `ok`, `warn` (from
  80 percent) and `over`; a bar that has a state also says it in words. The
  version is one counter per category (the highest of its rows).
- A route may set `limit`, a body size in bytes up to 1 MiB, on a route that
  reads a body. Everything else keeps the small default. A handler answers with
  `image(type, bytes, { etag, immutable, unchanged })`, which the dispatcher
  writes with `nosniff` and a private cache.
- The shopping list (migration 9, table `list_item`, store `src/store/list.mjs`
  as `forHousehold(id).list`). An item is open until somebody checks it (`done`
  with `done_by` and `done_at`) and leaves the list by a soft delete
  (`removed`, with `removed_at`), so that an undo and the history have a row to
  point at. Every write quotes the item's `version`. A thing is listed once,
  and two texts are the same when `textKey()` in `public/lib/list.js` gives the
  same key (Unicode-normalised and case-folded, so "Äpfel" and "äpfel" are
  one; SQLite's `NOCASE` folds A to Z only, so SQL never compares texts):
  `add` of a text that an open item has writes nothing and returns that item,
  and the text of a checked item puts it back to open. That also makes a
  repeated request harmless, so the list has no client id. `update` and
  `restore` refuse a text that another item on the list has (409,
  `error.list.exists`). A check of a checked item, or an uncheck of an open
  one, returns the item and writes nothing. `clearDone` removes every checked
  item in one transaction with one history row that names the ids.
  `suggestions` are the texts of earlier items, removed ones included, most
  used first and capped. The page (`/h/<id>/list`) is written by the server,
  and `public/list.js` works through the API. An add, an edit and a tap on an
  item change the page in place: the new row is cloned from the `<template>`
  the server wrote, the keyboard focus stays on the field, on the pencil or on
  the moved row, and a polite status line says what happened. A removal and
  "empty the cart" reload the page, which then shows the undo line. A 409 on a
  tap reloads. Plain forms without the script are not offered, because no page
  of the app works that way: every write needs the JSON body and
  `X-Requested-With`. The link "record as expense" is
  `/expenses/new?purpose=...&category=groceries`; the form takes both from the
  query (`prefillOf()` in `routes/expenses.mjs`, a bad value is left out) and
  `purposeOf()` in `public/lib/list.js` builds the purpose on the server and in
  the script, from the checked items. The list is a place of the navigation
  (`list` in `src/web/nav.mjs`, current and exact on its page); its link is
  also in the "Planning and lists" card of the More page and in a card on the
  overview, with the count of open items. The card is on the overview of a
  household of one person too, since the list needs nobody to split with. The
  export holds it as `list`. Who and when were stored from migration 9 on
  (`added_by`/`created_at`, `done_by`/`done_at`), so no migration was needed. A row
  says them in its quiet second line (`.shop-meta`: the initials badge in the
  person's hue from `hueMap`, and `whenWords()` in `public/lib/list-meta.js`,
  the household's day: today, yesterday, a weekday up to six days back, else a
  date). The page hands the script the people (`data-people`), the zone and the
  words; the script fills the same parts for a row it makes (`fill`,
  `showMeta`), a tick shows the person on this page at once, and the script words the day of every row again at the start and when the page is shown again (`showAllMeta()`), because the server wrote "today" with its own clock and the service worker may serve that page days later; a row added offline says "me, today" from the device clock until it is sent (the server
  then keeps the time it received it, and the next rebuild shows that). The
  symbol of a row is `symbolOf()` in `public/lib/list-symbols.js` (a fixed map of German and English words to eleven groups; the head of the text decides: a keyword of four letters or more counts when a word ends with it, with a plural ending, so "Wasserkocher" is not water; in English the last word with a keyword is the head, and a keyword of two words must end the text; the longest keyword wins, a keyword under four letters must be the whole word, unknown is `other`, because a wrong picture is worse than none). Both
  new modules are shared (no Node or DOM names; in the shared-modules block, the
  lib-modules test and the coverage include). The drawings are one `<symbol>`
  each in an inline sprite on the list page and a row holds a `<use>`, so the
  script never writes markup and the CSP is untouched. The list is not sorted by symbol. A row is its own container (`shop-row`): under 19rem of row width, which is a 320px phone, the symbol is hidden and the who-and-when line stays on one line, so that the text column keeps its width. The open card's heading carries the count (`#list-count`, kept by
  `refresh()`), the empty state is `#list-empty`, and from 64rem the add form
  is the narrow column (`.list-cols`, sticky) and the list the main one.
- The shopping list without a connection. `public/sw.js` keeps the list page
  `/h/<id>/list` (no query) in the versioned cache `hushaut-<VERSION>`, with the
  files it names and what its scripts import, and serves it only when `fetch`
  fails or a gateway answers 502 to 504. What may be kept is decided by
  `isOwnListPage()`: a 200, `type` basic, not redirected, same address, HTML, and
  the header `x-hushaut-memberships` (`<household>.<member>,...`, ids only, written
  by the dispatcher on every household page it answers 200 to a GET) with a pair
  for that household. Any page of the app the network answers drops the kept
  copies the header does not allow (`dropForeignLists`), so another person or
  another member on the same device never sees a copy, and a 401 or 403 for a
  list deletes that household's copy and its queue record (`forgetHousehold`),
  nothing else; a 404 deletes nothing, because a mistyped id gives one too. A
  request to `/cdn-cgi/access/logout` deletes all copies and the queue's
  database (`QUEUE_DB`). The cache name carries the
  version, so a release drops the copies with the files they point at. Writes
  queue in `public/lib/offline-queue.js` (shared, pure, over an injected storage
  with `get` and `update` and an injected `fetch`; in the shared-modules block
  and the coverage include) and `public/lib/queue-store.js` (IndexedDB, one
  record per household prefix, change in one transaction). Only add, check and
  uncheck are queued; each entry is sent in order and removed after the
  server's answer, by one tab at a time (`navigator.locks`, else a claim in
  the record that goes stale after `CLAIM_MS`; the claim and the head of the
  queue are checked again right before every request). An add is checked
  against the list first, and carries `reopen_version` (optional on
  `POST /api/list`, 0 or a version): the server reopens a checked item only
  at that version, so a check made since, a late request of a tab whose claim
  ran out and a stale list read cannot be undone, and no device time is
  compared. The entry holds `base`, the version of the checked row the page
  saw, and `baseItem`, the id of its item. The two belong together: a version
  is only a number, and every item stands at 2 after its first tick, so without
  the id another item of the same text, put on the list and ticked since, would
  pass for the one the add was typed on (an entry stored before `baseItem`
  existed has none and is taken to mean the listed one). A tick of the same
  queue moves both: when the tick leaves the queue and
  the server says the item is checked by this member (`done_by`), the adds of
  that text that still wait get the item's version as `base` and its id as
  `baseItem`, in the same storage step (`dropEntry`), because the next replay
  starts with nothing in memory. An add typed after the tick has left holds
  the row's version from before the tick, because the page rebuilds its rows
  only after a whole replay. `replayAdd` then goes by who checked the item: it
  reopens a check of this member when a tick of the same replay made or found
  it (`state.ticked`, item ids), or when the entry's own item is exactly one
  change past `base` (the replay that sent the tick was cut off, or the page is
  reading the list again). One change and no more: a repeat of an add that was
  applied must not undo a later check. Not covered: an add typed after a cut
  replay for an item made on the device (its row has no version) or changed
  more than once since the page read it, by the queue or by somebody's edit of
  its note (the item stays in the cart), and a change in the moment between the
  replay's read of the list and its request, which carries the version and not
  the item. An add also
  holds `at`, the time it was added (only for the row's "today"
  or "yesterday" after a restore: it is never sent, and entries stored before it existed have none). Only an answer the app itself gave (JSON with an `error` text) drops an
  entry or clears the queue; HTML or anything else, of any status, keeps it.
  Every replayed request carries `x-hushaut-writer` (`WRITER_HEADER`, same
  name in `server.mjs` and the module) and the dispatcher answers 412 when it
  is not the session's member: the replay stops with state `foreign` and keeps
  the queue. The worker numbers each page request (`issued`) and writes or
  drops a copy only when no newer sign-in state (`newest`, set also at
  sign-out start) has been seen, in the order of `inCacheOrder`. A queue
  is the person's: a record of another member is deleted
  unsent. `public/list.js` shows queued rows (`data-pending`, the words "not sent
  yet"), switches edit, delete and "empty the cart" off (`aria-disabled`, not
  `disabled`, pointing at the state line) while offline, while changes wait and
  while they are sent (until the list is rebuilt) and until the queue was read
  at the start, keeps a write for the queue on no answer, a 408, a 429 or
  any 5xx, and sends on `online`, on a message from the worker after a
  Background Sync, at the start, and by a retry timer. The names `QUEUE_DB` and
  `SYNC_TAG` are written in both `sw.js` and the module, and a test compares
  them. The worker cannot import the module, so a Background Sync only wakes an
  open page; with none open the event fails and the browser tries again.
- A select has its own chevron, two files in `public/` (`chevron-light.svg`,
  `chevron-dark.svg`) chosen by the colour scheme, with the browser's control
  back in forced colours. The month view of the calendar passes `wide: true`
  to `appPage`, which sets `app-wide` on the body: only that page lets the grid
  grow and keeps the day panel at a fixed width.
- A bill is read in the browser and nowhere else. `public/lib/qrbill.js` (shared
  with the tests, in the shared-modules block of `eslint.config.mjs`) parses
  the Swiss QR-bill payload strictly and says what goes into the form
  (`formFill`): the amount only for CHF, the purpose within 80 characters,
  never markup. `public/scan.js` writes into the fields of the new-expense form
  and fires `input`, so `expense-form.js` stays the only script that knows the
  form; it never fetches, which `test/scan-script.test.mjs` checks on the
  source and on a full run. Payload text goes in with `textContent`. The page
  asks only `scanCard()` and `scanBox()` in `pages/scan.mjs`, on a new expense
  and not on an edit or a repeating entry. Nothing of a bill is stored in this
  release, so no migration for it: a later release that stores it takes the next free migration (migration 9 is the shopping list).
  `BarcodeDetector` is feature-detected, with no polyfill.
- The camera is allowed by the `Permissions-Policy` that `send()` writes on
  every answer (`camera=(self)`, the rest off). The header is not per page, so
  it is one line for the whole app. The CSP did not change: a preview of a
  shared picture is a canvas, `img-src` has `data:` but no `blob:`.
- Share target: the manifest's `share_target` is `/share`, with no household,
  like `start_url`. `routes/share.mjs` picks the household the way `/` does and
  redirects to `/expenses/new?shared=1|none`. The service worker answers the
  POST on the device, keeps one picture or PDF and the words in the cache
  `handover-share` (not `hushaut-...`, which the worker cleans up per version)
  and answers 303. `public/lib/handover.js` takes it out and deletes it; both
  files write the same names, and `test/sw.test.mjs` compares them. A
  hand-over is deleted when read, and when older than ten minutes at the
  worker's start, at activation and at any visit of the form. The server never
  gets the file.
- `POST /share` is the one write that does not need `X-Requested-With` or the
  same-origin headers (`SHARE_PATH` in `server.mjs`), because a share from
  another app carries neither. It sits behind Access, changes nothing, never
  reads the body and answers with `connection: close`. The exception is the
  dispatcher's own, not a route flag, and `test/dispatcher.test.mjs` names it.
- The sign-out link on the More page goes to `/cdn-cgi/access/logout`, a path
  Cloudflare Access answers on its own edge. The app has no route there, the
  page shows the link only when Access is on (`ctx.signOut`), and
  `test/links.test.mjs` records such paths and does not fetch them.
- `AUTH_MODE=none` listens on loopback by default. Any other `HOST` needs
  `INSECURE_NO_SIGN_IN=1`, because every request is then the same made-up
  member.
- The log never holds a token, an e-mail address or a URL under `/cal/`. A
  calendar fetch is logged with its method and the client's name, in printable
  ASCII and cut to 120 characters. A refused path that only looks like a
  calendar link (`/CAL/...`, `/cal%2f...`) is not printed either
  (`shownPath()` in `src/web/server.mjs`): a mistyped link can carry a feed's
  secret.
- A NetworkPolicy keeps other pods away from the internal port, but never the
  pod's own node, and with most network plugins not a pod on that node's host
  network either. So `/dump` asks for the bearer token in `DUMP_TOKEN` and
  does not exist without it (`carriesToken()` in `src/web/internal.mjs`).
  `/version` stays open. Anything new on that port that the node should not
  read goes behind the same check. The token is in no log line, no error
  message and no command line: the example job hands it to curl on standard
  input, and `test/example-job.test.mjs` runs that script.
- The two languages have the same keys and placeholders. A test compares
  them. German addresses the person as du and writes ss, never the sharp s.
- A colour that carries text is set in both themes in `public/app.css`. A
  variable the dark theme leaves out keeps its light value.
  `test/css.test.mjs` checks each one for a contrast of 4.5:1 on the page and
  on the card, so add a new text colour to its list.
- The browser may refuse the cache or the service worker at any step. The
  worker then answers from the network (`versioned()` in `public/sw.js`), and
  the reset button on the More page still reloads.
- Tests use real servers on random ports and fakes in `test/fixtures/`, not
  mocks of internals. A new behaviour gets a test. A mutant of the change
  should fail one: break the line on purpose, run the test, put it back.
- Comments say why, in full sentences. Fixtures and examples use reserved
  names (`example.com`, `Example_*`). The repository is public and hygiene
  refuses personal data.

- The MCP server (`mcp/`, ADR 14) is a package of its own with no dependency and
  no import from `src/` or `public/` (its tests aside). It is a client of `/h/<id>/api/...`: it
  never opens the database and adds no write route. A new tool that is not a
  read or a pure addition needs a decision first. Its tests (`mcp/test/`) run in
  the root gate and use the real app through `withAppAt()` in
  `mcp/test/harness.mjs`, which needs `withApp({ port })` so that the client
  knows the app's origin before it starts (a write is accepted only with
  `Origin` equal to `PUBLIC_ORIGIN`). Rules the package keeps: one origin and no
  redirect followed, a time limit and a size limit on every request, the token
  in memory only and in no output, standard output for protocol messages
  only (log lines go to standard error and are fixed), text typed by the
  household only as JSON strings after the marker line (`results.mjs`), writes
  never repeated by the server (the one repeat is after a refused sign-in, once)
  and a `client_id` per booking, returned as `request_id`. The package is not
  in the image: the Dockerfile copies `bin`, `src` and `public` by name, and
  `mcp` is in `.dockerignore`.
- The JSON reads that exist for it (`GET /api/households`, `/api/household`,
  `/api/balance`, `/api/expenses`, `/api/expenses/:id`, `/api/events`) pick
  their fields one by one and use the store call of their page. `/api/household`
  carries no address and no role.

- The standard split (migration 14, table `household_split_default`, one row per
  household, `household.defaultSplit()` and `setDefaultSplit()`). No row means
  equal, as before. Any member may save it (as any may enter an expense), with
  the version they read (0 while none is saved). A percent default that does
  not match the active members exactly is not used: `defaultSplit()` answers
  equal with `fell_back: true`, and the saved row waits. It is only a start for
  a new form and a default for the MCP tool, never applied to a stored
  expense. A new place that creates an expense without a split reads it from
  here.
- Finishing the shopping: `?finish=1.2.3` on the new-expense form, `data-finish`,
  `finish_list` in the body of `POST /api/expenses`, `finishItems()` in
  `src/store/list.mjs` inside the create transaction. Only checked, live items
  of the household go; the rest is left alone. A refused or repeated save
  takes nothing. The link on the list page is switched off offline.
- Approximate fixed costs (`repeating.approx`): waiting is derived, never stored
  (`waitingDays`: due, no row yet, entry runs). The clock (`bookDue`) skips
  them; `confirm` books the oldest waiting day with the typed amount and makes
  it the next estimate, and a repeat for a day that has a row writes nothing.
  Pause, end, a new schedule and switching `approx` off are refused while a day
  waits (`error.repeat.waiting`), and so is an end date (`last_day`) before it
  (`error.repeat.waiting_end`). An entry ended with a future date keeps its
  days after the end day waiting, up to its last day. Only expenses, and not with a fixed split.
- Direct fixed costs (`repeating.direct`): one booking per person
  (`expense.repeat_part` is the person's id, 0 for an ordinary booking), each
  paid by that person for that person alone, so the month counts it and the
  balance does not move. The unique index is `(repeating_id, due_day,
  repeat_part)`. The first person of the split is the stored payer.
- A direct part keeps its payer: `expenses.update` refuses another one
  (`error.expense.part_payer`, field `paid_by`) before the CHECK of migration 14
  does, and the edit form offers only that person (`partOf()`). The amount of a
  direct entry is cut with the period and the stays, like any period expense, in
  the store and in `buildYear`. A confirmed amount is booked with
  `created_by` of the person who entered it; the clock books as the system.
  `dueOn()` leaves out a day that `bookFrom()` never books, or that fell due up to the day the entry was ended, unless it has a row.
  The page is called "Fixkosten" / "Fixed costs" everywhere, and the monthly
  parts of the people are cut from the rounded household month, so they add up.
- `dayExtras` (calendar) takes the clock and adds `fixed` per day from
  `repeating.dueOn()`. The days of fixed costs are in the month, day panel and
  agenda for members, and not in the feed.

## Map

| Path | What |
| --- | --- |
| `bin/hushaut.mjs` | The command. `web` starts both servers. |
| `src/config.mjs` | Environment to a frozen config, or `ConfigError`. |
| `src/web/` | Dispatcher (`server.mjs`), route table, Access check (`auth.mjs`), static files, internal server |
| `src/web/routes/`, `pages/` | One file per feature: its routes, and the HTML they answer with. `admin` is the administration page, `switch` the choice between households, `calendar` and the `calendar-*` pages the calendar, `repeating` the repeating entries (list, form, one entry) and `year` the year view, `list` the shopping list and `close` the month close. `choice.mjs` picks the household for a path without one |
| `src/store/` | The one SQLite module, migrations, and a store per kind of row: members, pictures, household, expenses, settlements, budgets, events, the shopping list (`list.mjs`), feeds, ledger, the month close (`close.mjs`), export, plus `access.mjs` (memberships, starting a household) and `index.mjs` (`forHousehold`) |
| `src/export/` | The CSV writer |
| `src/store/receipts.mjs`, `image-size.mjs`, `src/receipt/reader.mjs`, `src/web/routes/receipt.mjs`, `pages/receipt-parts.mjs`, `public/receipt.js`, `public/receipt-detail.js` | The receipt photo and reading it with the operator's model. Limits and checks in the store, the model client in `reader.mjs`, the cards of the form and the expense page in `receipt-parts.mjs` |
| `src/cal/` | iCalendar writer, zone arithmetic, repetition (`occurrences.mjs`), the days an occurrence is shown on (`span.mjs`), a member's feed (`feed.mjs`), the categories (`categories.mjs`), the test feed |
| `src/i18n/` | German and English texts, one file per feature |
| `public/` | Browser scripts (`scan.js` reads a bill into the new-expense form), stylesheet, service worker (also takes a shared item and keeps the shopping list page for offline use), fonts, icon source |
| `public/lib/` | Code shared by browser and server: money, splits, periods, the shopping list's symbols and day words (`list-symbols.js`, `list-meta.js`), repeating entries (`repeat.js`), the QR-bill parser and what a shared text gives the form (`qrbill.js`), the offline queue of the shopping list (`offline-queue.js`, with `queue-store.js` for IndexedDB, which is not shared), the API and form helpers (`schedule.js` reads and checks the schedule fields of a form and previews the next booking days) |
| `deploy/kubernetes/example/` | Example manifests with placeholder values |
| `src/push/` (`crypto`, `endpoint`, `sender`, `messages`, `triggers`, `notifier`), `src/store/push.mjs`, `src/web/routes/push.mjs`, `public/push.js`, `public/lib/push.js` | Web Push. Crypto is RFC 8291/8292 on `node:crypto`. `endpoint.mjs` holds the host list. The dispatcher calls `notifier.afterWrite` after a household write is answered. `bin/hushaut.mjs` ticks the chore reminders every five minutes. Subscriptions and keys never reach the export, a log line or a payload |
| `src/store/chores.mjs`, `waste.mjs`, `notes.mjs` | Chores and their rotation (`holdersBetween`, `leaveRotations`), waste days, the household notes. `src/cal/week.mjs` is the week arithmetic, `src/cal/waste.mjs` the days of a waste entry. Pages: `chores*.mjs`, `notes.mjs`, `calendar-chores.mjs` |
| `mcp/` | The MCP server: `bin/hushaut-mcp.mjs` (the command), `src/` (`config`, `token`, `client`, `schema`, `money`, `results`, `tools`, `protocol`), `test/`, `README.md` |
| `src/web/pages/split-default.mjs`, `routes/split-default.mjs`, `public/split-default.js`, `public/repeating-wait.js` | The standard split page and call; the "enter the amount" form of a waiting fixed cost |
| `src/store/accounts.mjs`, `src/web/routes/account.mjs`, `routes/qrbill.mjs`, `limit.mjs`, `pages/account.mjs`, `pages/qrbill.mjs`, `public/account.js`, `public/qrbill.js`, `public/lib/qrcode.js` | The payee account and the QR bill: store and access rule, the account page, the bill page, the rate limit, the QR encoder |
| `docs/adr/` | Decision records |

## Traps that happened

- gitleaks scans each commit of a pull request, not the result. Fold a fix
  into the commit that added the finding.
- Hygiene takes `user:password@host` for an e-mail address. Build such a URL
  from parts in a test.
- The service worker must never answer a page load from its cache while the
  network answers (the kept list page is the one exception, and only when
  there is no answer). An expired Access session has to reach the network to
  be renewed.
- Access answers an expired session to an `XMLHttpRequest` with 401 and to
  anything else with a redirect. API calls send `X-Requested-With`.
- `PRAGMA user_version` is the migration counter. A database newer than the
  program is refused, not downgraded.
- A nullable column that nothing older depends on may go into `ADDED_COLUMNS`
  in `src/store/db.mjs` instead: it does not move `user_version`, so a rollback
  still starts. `op.via` is one. A migration that rebuilds its table has to
  carry it over.
- A new route is closed to workload tokens until it is in `WORKLOAD_ROUTES`
  (`src/web/workload.mjs`). Only reads and adds belong there, and a GET on the
  list returns no address, link or token.
- A here-document in a YAML block scalar ends at the scalar's own left
  margin. In `cronjob-dump.yaml` the function that calls curl therefore sits
  at the top level of the script, where that margin is.
- `VACUUM INTO` needs a path that does not exist yet. The dump uses a fresh
  directory from `mkdtemp`. When that directory cannot be removed afterwards,
  the log names it: the copy in it holds the whole database.
- `npm run lint` is `eslint .`, so it also lints agent worktrees under
  `.claude/worktrees`. They are in the ignore list.
- Calendar lines fold at 75 octets, counted in UTF-8 bytes, never inside a
  character.
- A `content-length` that promises more than is sent leaves the client
  waiting for ever. The test helper in `test/fixtures/app.mjs` gives up after
  ten seconds, so such a test fails instead of hanging the run.
- SQLite hands the highest row id out again once its row is deleted. A
  removed member stays in the history by id, so a new member gets an id above
  every id ever used (`nextId()` in `src/store/members.mjs`).
- curl closes the connection as soon as it has the whole body, sometimes
  before the answer counts as finished in Node. `/dump` then logs
  `sent ..., unconfirmed`, and whatever counts the dumps must accept both
  lines.
- Agents that build in parallel each add the same shared text key. Shared
  keys have one home, and the join removes the copies.
- Zone arithmetic goes through `Intl`. A wall-clock time is converted with the
  offset looked up twice, so the hours around a clock change come out right.
- A migration that rebuilds a table needs `rebuild: true`, which turns foreign
  keys off around it and checks `foreign_key_check` before it commits. Drop
  the triggers and indexes that name the old table first.
- A store call with a context from somebody who is not a member of the bound
  household is a caller bug (`TypeError`), not a 403. The dispatcher decides
  membership before a handler runs.
- `members.setActive` needs a boolean `active`. A route checks the body, or a
  bad value becomes a 500.
- A test that books through `withLedger` gets household 1 with Luca as
  administrator, written by SQL, and no sign-in. Anything that makes a
  person with an address goes through `invite` or `attach`, and only an
  administrator may do that.
- The texts of one refusal have one home: a feature's refusals in its own
  file (`admin.mjs`, `period.mjs`), the shared ones in `store-errors.mjs`. A
  key in two files stops the start. `test/i18n.test.mjs` lists the key
  prefixes it looks for: a new prefix goes into that list.
- A German text must not say `Sie` for a page or a thing either: the i18n
  test refuses the word. Write "die Seite" instead.
- A page that links to every day of a hundred years (the calendar) makes a
  link walk endless. `test/links.test.mjs` follows the calendar's links only
  within a window of a few months around its test data.
- The navigation bar has six places on a phone, with the round button in the
  middle: Overview, Expenses, the button, List, Calendar, More. The statement
  (`settle`) is in the markup for the rail and is `display: none` in the phone
  bar (so it is out of the tab order too); a phone reaches it from the balance
  card on the overview and from the card at the top of the More page
  (`.phone-only`, hidden from 48rem). The list item has a `short` word
  ("Liste") for the phone bar, because "Einkaufsliste" would be cut at 320
  pixels; the full name stays the accessible name and the title, and the rail
  shows it. The labels are set a size smaller and cut with an ellipsis. A
  seventh place on the phone needs a different design, not a smaller font.
- `withHome` hands a test `stores.feeds` as the unbound token lookup, because
  `feeds` is also a name on the unbound set. A test that issues a feed link
  calls the API, or `env.stores.forHousehold(1).feeds`.
- An event with a repetition spans at most seven days, and a window asked of
  the store at most 62 days. A page that needs more clamps its window to the
  days an event may use (2000-01-01 to 2099-12-31) before it asks.
- Every key of a calendar text is written out in full where it is used. The
  i18n test finds keys by their literal text, so a key built from a variable
  looks unused.
- A script test runs the file and the modules it imports as one piece of code
  with the import lines cut (`test/fixtures/dom.mjs`). A new import of a
  script has to be added to the list of files of each test that runs it, or
  the name is simply missing at run time. `expense-form.js` now needs
  `lib/period.js`, `lib/repeat.js` and `lib/schedule.js` too, and `list.js` needs
  `lib/list-meta.js` and `lib/list-symbols.js`; the top level
  names of those files must not clash.
- `fieldError()` looks for `[name="<field>"]`. A refusal for a group of
  fields (`period`) needs an element with that name, so the period group is a
  `<fieldset name="period">` with its own `period-error` slot, as the split is.
- A cache key that starts with a slash in a script looks like a link to
  `test/links.test.mjs`. The hand-over keys are full addresses of a name that
  cannot exist (`https://handover.invalid/...`), the same from the worker and
  the page.
- A script that fires `input` on a field the form script listens to must run
  after it: `scan.js` is the second module on the page, and modules run in
  order.
- hygiene reads an IBAN written in groups as well. Tests take the published
  sample accounts and build every variant from them (a changed last digit, the
  grouped form), never typing a second one.
- A `<th>` or `<td>` in a page of the app must not carry a literal en dash:
  `test/layout.test.mjs` refuses it in the source. Write `\u2013`.
- A key with a digit in its name (`repeating.interval_3`) is invisible to the
  i18n test, which then calls it unused. Name such keys with words
  (`interval_three`) and write each out in full where it is used.
- `test/links.test.mjs` needs a repeating entry in its data, or it cannot
  reach `/repeating/:id` and fails on a page that no link leads to.
- The More page has two cards of links: planning (`PLANNING` in
  `src/web/pages/more.mjs`, the repeating entries, the year view, the budgets,
  the list and the month close) and the
  settings. Both show a link only when the route table has its path. A phone
  also gets the statement in a card of its own above them.
- The statement's carry line is the first line of each person. Its label comes
  from `household.carry().source`: `settle.start_balance` in the first month,
  `settle.carry_close` ("Carried over from {month}") after a close. Reading the
  start rows alone (`household.start()`) shows nothing after a close.
- `test/i18n.test.mjs` lists the key prefixes it looks for: `close` and `receipt` are two.
- `expense-detail.mjs` imports the till `receipt()` from `parts.mjs`. The photo of an expense is passed to the page as `photo`, never as `receipt`, which would shadow it.
- A base64 body of a photo has to stay under `LIMIT_MAX` (1 MiB) of the router. That is why a receipt may weigh 700 KiB and not 1.5 MB.
- The export holds `carry` (every row) and `household.open_month`. The member
  page of the administration reads `carry` to decide who can be removed,
  because a carry row, even one of 0, refers to a member.
- A week is its Monday (`weekStart`). Week and action go in the JSON body of
  `/api/chores/:id/week`, because a route path segment is a literal or digits.
- Who has a chore is computed (`holdersBetween`), never stored per week. A
  change to the rotation takes effect from next Monday, so the past stays. Read
  `docs/adr/0011-chore-rotation.md` before touching it.
- Waste days are not calendar events (no every-n-weeks there). The calendar
  page and the feed draw them from `waste`.
- The household notes can hold a password. Never log the body, never put it in
  the feed, and the history row keeps the length only. The JSON export has it.
- Migration 16 is the newest (0.19.0: the sign-in picture outcome; 15 is the payee account; 14 is the standard split, approximate and direct fixed costs; 13 is the receipt photo, 12 is Web Push). A new test of a table list (`db.test.mjs`) and
  the export key list (`export.test.mjs`, `acceptance.test.mjs`) need the new
  names.
- A killed process whose parent is gone stays in the process table as a
  zombie until whatever adopted it collects it, and a signal of 0 still
  reaches it. A CI runner collects at once; a container whose first process
  does not wait for children never does. A test that asks whether a process
  is gone uses `running()` in `mcp/test/harness.mjs`, which reads the state
  from `/proc` where there is one, never `process.kill(pid, 0)` alone.
