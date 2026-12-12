# 12. Web Push sending rules

## Context

0.14.0 sends notifications to browsers. The address a message goes to is chosen by the browser and stored by the server, so it is input from outside. A message leaves the pod for a third party, and a failing push service must not hurt a write.

## Decision

**Where a message may go.** An endpoint is accepted only if it is `https`, has no credentials, no port and no fragment, and its host is on a fixed list: `fcm.googleapis.com`, `updates.push.services.mozilla.com`, one label in front of `push.apple.com`, one label in front of `notify.windows.com`. It is checked when saved and again when sent. Redirects are not followed, cookies and credentials are not sent, and the timeout is short (8 s). Adding a host is a code change and an ADR change.

**What goes out.** One RFC 8291 aes128gcm record (RFC 8292 VAPID header, `node:crypto` only), at most 2048 bytes of payload, TTL and urgency set per kind. The payload holds what the notification shows and a path. It carries no other person's amount and no notes text. An expense message holds only the receiver's own share. The message is built in the receiver's language.

**What is logged.** One fixed line per failure with the status class. Never an endpoint, key, payload or the response body, which is not read.

**What a failure does.** 404 and 410 delete the subscription. 429 and 5xx drop that message only. A subscription with 10 failures in a row over at least 3 days is removed.

**Sending never touches the write.** The dispatcher hands the finished write to a bounded queue (200 jobs, 4 at a time) after the answer is made. A full queue drops the message with one log line. A job that throws is one lost notification, and so is a notifier that throws into the dispatcher: it is caught there, with one fixed log line, and the answer stays as written.

**Self and inactive.** The person who acted is never notified. Inactive members are never notified, and setting a member inactive deletes their subscriptions in the same transaction. Recipients are chosen when the job runs, and each subscription is read again right before its send (same row, same keys, same member, member active, kind still on), because earlier sends may have waited. A result is recorded only against the row and keys it was sent to.

**Chore reminders** use the household zone and a timer of its own that runs every five minutes, so a message is at most that late. A claim row per chore, week and stage is written before sending, so a restart never repeats a message.

**Export.** Chosen kinds are exported. Endpoints and keys are not: they let anybody push to a device and decrypt what was pushed.

## Consequences

An operator must let the pod reach the listed hosts on 443. A new push service needs a code change. Messages are best effort: a notification can be lost, and the app never says it was delivered.
