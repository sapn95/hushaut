# hushaut

A small household app for two people who share a flat: expenses and who owes
what, a shopping list, fixed costs, chores and a shared calendar. It is a PWA
you put on the home screen, it runs as one container with one SQLite file, and
it has no runtime dependency.

## State

0.18.0 lets a person say where money should be sent (More, Account for the QR
bill) and adds "Pay by QR bill" to the settle page. See "Paying with a QR
bill" and decision 16.

0.17.0 closes gaps between the concept and the app. The household has a
standard split (More, Standard split). The shopping list ends with "Finish
shopping". Fixed costs can be approximate or paid by each person directly, a
fixed cost can be made from an expense, and the calendar shows the days they
fall due. See the feature list below and decision 15.

0.16.0 adds an MCP server for AI assistants, in `mcp/` (see "An MCP server").
It is a client of the app's own API, acts as the signed-in person and is not in
the image. The app got a few JSON reads for it: `GET /api/households`,
`/api/household`, `/api/balance`, `/api/expenses`, `/api/expenses/:id` and
`/api/events`.

0.15.0 adds a photo of the receipt on an expense (see "Receipt photos"), kept
in the database and so in the nightly dump, and, only when an operator sets
`RECEIPT_MODEL_URL` and `RECEIPT_MODEL`, a button that reads amount, day and
purpose from the photo with a model the operator runs (see "Reading a receipt
with your own model"). A reading only fills the form, and the person checks it.

0.13.0 adds chores, waste days and household notes. A chore goes round the
people you pick, one person a week, and is ticked, handed over for a week or
skipped. Who has it is computed from the rotation, so a person who moves out
leaves it from the next week without shifting the weeks before (see
`docs/adr/0011-chore-rotation.md`). The days waste is collected are entered by
hand (kind, day, optionally every n weeks until a last day). The "Chores" page
shows this week, next week and the next four weeks of waste, and the overview
has a card for your own chores. The calendar draws both as marks, and your
feed carries your chores as all-day weeks and the waste days. The household
notes under More are one plain-text page that every member can edit, with a 409
and the stored text offered when two people save at once. They may hold a
Wi-Fi password: the text is in the JSON export, and in no log line and no
feed.

0.12.0 adds the month close: a month that is over can be closed, its balances
become the carry of the next month, and the books of the closed month are
locked. 0.9.0 makes the calendar friendlier: single days of a repeating event can be
left out, every event has a category, a filter row narrows the month and the
agenda, and the month grid, the day panel and the agenda are redrawn. 0.7.0 adds budgets per category and, as an option that is off by default, the
picture of the account a person signs in with. 0.6.0 polishes the calendar and adds member pictures, rent paid ahead and a weekend rule, 0.5.0 adds the expense period, repeating entries
and the year view, 0.4.0 the calendar and 0.3.0 households and user administration. The app works in a phone
browser, as an installed app, and in a desktop browser.

- Households: one installation holds several, each with its own people,
  bookings and history. A household's pages live under `/h/<id>/`. A person
  who is in more than one picks on the page "Your households".
- Administration (More, Administration): an administrator invites a person
  by sign-in address, adds a second address, changes a role, deactivates or
  removes a person and renames the household. The last administrator who can
  sign in cannot be removed or demoted.
- People: say who you are and, as a founder, start a household. The others
  are invited and get in with their own sign-in.
- Expenses: amount, purpose, day, category and who paid. Split equally, by
  percent, or with fixed amounts and one person who takes the rest. Edit,
  delete and restore, with a history of who changed what.
- Balance: who owes whom, worked out from the bookings each time. A start
  balance for what was open before the app.
- Settling up: record a payment between two people, with a proposal for the
  amount that makes you even.
- Export: expenses and settlements as CSV, everything as JSON. The JSON holds
  the carry rows and the open month, which is all it takes to work out the
  balance from the file. The two CSV files list bookings, so they have no carry.
- Month close (0.12.0, More, Month close, and a card on the statement): the
  page shows the open month, each person's balance at its end and what closing
  does. Any member can close it with one confirmed tap, once the month is over
  in the household's time zone. Closing writes each person's balance as the
  carry of the next month (the statement then starts with "Carried over from
  October", not "Start balance") and moves the open month on, in one
  transaction. A second tap or a stale page is a 409 and writes nothing. After
  that, a new booking, an edit, a delete or a restore dated in a closed month
  is refused with 423 and a text that says the month is closed (a payment
  entered late is dated on the first open day instead). A repeating
  entry whose due day lies in a closed month is booked on the first open day,
  for an expense as for a settlement. The latest closed month can be opened
  again as long as nobody has entered a booking since; repeating bookings of the
  system do not count. Who owes whom is the same number before and after a
  close and after a reopen.
- Calendar (0.4.0): a month view and an agenda, events with a place, a note,
  the people they concern and an optional weekly, monthly or yearly
  repetition. Editing or deleting an event changes the whole series. Each
  person can make a private link and subscribe to the calendar in Google
  Calendar, Outlook or on a phone (see below).
- Rent paid ahead (0.6.0): a repeating expense can say which month each
  booking is for, none, the same month or the following one. Due on the 25th
  for the following month, the booking of 25 December has January as its
  period: the year view shows the cost in January and the payment in December.
  A fixed split may now carry a period too. The typed amounts are for the whole
  period, spread evenly over its days, and stays do not change them.
- Weekend rule (0.6.0): a repeating entry says what happens when its day falls
  on a Saturday or Sunday: stay on the day, move to the Friday before or to the
  Monday after. The move never leaves the month, and public holidays are not
  known. Bookings, the next due day and the year view all follow it.
- Pictures (0.6.0): a person can set a picture on their profile page. The
  browser scales it to 256 pixels, the server keeps at most 100 KiB in the
  database and only for JPEG, PNG and WebP, and the picture replaces the
  initials everywhere. An administrator can remove anybody's picture but not
  set one. The export says whether a person has a picture and does not hold it.
- Reading a bill (0.8.0, new expense): a button "Scan bill" opens the camera
  and reads a Swiss QR-bill, "Choose photo" reads one from a picture. The
  amount (CHF only), the purpose (payee and message) and today's day go into
  the form, and a box under it shows payee, IBAN and reference to compare with
  the paper. Nothing is booked until you tap Save, and the app sends nothing
  of the bill to the server. See "Reading a bill and sharing to hushaut".
- Sharing to hushaut (0.8.0): in the installed app on Android, a picture or a
  PDF of a bill can be shared to hushaut from another app. It opens the form
  for a new expense, which reads a QR code in the picture and otherwise takes
  the shared title or text as the purpose.
- Shopping list (0.19.0: its own place in the navigation, and a card on the
  overview): anybody in
  the household adds an item with an optional quantity or note, with the items
  of earlier shopping offered as suggestions. The field keeps the focus after
  an add, so several items in a row need no extra tap. A tap checks an item
  into the cart at once, and a second tap takes it out again. Checked items
  stay struck through in a section of their own until "Empty the cart"
  deletes them in one step. An item can be edited and deleted, and "Undo"
  brings a deleted one back. A thing is listed once, without regard to case
  (umlauts too): adding a text that is open already changes nothing, and an
  edit or an undo that would make a second one is refused. "Finish shopping" opens the form for a new expense with the
  checked items as the purpose and the category groceries, and nothing is
  booked and nothing leaves the cart until you save it. The JSON export holds the list as `list`.
  Each row says who put the item on the list and when ("Mara, yesterday"), and
  an item in the cart says who checked it. The day is the household's day. A
  small symbol from the words of the item (fruit and vegetables, bread, dairy
  and eggs, meat and fish, drinks, frozen, pantry, household, hygiene, pets,
  otherwise a plain bag) is drawn inline, in German and English words alike.
  The heading shows how many items are open. A row added without a connection
  is shown as yours, from now, until it is sent; the server then records the time it
  received it.
  On a phone the statement is not in the bar (the list took its place); it is
  one tap away from the balance card on the overview and at the top of More.
  Without a connection (in the shop, no reception) the list still opens with
  the items it showed last, an add, a tick and an untick are kept on the device
  and shown at once with the words "not sent yet", and they are sent in order
  when the connection is back. Editing, deleting and "Empty the cart" need the
  connection and are switched off with a hint meanwhile. See "The shopping list
  without a connection".
- Standard split (0.17.0, More, Standard split): the household says how a new
  expense is shared when nobody chooses: equal among every active member
  (what it always was), or whole percentages that add up to 100. Any member
  may change it, as any member may enter an expense, and the history says who.
  A new expense form starts from it and can still be changed. The MCP tool
  `hushaut_expense_add` uses it when it gets no split and says which one it
  used. A saved percent split that no longer fits the active members (somebody
  moved out or in) is not used: the form starts equal and says so, and the
  saved percentages come back when the same people fit again. Expenses that
  exist never change. The JSON export holds it as `default_split`.
- Finish shopping (0.17.0): when the cart has items, the list page leads with
  "Finish shopping". It opens the new-expense form with the checked items as
  the purpose. The cart is emptied only when that expense is saved, in the
  same transaction, so an abandoned form loses nothing, and a refused save
  keeps the cart. "Empty the cart" stays as the smaller action. Offline, the
  link is switched off like the other actions that need the connection, with
  the same hint: the form and the save need the server, and an expense
  entered while changes still wait on the device would not match the cart.
- Fixed costs, 0.17.0. "Amount is approximate" (an electricity bill): the
  entry waits on its due day. The overview and the fixed-costs page show
  "due: enter the amount" with the last amount as the suggestion, and the
  amount you confirm books the day and becomes the next estimate. While a due
  day waits, the entry cannot be paused, ended, rescheduled or made exact, and
  the next due days wait behind it (the page shows the oldest and counts the
  rest). The clock never books an estimate and sends no new notification.
  "Each person pays directly" (rent each flatmate pays the landlord): the
  entry books each person's part as paid by that person for that person, so
  the month view counts it and nobody owes anybody. "Repeat" on an expense
  opens the template form prefilled from it. The top of the page shows the
  monthly sums for the household and for you (a yearly cost over 12, a
  quarterly one over 3, estimates marked, direct entries with your part).
- The calendar shows the due days of fixed costs (a mark in the month grid,
  the day panel and the agenda), with the amount for members only. The
  calendar feed does not hold them.
- Overview (0.17.0): the shopping card names the first five open items and
  counts the rest, a card lists fixed costs that wait for an amount, and the
  chores card already shows the household's week with your own first.
- Budgets (0.7.0, More, Budgets): a monthly amount in CHF per category, set
  by any member, for the categories that need one. A budget holds from a month
  on, until it is changed, so a raise in March does not rewrite January. The
  overview ("This month") shows each category with what is spent, the budget
  and what is left, with a bar that changes state at 80 percent and past 100.
  The state is in words as well ("CHF 20.00 left", "CHF 10.00 over"), never
  only in colour. What counts against a budget is the cost of the month by the
  same rule the month view and the year view use, so a period expense counts by
  the days of each month. The page that sets the budgets shows the month's
  spending and the average of the last three months (only months since the
  household started) as a hint. A change shows in the recent changes, and the
  JSON export holds the budgets as `budgets`. The year view has no budget
  lines: it is a table per person, and a second table per category would not
  fit its layout. The category "Drinks" is new; the categories of stored
  expenses are unchanged.
- Sign-in picture (0.7.0, off by default, see "The picture of the sign-in
  account"): the picture of the account a person signs in with, below their own
  upload, which always wins.
- Calendar (0.6.0): an evening (from 12:00) that ends before 06:00 the next day is one chip
  on its start day, with the range and a "+1" in the lists. Chips show the
  start time, all-day events and events over several days are bars, and each
  person has a colour, named in a legend. Today, the chosen day, weekends and
  days of other months are told apart, "+2 more" leads to the day, and every
  day offers "New event on this day". The agenda has a heading per day with
  "Today" and "Tomorrow". The page "Show in my phone's calendar" has one big
  button each for Google Calendar, Apple Calendar and both kinds of Outlook,
  a copy button, and the steps for each app folded away.

- Calendar (0.9.0): on the page of one occurrence ("Not on this day") a single
  day of a repeating event can be left out, with an optional short reason of
  up to 40 characters, and taken back ("Takes place after all"). A day that is
  left out is a quiet struck-through line in the day panel and the agenda, and
  a small muted mark in the month grid. Editing the series keeps the left-out
  days that are still an occurrence of it and drops the others, and the
  history says how many. The calendar feed has no entry on a left-out day.
  Every event has a category (appointment, outing, household, city, holiday,
  other; the default is other) with its own icon and a colour pair for both
  themes, all at a contrast of at least 4.5:1. A person is an initials badge
  at the end of a chip or row (two at most, then "+n", none for everybody).
  A filter row of category chips and person chips sits above the month and
  the agenda and replaces the legend. With the script a chip swaps the
  calendar in place, without it the chip is a plain link, and the choice is
  kept in the address (`?cat=` and `?who=`). Household entries (bins and the
  like) are a small icon with a count in the corner of a day, not chips, and
  show in full in the day panel. The day panel is wider, rows are small cards
  with a category band and a visible repeat word, the month grid has week
  numbers on a wide screen, and the agenda has sticky day headers, no empty
  days and an empty state with an add button. The feed writes `CATEGORIES` in
  the language of the member who owns the link. Export has `category` and
  `skips` per event. A 0.8.0 database upgrades with every event unchanged
  (category `other`, nothing left out).

- Expense period (0.5.0): an expense can cover a span of days, such as an
  electricity bill or an insurance. Each day of the period carries the same
  part of the amount, and each day is shared by the people who lived in the
  household on it. Administration holds the day a person moved in and the day
  they moved out. The form shows what the period means per month, and the
  month views count only the days of that month.
- Repeating entries (0.5.0, More, Repeating entries): the rent as a repeating
  expense and a flatmate's standing order as a repeating settlement. An entry
  has a first day, an optional last day and a day of the month, repeats every
  1, 2, 3, 4, 6 or 12 months, and can be paused, resumed and ended. The app
  books what is due by itself: at start, every hour, and right after you save
  an entry. The booked rows are ordinary expenses and settlements with a link
  back to their entry, and a due day is never booked twice, also not after
  downtime. Reading a page books nothing. Once a due day is booked, the
  schedule of the entry is locked: end it and make a new one.
- Year view (0.5.0, More, Year view): per person and month of a year, what is
  owed, what is paid and what was settled. The months still to come are
  projected from the repeating entries and the period expenses, and they look
  different (tinted, dashed, a star on every amount that no booking backs yet).

Amounts are whole Rappen, shown as CHF. The app has one currency.

Planned, each release usable on its own:

1. Shopping list (done, with and without network).
2. Moving out (the month close is done).
3. Receipt photos and the QR bill.
4. Chores, waste collection and Web Push.
5. An MCP server (done, 0.16.0).

## The shopping list without a connection

The service worker keeps the last list page it fetched for each household, and
its scripts, styles and fonts. When the network gives no answer at all (or a
gateway says the app is down) it serves that copy, so `/h/<id>/list` opens with
the last known items. With a network it never serves a copy: every page load
goes to the network first, so an expired sign-in still reaches Access. The
installed app's offline page links to the lists kept on the device.

What is kept is the app's own page only: a plain 200 of this site that carries
the header the server writes on every page of a household (the household and
member ids of the person who asked). A redirect to the Access login, an error,
a login page answered in place, a page with a query and anything from another
host is never kept. An answer that is older than the newest one the worker has
seen (a slow page for a household the person has left, or one that finishes
after sign-out began) is not kept either. A kept copy is deleted when the person signs out
(`/cdn-cgi/access/logout` passes the worker), when the next page of the app
shows that the person now signed in is not the member the copy was made for
(another person, or a household they left), and when the server refuses the
list with 401 or 403 (only that household's copy and queue; a 404 deletes
nothing, because a mistyped household id gives one too).

Three writes are queued with no connection: add, check and uncheck. The queue
is in IndexedDB on the device, one per household, and holds list texts, item
ids and versions, and the id of the person who wrote them. It never holds an
address, a token or a cookie. A small box under the title says what the device holds:
offline, how many changes wait, sending, all sent (a status region, so a screen
reader hears it; "all sent" goes away after a few seconds), what needs a
connection while that is locked, and that this device cannot keep changes when
it cannot. Rows that were not sent yet say so in words.

The queue is sent when the browser says it is online, when a page opens, when
the worker wakes the page after a Background Sync (a progressive enhancement:
where the browser has none, the online event and a retry timer do the work),
and after a pause when the browser does not report the connection back. Entries
go one by one, in order, to the household's own API; each is removed only after
the server answered it, and a network error, a 5xx or an answer that is not the
app's own (HTML, JSON without an `error` text, whatever the status) keeps it.
Every request names the member who wrote the queue, and the server refuses it
with 412 when the session belongs to another member, so one person's changes
are never recorded as another's: the queue stays and nothing is sent. The page
sends nothing directly until it has read the queue at the start, and keeps
"sending" until the list is rebuilt after the replay. Two tabs never send one queue at once (a Web Lock, or a
claim in the record). A check of an item that is checked already changes
nothing. An add is not sent when the text is open on the list already. The
server reopens a checked item, so an add quotes the version it may reopen
(`reopen_version`): the version the person saw checked when they added it, or
the one the item has from a check of their own that a tick of the queue made
or found. The version counts for one item, whose id the add keeps with it:
another item of the same text that was put on the list since is left alone.
The version a tick left is written into the waiting add, with the item's id,
when the tick leaves the queue, so a replay that is cut off between the two
still knows it. An add that is typed after the tick has gone (while the replay
is still sending, after it was cut off, or while the page reads the list again)
holds the version from before the tick, because the row does until the list is
rebuilt. It may reopen a check by the same person when a tick of the same
replay made or found it, or when the item is exactly one change past that
version. Whose check it is, is the server's word: a tick that finds the item
checked by somebody else teaches nothing, and one that finds it checked by the
same person on another device counts as their own, because the server cannot
tell that from a tick whose answer was lost. In any other case, a check by
somebody else since above all, the server leaves the item alone. No device time is compared. A stale version is answered by
reading the item again: if it is in the wanted state the entry is done, else
the intent is sent once more with the current version, and an item that is gone
is dropped with one line that names it. A 401, 403 or 404 that the app itself
gave on the list clears that household's queue. A queue written by another person is deleted unsent.

Not done: the worker cannot send the queue on its own while no page is open
(it cannot import the shared module), so a Background Sync only wakes an open
page. Edit, delete and "Empty the cart" stay online-only.

The calendar feed is a link per person: Calendar, "Show in my phone's
calendar" makes it. The link looks like `https://<host>/cal/<43 characters>.ics`. It is shown once,
when you make it, and the app keeps only a hash of it, so a lost link is
replaced by a new one, which stops the old one at once. Anybody who has the
link can read the events that concern you and the ones that concern everybody,
and nothing else: titles, places and the short codes of the people, no names,
no notes. The subscription page builds the one-tap addresses for Google
Calendar, Apple Calendar and Outlook in the browser from the link it has just
been given (`public/lib/subscribe.js`), so none of them is ever stored, logged
or served by the app, and the page stays `no-store`. The test file
`/cal/test.ics` is still there to check that your calendar app can read a feed
at all.

## Run it on a laptop

You need Node 22.13 or newer.

```sh
npm ci
npm run web
```

Open <http://127.0.0.1:8080>. A client that is not a browser (the MCP server in `mcp/`) can write only when `PUBLIC_ORIGIN=http://127.0.0.1:8080` is set too. This runs with `AUTH_MODE=none`, where every
request counts as the member with the address `dev@example.com`, and keeps the
database in `.data/`. It listens on `127.0.0.1` only. The welcome form asks
for a name, a short code of two or three letters and a language. After you
save, the overview shows three steps: add your flatmate, set the start
balance, record the first expense. In this mode you cannot sign in as a second
person, so the flatmate stays a person without a sign-in. The administration
page adds such a person without an address.

## Configuration

Everything is an environment variable. A missing or invalid value prints
`NAME must be set` (or what is wrong) and exits with code 2.

| Name | Meaning |
| --- | --- |
| `AUTH_MODE` | `access` (default) or `none`. `none` is for a laptop only: nobody is asked who they are. |
| `PUBLIC_ORIGIN` | Required with `access`, for the same-origin check: an `http` or `https` URL, for example `https://hushaut.example.com`. |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | Required with `access`. The team domain and the application audience tag. |
| `ALLOWED_EMAILS` | Required with `access`. Comma separated, at least one. The addresses that may start a household (founders). Everybody else gets in only by being invited from the administration page of a household. |
| `DATA_DIR` | Default `/data`. The database is `DATA_DIR/hushaut.db`. |
| `PORT`, `HOST` | Default 8080, and `0.0.0.0` (`127.0.0.1` with `AUTH_MODE=none`). The public server. `PORT=0` picks a free port. With `AUTH_MODE=none` any `HOST` other than `127.0.0.1`, `::1` or `localhost` is refused unless `INSECURE_NO_SIGN_IN=1` is set. |
| `INSECURE_NO_SIGN_IN` | Only `1` counts. With `AUTH_MODE=none` it allows a `HOST` that other machines can reach. Then anybody who can reach the port is signed in as the same made-up member and can read and change everything. Leave it unset. |
| `INTERNAL_PORT` | Default 8081. The internal server. `0` turns it off. |
| `DUMP_TOKEN` | What `/dump` on the internal server asks for, from 0.1.1 on: 32 to 256 characters out of `A-Z a-z 0-9 . _ ~ + / -`, with `=` allowed at the end. `openssl rand -hex 32` makes one. When it is not set or empty there is no `/dump`. |
| `SIGNIN_PICTURE` | Only `1` turns it on, `0` or unset is off (the default), anything else is refused. Fetches the picture of the sign-in account once a day per member. Needs `AUTH_MODE=access`. Read "The picture of the sign-in account" before you set it. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push, from 0.14.0. All three or none. Keys are base64url P-256, made by `hushaut vapid`. The subject is a `mailto:` address or an `https:` URL that a push service may contact. With none set the feature is off and the Notifications page says "not set up on this server". With only some set it is off and the start line names the missing ones. A wrong value stops the start. Read "Notifications" before you set them. |
| `RECEIPT_MODEL_URL`, `RECEIPT_MODEL` | Reading a receipt photo with a model you run yourself, from 0.15.0. Both or none. The first is the base address of an Ollama-compatible API, `http` or `https`, with no user name, password, query or fragment (`http://model.example.com:11434`). The second is the model name (`llava:13b`). With none set the feature is off: there is no button, no route and no sentence about it. With only one set it is off and the start line names the missing one. A malformed value stops the start. Read "Reading a receipt with your own model" before you set them. |
| `RECEIPT_MODEL_TIMEOUT` | Optional. Seconds the model may take for one photo, 1 to 300, default 60. |
| `DISPLAY_TIME_ZONE` | Default `Europe/Zurich`. Decides what "today" is in the test calendar. |
| `HUSHAUT_COMMIT` | Set by the image build. Shown by `/version`. |

## Notifications

From 0.14.0 a member can get Web Push notifications on a device: More, Notifications. It is off until an operator sets keys.

Set it up:

1. `hushaut vapid` prints `VAPID_PUBLIC_KEY=...` and `VAPID_PRIVATE_KEY=...`. It writes nothing and makes a new pair every time.
2. Put the private key in a Secret and both keys plus `VAPID_SUBJECT` (for example `mailto:admin@example.com`) in the environment of the pod. Keep the pair: a new pair makes every subscription useless, and members must turn notifications on again.
3. Let the pod reach the push services on port 443: `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.push.apple.com` and `*.notify.windows.com`. The app sends only to these hosts and refuses any other endpoint. A NetworkPolicy that already allows 443 to the internet needs no change.

What a member can choose, per kind and stored on the server: new expense, shopping list changed (off by default), chore due, settlement entered. A member's own actions never notify them. Inactive members get nothing, and setting a member inactive, or taking away their last sign-in address, deletes their subscriptions. A device that is on in another household of the same server says so on the page, and turning it on here moves it.

What a notification shows, and nothing more: for a new expense who entered it, the purpose and the receiver's own share; for a settlement who entered it and the amount; for the list that it changed, collapsed so a newer one replaces the older (tag `list-<household>`, at most one per ten minutes per member); for a chore its name, on Monday at 08:00 for the holder and as a reminder on Thursday at 18:00 if it is still open, in the household's time zone. The payload carries no other person's amounts and no notes text. A chore that is handed over after its message went out sends it again, once, to the new holder. The chores are checked every five minutes, so a message is at most that late. A tap focuses the window that already shows that page and otherwise opens a new one; it never moves a window that may hold a form. Without keys the page offers no switches, because nothing could arrive.

Sending happens after the write is answered, on a bounded queue, and never delays or fails it. The sender follows the same rules as the sign-in picture: https only, no credentials or port, a fixed list of hosts, no redirects, a short timeout, a small payload, TTL and urgency set. The log has one fixed line per failure with the status class, never an endpoint, key or text. A 404 or 410 deletes the subscription. A 429 or 5xx drops that message only. After 10 failures in a row over at least 3 days the subscription is removed. At most 10 subscriptions per member. Signing out of the app, or More, Reset session, turns off this device first.

The JSON export holds each member's chosen kinds. It does not hold endpoints or keys: an endpoint is a bearer address for pushing to a device, and the keys decrypt what is pushed. An export is a file people keep and share, so these stay out. Restoring a backup brings them back with the database, not with the export.

The messages are encrypted per RFC 8291 (aes128gcm) and signed per RFC 8292 with `node:crypto` only. The push service sees the endpoint, the size and the time, not the text. See `docs/adr/0012-web-push-sending.md`.

## Two servers

The public server (`PORT`) sits behind a Cloudflare Tunnel. Every route needs
a valid Cloudflare Access token, except two:

- `GET /healthz` answers `ok` without a token, because the kubelet probes it.
- `/cal/test.ics`, a member's feed `/cal/<43 characters>.ics` and everything
  else under `/cal/` need no sign-in. Calendar clients such as Google Calendar
  cannot sign in to Access, so a subscription link has to work on its own. The
  test file has no personal data. A feed is served to `GET` and `HEAD` for a
  token that belongs to an active member. A member's link is deleted with
  their last sign-in address. Every other path under `/cal/`, and
  a token nobody has, answers the same plain 404. The server matches the raw
  request path exactly and never normalises it, so `/cal/./test.ics` and `/cal/test.ics/` are 404 as
  well. A malformed request target gets 400, as it does anywhere else. The
  log notes each fetch with its method and the name the client gives itself,
  and never the path.

The internal server (`INTERNAL_PORT`) has no route to the internet. It
answers `/version` and `/dump` and nothing else. `/version` is open. `/dump`
hands out the whole database, so it asks for the token in `DUMP_TOKEN`, sent
as `Authorization: Bearer <token>`, and answers 401 without it. When
`DUMP_TOKEN` is not set or empty there is no `/dump`: the path answers 404
like any other.

The example's network policy admits the backup job and no other pod. A policy
cannot keep out the node the pod runs on: Kubernetes always admits it. With
most network plugins a pod on that node's host network counts as the node.
Those two reach the port, and the token is what they do not have. Set
`INTERNAL_PORT=0` where nothing takes dumps.

## Deploy

The image is `ghcr.io/sapn95/hushaut`, built for amd64 and arm64 on each
release. It runs as user 1000 and is meant to run with a read-only root file
system: it writes only to `DATA_DIR` and the temporary directory. The example
manifests set that; with plain `docker run` you add `--read-only` yourself.

`deploy/kubernetes/example/` holds a complete example: a namespace with Pod
Security `restricted`, one replica with the Recreate strategy (SQLite has one
writer), a claim, a service, network policies and a backup CronJob. All values
are placeholders. Copy the directory and replace them.

The example expects two secrets that you make yourself:

- `hushaut-dump-token` with the key `token`: what `/dump` asks for. The app
  and the backup job both read it. Use 32 or more random characters, for
  example the output of `openssl rand -hex 32`. A line break at the end of
  the value stops the app at the start, with a message that names
  `DUMP_TOKEN`.
- `hushaut-dump` with the keys `access-key-id` and `secret-access-key`: the
  bucket. Only the backup job reads it.

The example needs 0.1.1 or newer. 0.1.0 does not know `DUMP_TOKEN` and gives
`/dump` to anyone who reaches the internal port.

Cloudflare side, in words: publish the service through a tunnel and put an
Access application in front of the hostname with a policy for the people who
live there. Add a second Access application for the path `/cal/*` (the
wildcard is part of it) with a Bypass policy, so calendar clients can fetch
it. The wildcard leaves `/cal` and `/calendar` behind the sign-in. Access
neither checks nor logs requests that match the Bypass policy, so under
`/cal/` the app is the only guard. Take the team domain and the audience tag of
the first application for the configuration. For everything else the app checks
the token again and keeps its own allow list, so a wrong Access policy alone
does not let anyone in.

## Workload tokens

A program in the same Kubernetes cluster, such as an assistant that runs the
MCP server, can read and add without anybody's personal sign-in. It sends a
short-lived service account token made for this app in `X-Workload-Token`. The
app asks the API server whether the token is genuine (`TokenReview`) and looks
the account up in its own list. This is off unless it is configured, and people
still sign in through Access as before.

| Setting | Meaning |
| --- | --- |
| `WORKLOAD_AUDIENCE` | The audience the token must be made for, such as `hushaut`. |
| `WORKLOAD_ACCOUNTS` | JSON list of the accounts, each `{"user": "system:serviceaccount:<namespace>:<name>", "email": "<sign-in address of a member>", "households": [1], "via": "crew"}`. It holds an address, so keep it in a secret. |
| `WORKLOAD_API_URL` | Default `https://kubernetes.default.svc`. |
| `WORKLOAD_API_TOKEN_FILE` | The app's own token. Default `/var/run/secrets/kubernetes.io/serviceaccount/token`. |
| `WORKLOAD_API_CA_FILE` | The cluster CA. Default `/var/run/secrets/kubernetes.io/serviceaccount/ca.crt`. |

`WORKLOAD_AUDIENCE` and `WORKLOAD_ACCOUNTS` go together. One without the other,
a wrong value, `AUTH_MODE=none` or a token or CA file that cannot be read stops
the start.

**What such a caller may do.** An allow list of routes: `GET /api/households`,
under `/h/<id>` `GET /api/household`, `/api/balance`, `/api/expenses`,
`/api/expenses/<id>`, `/api/list`, `/api/chores`, `/api/events`, and `POST
/api/list`, `/api/expenses` (without `finish_list`), `/api/events`. Everything
else is a 403, a new route included. It sees the households listed for it and
no other household of that member.

**Who did it.** The member stays the author, and the payer unless the booking
names another. The history keeps the label in `via`, the pages show "(via
crew)" beside the name, and the JSON export carries `via` on what the program
made.

Adding an item that somebody has checked off puts it back on the list, as a
person's add does. No second item is made, the first author stays on it, and
the history records the reopening with `via`.

**How it is checked.** A token is accepted only when the API server says it is
authenticated, names the audience back and names a listed user. Anything else
is a 403 with no other way in. When the API server cannot be reached, or
answers 429 or 5xx, or too many unknown tokens arrive, the answer is a 503 with
`Retry-After`, again with no other way in. A request that carries both this
header and an Access assertion is refused. A yes or no is remembered for at
most 30 seconds, and an expired token is refused before that memory is asked.
Unknown tokens are reviewed for one TCP peer at most ten at once and then one a
second, and for all peers together fifty at once and then ten a second.
Forwarded headers are not read for this. Only a verified token skips the
same-origin check. A removed account keeps working for up to 30 seconds.

**Kubernetes.** `deploy/kubernetes/example/workload/` is a kustomize component:
a ServiceAccount, a ClusterRole with `create` on `tokenreviews` and nothing
else, the projected token and CA, the two settings and the network rules.
Uncomment `components` in `kustomization.yaml`, create the secret
`hushaut-workload` and replace the placeholders in its `networkpolicy.yaml`.
The client needs `automountServiceAccountToken: false` and a projected token
of its own with the same audience.

**Rollback.** The `via` column is added beside the numbered migrations, so an
earlier version opens the same database and ignores it.

## Upgrading from 0.2

The first start of 0.3 migrates the database: the existing people become
household 1, and every sign-in address that belonged to a person moves with
them. Back up first (see below). Then check these points.

- A person who was added in 0.2 but never signed in has no address. Open More,
  Administration, and use "Add address" on that person before they open the
  app. Without it, an address that is in `ALLOWED_EMAILS` lands on the form
  "Start a household", and what they book there would not be in the shared
  household.
- `ALLOWED_EMAILS` now only decides who may start a household. A person with
  an active membership gets in whether or not their address is listed.
  Removing an address from the list no longer locks the person out: deactivate
  the person, or remove the address, on the administration page.
- Pages, API calls and exports moved under `/h/<id>/`. A GET of an old page
  path is redirected to the household. A script that fetches
  `/export/hushaut.json` or `/export/*.csv` must call
  `/h/<id>/export/...` or follow redirects (`curl -L`). An open browser tab
  from 0.2 answers a save with "hushaut was updated. Reload the page", and
  what was typed in it is lost.
- The backup route on the internal port (`/dump`) is unchanged.

## Backup and restore

The CronJob in the example asks the internal server for `/dump` and sends the
token from the secret `hushaut-dump-token`. The app writes a consistent copy
with `VACUUM INTO`, streams it and deletes it. The job checks the SQLite
header and uploads the file with rclone to an S3-compatible bucket. It does
not mount the claim.

When the app refuses the token (401), or its `DUMP_TOKEN` is not set or empty
(404), the job stops at once and its log says which of the two it was.
Anything else is tried five times. To change the token, change the secret and
restart the app: the app reads the value once, at the start, and the job reads
it at every run.

The objects are named `hushaut/hushaut-<UTC time>.db`. A bucket rule that
expires or locks objects can name that prefix.

To restore with the example manifests, download the dump you want from the
bucket. Then stop the app and wait until its pod is gone:

```sh
kubectl -n hushaut scale deployment/hushaut --replicas=0
kubectl -n hushaut wait --for=delete pod -l app.kubernetes.io/name=hushaut --timeout=120s
```

Go on only when the wait has ended without an error. After a timeout the app
still has the database open, and a file replaced under it can be damaged. Then
start a one-off pod that mounts the claim, put the dump in its place and start
the app again:

```sh
kubectl -n hushaut apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: hushaut-restore
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: restore
      image: docker.io/library/busybox:1.37
      command: ["sleep", "3600"]
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: [ALL]
      volumeMounts:
        - name: data
          mountPath: /data
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: hushaut-data
EOF
kubectl -n hushaut wait --for=condition=Ready pod/hushaut-restore
kubectl -n hushaut exec hushaut-restore -- rm -f /data/hushaut.db /data/hushaut.db-wal /data/hushaut.db-shm
kubectl -n hushaut cp hushaut-<time>.db hushaut-restore:/data/hushaut.db
kubectl -n hushaut delete pod hushaut-restore
kubectl -n hushaut scale deployment/hushaut --replicas=1
```

`busybox:1.37` stands for any small image with `sh`, `sleep` and `tar`, which
`kubectl cp` needs in the container. Pin the one you use.

Without Kubernetes, stop the app, put the file at `DATA_DIR/hushaut.db`, remove
any `hushaut.db-wal` and `hushaut.db-shm` next to it, and start the app again.

## Development

```sh
npm run gate
```

The gate runs eslint, the hygiene script and the tests with a coverage floor
(90 % lines and functions, 80 % branches). The hygiene script reads tracked
files, so `git add` a new file before you run it. The hygiene script and its
tests need `git` on the path. Without it the hygiene tests are skipped with a
message that says so, and the script itself fails. It fails on secrets,
personal data, non-reserved e-mail addresses, tracked images, lockfile URLs
outside the public registry and personal commit identities.

The tests of `mcp/` run in the same gate. `AGENTS.md` has the conventions and a map of the code. Decisions are in
`docs/adr/`.

## An MCP server

`mcp/` holds `hushaut-mcp`, a server for the Model Context Protocol over
stdio. An assistant can read the balance, expenses, shopping list, chores and
calendar of a household, and add a list item, an expense or an event. It cannot
delete, edit, settle or close anything.

It calls the app's own API as the person who is signed in, so the app's checks
all apply. With Cloudflare Access the person signs in once with
`cloudflared access login <url>`, and the server gets the token from
`cloudflared access token -app=<url>` (`HUSHAUT_TOKEN_COMMAND`). It has no
dependency, is private for now and is not copied into the image.

```sh
HUSHAUT_URL=https://hushaut.example.com \
HUSHAUT_TOKEN_COMMAND='cloudflared access token -app=https://hushaut.example.com' \
node mcp/bin/hushaut-mcp.mjs
```

Text that comes back from a household was typed by people. The server hands it
over as data, apart from its own sentences, but a model that reads it can be
talked into calling a write tool. Every write is in the history under the
person's name and can be undone in the app. `mcp/README.md` has the tools, the
settings, how to register it in a client and the security notes.

## Reading a bill and sharing to hushaut

Both ways only fill in the form for a new expense. The person looks at it and
saves. Nothing is booked without a tap.

**Scanning a QR-bill.** The new-expense page has "Scan bill" (the rear camera
in a small view, which looks for a QR code until it finds a bill) and "Choose
photo" (a picture from the camera or the gallery). Both use the browser's own
`BarcodeDetector`, so there is no library and no polyfill. A browser without it
(Safari, Firefox) does not get the buttons and the page says that it cannot
read codes. It works in Chrome on Android and in desktop Chrome on macOS.
The camera needs HTTPS, which Access in front of the app gives it, or localhost.

The payload is read by `public/lib/qrbill.js`: the Swiss Payment Standard
("SPC", version 02xx). It is refused as "not a Swiss QR-bill", with the reason,
unless the header, the number of lines, the check digits of the IBAN (Swiss or
Liechtenstein), the currency (CHF or EUR), the amount (at most two decimals, at
most 999999999.99), the address of the payee and the reference fit. What goes
into the form: the amount only for CHF (a bill in EUR leaves it empty and says
why), the purpose (payee, then the message, within 80 characters) and today's
day. Category and split stay as the form has them. The payee, the IBAN and the
reference are shown in a box under the form and are not stored.

The camera stops as soon as a bill is read, when "Close" is tapped and when the
page is hidden or left. The image and the code never leave the device: the
script makes no request, and a test checks it.

The server sends `Permissions-Policy: camera=(self), microphone=(), geolocation=(),
payment=(), usb=()` with every answer. The camera is for the app's own pages and
for nothing else, and the other features the app never uses are off. The
Content-Security-Policy did not change: a camera needs none, and the preview of
a shared picture is a canvas.

**Sharing to hushaut.** The web app manifest has a `share_target`: a POST of a
multipart form to `/share` with `title`, `text`, `url` and `files` (pictures and
PDFs). On Android, an installed web app then shows up in the share sheet of
other apps. The manifest is one for the whole installation, so the target has no
household in it, like `start_url`. `/share` picks the household as `/` does:
the only one, or the one the hint cookie names, else the page "Your households".

The service worker takes that POST on the device. It keeps the first picture or
PDF (at most 25 MiB) and the words in a cache of its own and answers 303 to
`/share?shared=1`, which the server turns into the form with a marker. The
server does not get the file on this path. On the form, the picture is read for a QR code
as above and shown as a small preview. For a PDF, or when there is no code, the
page says "No QR code found, please type in the amount" and takes the shared
title or text as the purpose. A plain amount in the shared text ("CHF 45.90")
fills the amount only when exactly one clear sum is named. The hand-over is
deleted when the page has read it, and any hand-over older than ten minutes is
deleted when the worker starts and on the next visit of the page.

Where there is no worker for the POST (the app is not installed, or another
browser shares), `POST /share` and `GET /share` redirect to the form with a line
that says what works. The POST body is not read or stored, but the browser has already sent it. A shared item cannot be read in
a browser that does not support the share target (iOS, desktop). With several
households and no hint cookie yet, the shared item lands on the choice page and
is kept for ten minutes, but the form is not opened.

## Paying with a QR bill

Each person may keep one payee account under More, Account for the QR bill:
a Swiss or Liechtenstein IBAN, the name of the holder and a postal address.
Only the owner can set, change or remove it. A QR-IBAN (institution number
30000 to 31999) is refused, because a bill with one needs a reference, which
this bill does not have.

On the settle page, a person who owes somebody with an account gets "Pay by QR
bill". The page draws a Swiss QR bill code for what is owed, or a smaller part
that is typed, with the message "hushaut" and the month. Read it with the
banking app from another screen, or type the details shown beside it. It is
the code only: no payment slip and no PDF. hushaut does not see the payment.
The page links to the form that records the settlement, with the amount
filled in. The page is limited to 20 requests a minute for each person.

The code is drawn by `public/lib/qrcode.js`, with no library. It writes an
inline SVG, so the Content-Security-Policy is unchanged.

The account is in no list, export, calendar feed, log line, history text or
MCP tool. The dump is the whole SQLite file, so it holds the IBAN, the name
and the address in the clear, as it holds every other value. The owner sees
their own account on the page. A person who owes the owner sees it on the bill
page for that debt, and nobody else sees it.

## Receipt photos

From 0.15.0 an expense can carry one photo of its receipt. On "new expense" and
"edit expense" a person picks a photo or takes one (on a phone the file field
offers the camera, and a second button asks for it first), sees a preview and
can take it away again. The expense page shows the photo small, a tap shows it
large, and "remove receipt" deletes the bytes. The decisions and their reasons
are in `docs/adr/0013-receipt-photo.md`. In short:

- **The browser scales, the server checks.** The photo is drawn on a canvas at
  most 1600 pixels on the long side and written as JPEG, which drops the EXIF
  block with the location before anything is sent. The server takes JPEG, PNG
  and WebP by their first bytes only, up to **700 KiB** (a base64 body has to
  stay under the 1 MiB every route is capped at), reads the size from the
  header and refuses a side above 2400 pixels. It also checks that the file is
  whole (a header with no image data, or no end marker, is refused) and cuts out
  the metadata blocks (EXIF, XMP, comments, text chunks), so a raw JPEG sent
  straight to the API loses its location too. The content type a client sends
  is not looked at.
- **The bytes are in the database**, in the table `expense_receipt`, so the
  nightly dump holds them and there is one place to back up. The dump grows
  with the photos. Per household at most **300 receipts and 100 MiB**; a write
  over either is a 409 that says to remove an old receipt.
- **The JSON export names the receipt and does not hold it.** An expense has
  `receipt: null` or `{ type, size, digest, width, height }`. The bytes are
  bulky and are the household's own record, which the dump keeps. The CSV
  files are unchanged. An export therefore cannot restore the photos; the dump
  can.
- **A receipt has the lock of its expense.** In a closed month it can be neither
  added nor removed, and a deleted expense cannot be changed either. A deleted
  expense keeps its photo, because expenses are only ever deleted softly and
  can be restored; nothing purges them. Whoever wants the bytes of a deleted
  expense gone restores it, removes the receipt and deletes it again.
- **The history says "receipt added", "replaced" or "removed"** and never holds
  a byte, a size or a digest.
- **Serving** is `GET /h/<id>/expenses/<id>/receipt`, behind the same access
  check as the expense. The type comes from the stored kind, the answer is
  `nosniff`, an attachment, in a sandbox, and cached privately by digest. The
  Content-Security-Policy is unchanged: the preview before saving is a canvas.
- **A failed upload never loses the expense.** The expense is saved first and the
  photo second. If the photo fails, the person lands on the expense page with a
  notice that the expense is saved and the photo is not, and edits the expense
  to try again.

## Reading a receipt with your own model

Off unless you set `RECEIPT_MODEL_URL` and `RECEIPT_MODEL`. With them, "new
expense" shows a button "Read from the photo" once a photo is chosen, and a
sentence that says where the photo goes: **to the model on your own server and
nowhere else.** It is never automatic.

- The server sends the scaled photo to `POST {RECEIPT_MODEL_URL}/api/chat` with
  `stream: false` and `format: json`, and a fixed prompt that asks for the
  amount, the currency, the date and the shop. Nothing a person typed goes
  into the prompt. There is no allow list of hosts, because the address is yours.
  The request follows no redirect, has no cookies, ends after
  `RECEIPT_MODEL_TIMEOUT`, and the answer is read up to 64 KiB. One request runs
  at a time, three may wait, a fifth is told the model is busy.
- **The answer is untrusted.** A receipt can carry any words, including
  instructions to the model. Only four values are taken, each under the rules of
  a typed entry, and every other key is dropped: the amount (a decimal with at
  most two places within the limits of the app; `1'234.50` and `12,50` are read,
  anything that could mean two sums is not), the currency (an amount in another
  currency than CHF is dropped, and the page says so), the day (ISO or `11.12.2026`,
  not before the open month and not after tomorrow), and the purpose (cut to 80
  characters, without control characters). The values only fill the form. The
  person checks and saves, and the page says that a model read them and that
  they may be wrong. A failed or slow reading says so and leaves the form as it
  was.
- **The log has one fixed line per request**, `receipt model: 2xx`, `4xx`, `5xx`,
  `3xx`, `no answer`, `unusable answer` or `busy`. Never the photo, the answer
  or the address.
- **Network:** the pod needs egress to that one address and port. The example
  network policy has a commented rule for it. The rule for port 443 leaves out
  private ranges, so a model on your own network needs its own rule.

Which model works is your choice. It must accept images through the `images`
field of the chat API (`llava`, `llama3.2-vision`, `qwen2.5vl` and the like on
Ollama). Nothing here checks how well it reads.

## The picture of the sign-in account

With `SIGNIN_PICTURE=1` a member can have the picture of the account they sign
in with, next to the picture they upload on their profile page. **The default is
off.** With it off the server makes no request but the one for Cloudflare's
public keys, and the profile page does not mention the option.

What leaves the pod when it is on, at most once a day per member, after that
member opened a page of the app (it runs in the background, and nothing waits
for it):

1. One request to `https://<CF_ACCESS_TEAM_DOMAIN>/cdn-cgi/access/get-identity`
   with the member's own `CF_Authorization` cookie, which the browser already
   sent to the app. The cookie goes to this address and to no other, and the
   address comes from the configuration, never from a token.
2. If the identity provider passed a picture along, one request to the picture
   host, with no cookie, no credential and no other header than `Accept`. The
   host must be `lh3.googleusercontent.com` (Google) or
   `avatars.githubusercontent.com` (GitHub), over https, without a port or
   credentials. For Google the request asks for `=s256-c`, a small size.

Nothing else leaves: no name, no address and no household data go to the picture
host, and the identity answer is not kept. The picture is stored in its own
table, so the member's own upload wins, and removing the upload brings the
sign-in picture back. A member can switch it off on their profile page, which
also deletes what is kept. The export says whether a member has a picture, as
before, and does not hold it.

What the identity holds depends on the identity provider's setup in Cloudflare
Zero Trust. For Google the provider must be set up as OpenID Connect with the
`picture` claim passed on; the app then finds it under `oidc_fields` or
`custom` (it reads both, and tolerates every other shape). GitHub passes no
picture claim: when the identity names a numeric GitHub account id, the public
avatar `https://avatars.githubusercontent.com/u/<id>` is used, and without one
there is no picture. Whatever is not found is no error: the member keeps the
initials, and the profile page says why in plain words. It keeps one word per
member for how the last try ended (`stored`, `none` when the sign-in handed over no picture,
or `failed`), never an address. With Google behind Access the identity usually
holds no picture at all, so the page says "Your sign-in did not hand over a
picture. Upload one here." and offers the upload.

This is a request from the server to an address that comes out of a token, so
it is kept narrow. The host is one of two fixed names, and the address that is
fetched is built again from its path. That is why the resolved address is not
checked for being private or loopback: nobody who can write a claim can make
`lh3.googleusercontent.com` or `avatars.githubusercontent.com` resolve to one,
and a check after the lookup would only leave a gap between the lookup and the
connection. A redirect is followed to the same host only, twice at most. Each
answer is read with a limit that is applied while reading (64 KiB for the
identity, 100 KiB for the picture) under a timeout of five seconds. The picture
goes through the checks of an upload: JPEG, PNG or WebP by its first bytes and
at most 100 KiB. The server does not decode an image, so a bigger picture is
refused, not scaled. The example NetworkPolicy already keeps the pod from
private addresses.

Any failing step is silent for the person and one line in the log with a fixed
label (`sign-in picture: picture size failed`), never an address, a query, a
name or a cookie. The day's try counts also when it failed, so a broken identity
provider is asked once a day and not on every page.

## Security model

- Cloudflare Access signs the user in. The app verifies the RS256 token itself
  with `node:crypto`: signature, issuer, audience and expiry, with keys from
  the team's certificate endpoint. An answer from that endpoint without a
  usable key, or larger than 64 KiB, is refused and the keys already held stay
  in use.
- A valid token is not yet a way in. The address needs an active membership in
  a household, or it must be in `ALLOWED_EMAILS` to start one. Any other
  address gets `403`. The same address may be a member of several households.
- A household's pages and API sit under `/h/<id>/` and answer only its
  members. For anybody else the household does not exist: the answer is the
  same 404 as for an id that was never made, and a test checks that no list,
  history, export or balance crosses from one household to another.
- Every state-changing request must be same-origin and carry
  `X-Requested-With`. The server checks this before it looks up a route.
- Every member of the household sees and can change every booking. That is
  the point of the app, and the history says who did what. Sign-in addresses
  appear on the administration page to an administrator of that household
  and nowhere else: no other page, API answer, export, log line or history
  row shows one, not even to the other members.
- `/dump` on the internal port needs the token in `DUMP_TOKEN`. The app
  compares SHA-256 digests in constant time and logs a refusal without what
  was sent. It does not count failed tries. A token made with
  `openssl rand -hex 32` has 256 bits.
- The token and the dump cross the cluster in plain HTTP. The token stops a
  caller that can only connect. Whoever can capture packets on the app's node
  reads both.
- The Content-Security-Policy allows no inline script or style. The
  Permissions-Policy allows the camera for the app itself and switches off the
  microphone, location, payment and USB.
- `POST /share`, the target of "Share to hushaut", is the one write that needs
  no `X-Requested-With`, because a browser cannot add it. It is behind Access,
  never reads its body and only redirects.
- A receipt photo is the household's, like the booking it belongs to: any member
  sees it, and a photo of another household is a 404. It is served as a
  sandboxed attachment with `nosniff`, only JPEG, PNG and WebP can be stored, and
  its writes are expense writes (version, 409, 423 in a closed month).
- A payee account is the owner's: only they write or remove it, and a bill
  page opens only for a person who owes its owner now. Any other case, a
  missing account included, is the same 404. The bill page is limited to 20
  requests a minute for each person and is never cached.
- Closing and reopening a month is a write like a booking: any member of the
  household may do it, a member of another household gets the 404 of any
  household that is not theirs, and the month the page showed is the version
  of the write, so a stale one is a 409.
- Budgets are the household's, as the bookings are: any member reads and sets
  them, and a stale version is refused (409), per category.
- Refusals are logged with method, path and reason. Never with a token or an
  e-mail address. Requests under `/cal/` are logged without the path, and so
  is a refused path that looks like a calendar link (`/CAL/...`,
  `/cal%2f...`).

## Privacy

There is no telemetry and no third-party request from the browser: fonts are
served from the app. A receipt photo stays on the server in the database. Only if the operator has set up a model does it leave the pod, and then only to that model's address, when a person presses "Read from the photo". A bill that is scanned or chosen stays on the
device: the picture and the code are read by the browser and the server gets
nothing but what is saved with the expense. A bill shared from another app stays on
the device when the installed service worker takes the share. Where no worker
does, the browser's own request `POST /share` carries the file to the server,
which does not read or store the body but cannot undo that the bytes were sent. The server fetches Cloudflare's public keys and nothing
else, unless the option `SIGNIN_PICTURE=1` is on or Web Push is set up (then it also sends encrypted messages to the push service of each subscribed browser) (see "The picture of the
sign-in account"). Your data lives in one SQLite file, and the page under More, Privacy says in plain words what is in it. An administrator of a household can read
that household's sign-in addresses and nobody else's. The example backup job copies it
every night to the bucket you name, and nothing else leaves the pod, with that option off. The copy holds payee accounts (IBAN, name, address) in the clear.

## Licence

MIT, see `LICENSE`. The fonts in `public/fonts/` are IBM Plex Mono and
Schibsted Grotesk under the SIL Open Font License 1.1. The licence texts are
next to them.
