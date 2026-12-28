# hushaut-mcp

An MCP server for [hushaut](../README.md). It lets an AI assistant read the
balance, the expenses, the shopping list, the chores and the calendar of a
household, and add a list item, an expense or a calendar event.

It is a client of the app's own HTTP API, acting as the person who is signed
in. It has no dependency and does not touch the database. Everything it does
goes through `/h/<id>/api/...`, so the app's access checks, write headers,
versions and locks apply as they do to the browser. The package is private for
now and is not part of the server image.

Requires Node 22.13 or later.

## Tools

| Tool | What it does |
| --- | --- |
| `hushaut_households` | The households of the signed-in person (id, name). |
| `hushaut_balance` | Who owes whom (every booking so far, counted from the open month with its carry), who "you" are, the household's `today`, and the payments that settle it. |
| `hushaut_expenses` | Expenses of a month, or of a range of days (up to 12 months), newest first. Optional category and limit. |
| `hushaut_expense` | One expense by id, with each person's share. |
| `hushaut_list` | The shopping list: to buy, and in the cart. |
| `hushaut_chores` | The chores of this week: who holds each, open or done. |
| `hushaut_calendar` | Events from one day to another (at most 62 days). Default: today and 13 days on. |
| `hushaut_list_add` | Puts an item on the list. Optional quantity and note. |
| `hushaut_expense_add` | Enters an expense. Amount, purpose, optional date, payer, category, equal split. |
| `hushaut_event_add` | Enters an event, all day (`day`) or timed (`start`, `end`). Optional category. |

Every tool takes an optional `household` (see below). Reads are annotated
`readOnlyHint: true`. Writes have `destructiveHint: false`; `hushaut_list_add`
is `idempotentHint: true` (an item that is listed is not added twice), the
other two are `false`.

There is no tool to delete, edit, restore, settle up or close a month, and none
for the receipts, the household notes, the members' addresses, calendar links
or push settings. Add one only with a new decision.

Not offered because the app's API has no such thing or the concept does not ask
for it: a text search over expenses (the app has none), percent and fixed
splits, periods and repeating entries, and recurring events.

### Amounts and dates

Amounts go in as a decimal string (`"12.50"`) or a number with at most two
decimals, above 0 and at most 100000.00. They come out as decimal strings with
the currency (`"12.50"` and `"currency": "CHF"`). The app counts whole Rappen
and this server converts with integer arithmetic.

Dates are `YYYY-MM-DD`, months `YYYY-MM`, times of an event
`YYYY-MM-DDTHH:MM` in the household's zone. "Today" is the household's today,
as the app says it.

### Defaults of `hushaut_expense_add`

- Date: today in the household's zone.
- Paid by: the signed-in person. Another member is named by name or short code.
- Category: `other`. One of `groceries`, `drinks`, `household`, `fixed`, `going_out`, `other`.
- Split: the household's standard split, which is equal among every active
  member until the household saves percentages under More (a saved percent
  split that no longer fits the active members falls back to equal, and the
  answer says so). The answer always says which split was used.
  `split: { "mode": "equal", "members": ["Mara"] }` narrows it to an equal split,
  and `split: { "mode": "percent", "percent": [{ "member": "Luca", "percent": 60 }, { "member": "Mara", "percent": 40 }] }`
  gives whole percentages that add up to 100.

### Writing twice

The app has a retry key for expenses and events (the offline queue uses the
same). Each write sends a fresh `client_id` and returns it as `request_id`.
Repeating a call with that `request_id` and the same values cannot book twice:
the app answers with the stored row. A call without one is a new booking.

This server never repeats a write by itself. After a time-out, a lost
connection or a 5xx the answer says the write may or may not have been saved
and how to repeat it safely. For an expense the answer carries the values as
they were resolved (`retry_with`: the date, payer, category and people that
defaults filled in) and the same `request_id`: repeat with exactly these, so a
repeat after midnight is still the same request. The shopping list has no key,
and a repeated add can put back an item that somebody has checked meanwhile, so
after an unsure add the answer says to read the list first. The single exception to "never repeats" is the sign-in: when the app
answers 401, or 403 without its own JSON error text, or redirects to its login
page, the request was not carried out, so the token is renewed and the same
request is sent once more. A 403 in the app's own JSON (a person who is in no
household) is an answer: nothing is renewed or repeated.

## Configuration

All settings are environment variables.

