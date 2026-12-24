# 9. The calendar feed is a link per member, expanded, and only its hash is kept

## Context

ADR 4 opened `/cal/` without a sign-in and put a test file there. The real
calendar needs a link per person that Google Calendar, Outlook or a phone can
subscribe to. Those services fetch from their own servers, keep a copy of what
they fetch, and cannot sign in. Whoever holds the link reads the calendar, so
the link is a secret.

## Decision

Each member has at most one link, `/cal/<token>.ics`. The token is 32 random
bytes in base64url, 43 characters. The server shows it once, in the answer to
the call that makes it, and stores only its SHA-256. A lost link is replaced
by a new one, which stops the old one in the same transaction. Turning the
link off, or deactivating the member, stops it at once. Removing a member's
last sign-in address deletes the link: a person who cannot sign in cannot turn
it off either. With an address again, they make a new one.

The path is matched with one exact regular expression on the raw request
path, before anything is looked up. A wrong token, a path of another shape and
a failed lookup give the same 404, byte for byte. The log says that a feed was
served and to which client, never the path, the token or a name.

The feed writes each occurrence of a repeating event as an entry of its own.
There is no `RRULE` and no `VTIMEZONE`. Events are stored as wall-clock days
and times in the household's zone, and each occurrence is converted on its own
date, so 07:00 stays 07:00 over a clock change without a time zone definition
in the file. The feed reaches from a month before today to a year ahead, with
at most 1000 entries. It names people by their short code and carries no
names, no sign-in addresses, no organizer and no note, because calendar
services keep a copy.

## Consequences

- A client that does not understand `RRULE` or `VTIMEZONE` still shows the
  right hours.
- The feed is longer than a rule would be. For a household of a few people it
  stays small.
- The link cannot be shown again. This is the price of keeping only a hash.
- Cloudflare still carries the link in the request path, so it stays a secret
  that the member keeps to themselves.
