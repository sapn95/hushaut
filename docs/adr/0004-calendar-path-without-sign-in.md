# 4. The calendar path works without sign-in and serves a test file only

## Context

People subscribe to a calendar feed from Google Calendar or Outlook. Those
services fetch the link from their own servers and cannot sign in to Cloudflare
Access. A feed behind Access cannot be subscribed to.

## Decision

Everything under `/cal/` is reachable without a token. Access has a Bypass
policy for the path `/cal/*`, so it lets those requests through without
checking or logging them. `/cal` and `/calendar` stay behind the sign-in. The
server routes on the raw request path with an exact comparison and never
normalises it: no decoding, no dot-segment removal, no `new URL`. In 0.1.0 the
only file is `/cal/test.ics`, a fixed feed with four entries and no personal
data, served to `GET` and `HEAD`. Every other path under `/cal/` answers 404,
never 403 and never a redirect. A malformed request target is 400 before any
routing, as it is for every other path. The log holds a fixed label, the
method and the client's name for these requests, never the URL. A path that
only looks like a calendar link (`/CAL/...`, `/cal%2f...`) is not under
`/cal/`: it is refused with 403, and the refusal is logged without the path.
Real feeds come in step 5 and will use a long random token in the path, which
the owner can renew.

## Consequences

- The test file proves early that both calendar services can read a feed from
  this deployment.
- What passes through the path is limited by what the code serves there, which
  is why a test pins it with raw request targets.
- Access does not log these requests, but Cloudflare still carries the feed URL.
  The token in step 5 has to be treated as a secret for that reason.