| Variable | Meaning |
| --- | --- |
| `HUSHAUT_URL` | Required. The address of the instance, `https://hushaut.example.com`. `http` only for `localhost`, `127.0.0.1` and `[::1]`, and with `HUSHAUT_TOKEN_FILE` also for names ending in `.svc` or `.svc.cluster.local`. No path, no credentials. Only this origin is ever called. |
| `HUSHAUT_HOUSEHOLD` | Optional. The household id. Without it the server asks the app for the person's households and uses the only one. With several, the caller must pass `household` to the tool. With it set, a tool argument naming another household is refused. |
| `HUSHAUT_TOKEN_COMMAND` | A command whose last output line is the sign-in token. See below. Leave it out with `HUSHAUT_TOKEN_FILE`, or for an instance with `AUTH_MODE=none` on this machine. |
| `HUSHAUT_TOKEN_HEADER` | The header the token is sent in. Default `cf-access-token`. |
| `HUSHAUT_TOKEN_FILE` | A file that holds a workload token, read for every request and sent in `x-workload-token`. See below. It cannot be combined with `HUSHAUT_TOKEN_COMMAND` or `HUSHAUT_TOKEN_HEADER`. |
| `HUSHAUT_REQUEST_TIMEOUT_MS` | Time limit per request. Default 15000, 500 to 120000. |
| `HUSHAUT_TOKEN_TIMEOUT_MS` | Time limit of the token command. Default 20000, 200 to 120000. |

### The token command

The command is run without a shell, in a process group of its own, with a time
limit, and its output is read up to 64 KiB. At the time limit, on too much
output, and when the server ends, the whole group is killed with SIGKILL, so a
command that ignores SIGTERM or leaves a child behind cannot hold a call longer
than the limit. The server does not wait for the pipes to close after the kill:
it closes them and answers within a second, even when a child that left the
group still holds them. Process groups exist on macOS and Linux only. On
Windows only the command itself is killed, so a child it started may live on;
the call still ends in time, but Windows is not tested. Its last non-empty output line is the token. What it prints or
writes to its error stream is never logged and never returned to the model.
An error says only that it failed, timed out or printed no usable token.

Write the command in one of two ways:

- A JSON array of strings: `["cloudflared","access","token","-app=https://hushaut.example.com"]`.
- A plain line, cut at spaces and tabs. Double or single quotes keep spaces
  together (`-app="https://a b"`) and may sit inside a word. There is no escape
  character, no variable, no `~`, no glob and no operator: `|`, `;`, `&` and
  `$` are ordinary letters.

The token is kept in memory only. It is used until a minute before the `exp`
claim of a JWT, at most an hour, and five minutes when it tells no expiry. On a
401 or a refused 403 it is dropped, the command runs again and the request is
sent once more.

When the client closes the input, requests still running get 2 seconds to
answer. Then the token command is killed and the server ends.

### Cloudflare Access (the normal setup)

The app runs with `AUTH_MODE=access`. It checks the `Cf-Access-Jwt-Assertion`
header that Cloudflare Access sets, verifies its RS256 signature against the
team's keys, the issuer and the application's audience, and takes the
person's address from it. A request from this server reaches Access with the
person's own session token in the `cf-access-token` header. Access checks it
and passes the signed assertion on. So the app sees the same person it sees in
a browser.

1. Sign in once: `cloudflared access login https://hushaut.example.com`.
2. Set `HUSHAUT_TOKEN_COMMAND` to
   `cloudflared access token -app=https://hushaut.example.com`.

When the session has ended, the command fails or prints no token and the tool
says so. Sign in again with step 1.

A write also needs `Origin` to equal the instance's `PUBLIC_ORIGIN`, which this
server sends from `HUSHAUT_URL`. Both must be the same address, as they are
behind Access.

### A workload in the same cluster

