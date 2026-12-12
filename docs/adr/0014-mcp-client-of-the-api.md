# 14. An MCP server as a client of the HTTP API, with no dependency, acting as the person

## Context

0.16.0 lets an AI assistant read the balance, expenses, shopping list, chores and calendar, and add a list item, an expense or an event. The assistant runs on the person's own machine and speaks the Model Context Protocol, here over stdio.

Three shapes were possible: a second entry in the app that opens the database, a new route set with its own sign-in for assistants, or a client of the routes that exist. The app has strict rules about who may read or write what (ADR 3 and 8), about writes (ADR 7: same origin, the write header, versions, closed months) and about the database (ADR 2: one module). A second path in would have to repeat all of them.

## Decision

**A client of the app's own API.** `mcp/` is a package of its own (`hushaut-mcp`, private for now). It calls `/h/<id>/api/...` over HTTP and nothing else. It has no code path to the database and no new write route. The app checks every request as it checks a browser's: the sign-in, the membership, the version, the lock of a closed month.

**Acts as the person.** The identity is the person's own Access session. A token command (`cloudflared access token -app=<url>` in the normal setup) gives the token, which goes to Cloudflare Access in the `cf-access-token` header. The app still verifies the signed assertion it gets from Access (ADR 3). No new auth mode, no service token, no shared secret in the app. A write in the history carries the person's name. An instance with `AUTH_MODE=none` on this machine needs no token.

**No dependency.** The server speaks JSON-RPC 2.0 over stdio with Node's own modules, as the app does (ADR 1). The protocol surface is small (`initialize`, `ping`, `tools/list`, `tools/call`). A dependency would be an SDK with a large tree, in a package that holds a person's token. The server image gets nothing new: the Dockerfile copies `bin`, `src` and `public` by name and `.dockerignore` lists `mcp`.

**New reads in the app, in the house pattern.** Where the concept lists a read that had no JSON route, the app got one, with the same store call and the same checks as its page: `GET /api/households`, `GET /api/household`, `GET /api/balance`, `GET /api/expenses` and `/api/expenses/:id`, `GET /api/events`. They pick fields one by one. The client never reads HTML.

**Three writes, all additions.** A list item, an expense and an event. No delete, edit, restore, settle or close. Those stay in the app, where the person sees the page and the undo line. An expense is an equal split among named members or everybody, because that is the only split a text request can state without guessing.

**Writes are not repeated.** Expenses and events have a `client_id` in the app (0.11.0). Each write sends a fresh one and returns it as `request_id`. A caller may repeat a call with that id, and the app returns the stored row. The list has no key: a text is listed once, but a repeated add reopens an item that somebody checked meanwhile, so after an unsure add the caller reads the list first. An unsure expense write returns the values it was sent with, so that the repeat is the same request. The one automatic repeat is after a 401, 403 or redirect, where the app has not carried the request out, and it happens once.

**Typed text is data.** The household's words reach a model, and another member can type anything. The server returns them as JSON string values after a marker line and keeps its own sentences apart. It does not filter them and it does not interpret them.

**Limits.** One origin, no redirect followed, a time limit per request, 1 MiB per answer, a size limit and a time limit on the token command, no token in a log line or a result.

## Consequences

An assistant with this server can write as the person. The README says so, and that a model can be talked into writing by text it reads. The history and the undo in the app are the repair.

Without a shell the token command is a program and arguments. A person who needs a pipe writes a small script.

The reads are new surface for the app and are covered by its tests. Because the writes use the existing routes, a change to those routes is a change for the MCP server too, and its tests run in the same gate.

A new tool needs a new decision when it is not a pure read or an addition.
