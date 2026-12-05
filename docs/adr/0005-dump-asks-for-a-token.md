# 5. /dump asks for a token

## Context

The internal server hands out a copy of the whole database at `/dump`, for
the backup job. In 0.1.0 it had no sign-in and relied on a NetworkPolicy
that admits the job and no other pod. A policy cannot keep out the node the
pod runs on, and with most network plugins a pod on that node's host network
counts as the node. Such a pod could fetch everything the household has
entered. The only way around it was to turn the internal server off.

## Decision

From 0.1.1 on, `/dump` answers only to `Authorization: Bearer <token>`, where
the token is the value of `DUMP_TOKEN`. When that setting is missing or empty
there is no `/dump`: the path answers 404 like any unknown one, so a
deployment that takes no dumps cannot hand one out by accident. A request
without the right token gets 401 with `WWW-Authenticate: Bearer`, and one line
in the log that does not repeat what was sent. `/version` stays open, because
it says nothing that the image tag does not say.

The app compares the SHA-256 digests of the two tokens with
`crypto.timingSafeEqual`. Digests have one length, so the time an answer takes
says nothing about the token's length or about how much of a guess was right.

`DUMP_TOKEN` must be 32 to 256 characters out of the set RFC 6750 gives a
bearer token (`A-Z a-z 0-9 . _ ~ + / -`, with `=` allowed at the end).
Anything else stops the start with a message that names the setting and not
the value. The set has no quote, no backslash and no space, so a shell script
and a curl config line can carry the token without escaping.

In the example manifests the app and the backup job read the token from one
secret, `hushaut-dump-token`. The job gives it to curl on standard input, as a
config line, so it is on no command line. The container that uploads to the
bucket does not get it, and the app does not get the bucket's keys.

## Consequences

- The node and a pod on its host network still reach the port. They get
  `/version` and a 401.
- The token and the dump cross the cluster in plain HTTP. Whoever can capture
  packets on the app's node reads both. That takes root on the node, or a pod
  on its host network that holds the `NET_RAW` capability. The token stops a
  caller that can only connect, such as a pod made to fetch a URL for someone
  else.
- Whoever can read the secret can read the database. That was already true of
  whoever can mount the claim.
- The app reads the token once, at the start. Changing it means changing the
  secret and restarting the app. Until the restart the job fails with a line
  that says the token was refused.
- The app does not count or slow down failed tries, and it cannot tell
  whether a token is random. One made with `openssl rand -hex 32` has 256
  bits.
- A deployment made from the 0.1.0 example gets no dumps after the upgrade
  until it has the token. The app has no `/dump` without `DUMP_TOKEN`, so the
  old job fails. With the new manifests the app does not start until the
  secret `hushaut-dump-token` exists.