The app can accept a Kubernetes service account token from a program in its
own cluster (see "Workload tokens" in the [app's README](../README.md)). Mount
a projected token with the audience the app expects and point the server at it:

```text
HUSHAUT_URL=http://hushaut.example.svc.cluster.local:8080
HUSHAUT_TOKEN_FILE=/var/run/secrets/hushaut/token
```

The file is read for every request, because the kubelet replaces it before it
expires. Its content goes to the configured origin only, and a redirect is not
followed. The app lets such a caller read and add, nothing else. An add of an
item that was checked off puts it back on the list. When the app cannot check
the token it answers 503, and the tool says to try again. What it adds
is stored under the member the account is configured for and shown "via" its
label. In the answers of the tools, "the signed-in person" is that member.

### An instance with `AUTH_MODE=none`

For a laptop. Leave the token command out and use an `http://127.0.0.1:<port>`
address. Start the app with `PUBLIC_ORIGIN` set to that same address,
otherwise the app refuses every write (reads work). Both sides, in full:

```text
PUBLIC_ORIGIN=http://127.0.0.1:8080 npm run web

HUSHAUT_URL=http://127.0.0.1:8080 \
node /path/to/hushaut/mcp/bin/hushaut-mcp.mjs
```

## Registering it in an MCP client

Any client that starts a server from a command line works. The command is
`node` with the path of `bin/hushaut-mcp.mjs`, and the settings go in the
environment of that command:

```text
HUSHAUT_URL=https://hushaut.example.com \
HUSHAUT_TOKEN_COMMAND='cloudflared access token -app=https://hushaut.example.com' \
node /path/to/hushaut/mcp/bin/hushaut-mcp.mjs
```

In a client with a JSON configuration this is a server of type `stdio` with
`command` `node`, `args` `["/path/to/hushaut/mcp/bin/hushaut-mcp.mjs"]` and the
variables under `env`. The server speaks MCP over standard input and output,
one JSON-RPC message per line.

## Protocol

JSON-RPC 2.0 over stdio, newline-delimited. It answers `initialize`, `ping`,
`tools/list` and `tools/call`, and ignores notifications. An unknown method is
`-32601`, malformed JSON is `-32700`, a bad request `-32600`, bad parameters
and an unknown tool `-32602`. Batches are not supported.

Supported revisions: `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`.
The server answers with the client's revision when it is one of these, else
with `2025-11-25`. Newer fields are left out for older revisions
(`structuredContent` and `title` before `2025-06-18`, annotations and
instructions before `2025-03-26`). There is no `outputSchema`, no resources, no
prompts and no cancellation.

Nothing but protocol messages is written to standard output. The log goes to
standard error as a few fixed lines (`ready`, `input closed`, the class of an
unexpected error). It holds no token, no address and nothing of a household.

## Results and errors

A result has a text and, from `2025-06-18`, the same data as
`structuredContent`. The text is the tool's own sentences, then one marker
line, then the data as one line of JSON.

Input is checked here against the schema that `tools/list` shows (types,
lengths, enums, dates, the amount) before any request, and the app checks it
again. A bad input is a tool result with `isError: true`.

An answer of the app that is no success becomes an `isError` result with one
fixed sentence, the HTTP status and the app's own `field` and message text:

| Answer | Sentence |
| --- | --- |
| 400 | The app refused the input. |
| 401, a redirect, a 403 that is not the app's own | The app refused the sign-in. |
| 403 in the app's JSON | The person is in no household, or `PUBLIC_ORIGIN` does not match `HUSHAUT_URL`. |
| 404 | Not found, or the person is not a member. |
| 409 | Conflict: the entry changed or exists already. A 409 on the `request_id` says the first entry was saved, with other values. |
| 423 | The month is closed. |
| 429 | The app is limiting requests. |
| 503 | The app cannot answer right now: try again. With the app's own JSON nothing was saved. |
| 5xx | The app failed. |
| no answer | Could not be reached, or did not answer in time. |

For a write the sentence also says whether it may have been saved: it may have
been after no answer, a 5xx, or a success whose body cannot be read. The app's
JSON errors carry a text and a `field`, not a key. For a 400, 409 or 423 the
text is passed on as `app_error` (in the person's own language); other answers
get the fixed sentence only. Controls of C1, DEL and the Unicode line
separators are replaced in all returned text, and a list answer holds at most
200 rows per part. No stack and no address is ever returned.

Limits: every request has a time limit, an answer is read up to 1 MiB, a
redirect is never followed and only the configured origin is called.

## Security

- **Typed text is data.** Purposes, item names, notes, event titles and member
  names were typed by people in the household. They are returned only as JSON
  string values after the marker line, never mixed into the tool's sentences,
  and a newline in them is escaped, so it cannot pass for a line of its own.
  The server never interprets them. A model should treat them the same way.
- **A model can be talked into writing.** Text it reads can ask it to call
  `hushaut_expense_add` or the other two. Register the server only for people
  and assistants you trust with that, and ask the assistant to confirm writes.
- **It acts with the person's full rights in the household** for the three
  writes. It has no more than a browser has, and the app applies the same checks.
- **Every write is in the app's history under the person's name** and can be
  undone there (delete and restore are in the app, not here).
- It never returns receipt photos, the text of the household notes, account
  details, calendar feed tokens, push endpoints or anybody's sign-in address.
  The app routes it uses do not carry them.
- The token is passed to the app in one header and held in memory. It is in no
  log line and no result.
- The token command runs with the environment of the server and the person's
  rights. Set it to a command you trust.

## Limits

- A model that tries to repeat a write after an unclear failure should use the
  `request_id`, or look first.
- Names are matched by name or short code, case-insensitive, among active
  members.
- A household or member name that is not unique is refused with the list of
  candidates.
- Tested against the app in this repository. Not tested against a real
  Cloudflare Access setup or a specific MCP client.

## Tests

The tests run with the app's tests from the repository root (`npm test`,
`npm run gate`). They start the real app in-process.
