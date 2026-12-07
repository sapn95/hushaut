# 8. Households, and who may sign in

## Context

Until 0.2.1 the app had one household and one allow list. `ALLOWED_EMAILS`
named the people who could sign in, and a person claimed their place with
their address. Adding a flatmate meant changing the Access policy and the
environment, then restarting. A second flat was not possible at all, and a
member could not be taken out of the app by anybody inside it.

## Decision

**A household is a row, and every other row belongs to one.** Migration 3
rebuilds the tables with a `household_id`. A database from 0.2.1 gets one
household, called `Home`, with every row in it and the ids unchanged.
Triggers refuse a row that points at a member, expense or settlement of
another household. A member row is one person in one household: somebody in
two households has two rows, and the same address may sign in to both.

**The household is in the path.** Pages and API calls live under `/h/<id>/`.
The dispatcher looks up the person's memberships by address, then binds the
stores to that household (`stores.forHousehold(id)`), so a handler cannot
read a row of another one. A person who is not a member of `<id>` gets the
same 404 as for a household that does not exist. Old unprefixed paths answer
303 to the household's path. The root picks the household from the only
membership, or from a cookie that is only a hint and is checked against the
memberships, or sends the person to `/switch`.

**Membership is the way in, `ALLOWED_EMAILS` is the way to start.** A valid
Access token for an address with an active membership gets in. An address
without one gets 403, unless it is in `ALLOWED_EMAILS`: such a founder sees
the form that starts a household and becomes its administrator. Everybody
else is invited by an administrator. The Access policy is still the first
gate and the app still checks its token (ADR 3).

**Two roles, and the last administrator stays.** A member is `admin` or
`member`. An administrator invites, adds an address, removes an address,
changes a role, deactivates and removes a person, and renames the household,
all on `/more/admin`. The write that would leave the household without an
active administrator who has a sign-in is refused in the same transaction.
Nobody deactivates, demotes or removes themselves.

**An address is shown to an administrator of that household and nowhere
else.** The administration page is the only place. No other page, API answer,
export, log line or history row holds one, and a test searches all of them
for a sentinel address. The store returns addresses only from `adminList`.

## Consequences

- Adding a person no longer touches Access or the environment, but the person
  still needs an address that Access lets through.
- Every new table is born with `household_id`, a trigger and a bound store.
- A person who leaves is deactivated, not deleted: their bookings stay. A
  person with no booking and no sign-in can be removed.
- The zero balance before deactivating comes with moving out, not now. A
  person with an open balance can be deactivated; the page does not warn.
- A valid Access token for an address with an active membership gets in,
  whatever `ALLOWED_EMAILS` says: that list only decides who may start a
  household. Before 0.3 removing an address from the list locked the person
  out. Now an administrator has to deactivate the person, or remove the
  address on the administration page.
- A person who was added in 0.2 but never signed in has no address after the
  upgrade. An administrator adds it on the administration page first. Until
  then that address, if it is in `ALLOWED_EMAILS`, sees the form that starts
  a household of its own, and bookings made there are split off.
