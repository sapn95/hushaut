# 15. Fixed costs: approximate amounts, direct payments, the standard split and finishing the shopping

## Context

0.17.0 closes gaps between the concept and the app. Four of them needed a decision where the concept says nothing.

## Decisions

**Standard split.** One row per household in `household_split_default`: equal (no row) or whole percentages that add up to 100. Any member may change it. An expense is already open to every member, and the history names who changed the default. A percent default that no longer fits the active members is not used. The form starts equal and says so, and the saved row stays, so the same people bring it back. Existing expenses never change. The MCP tool uses it when it gets no split and names the split it used.

**Finishing the shopping.** The cart is emptied by the expense, in its transaction, never by the click. A refused save and an abandoned form keep the cart. Offline the link is switched off: the form and the save need the server, and an expense entered while changes still wait on the device would not match the cart.

**Approximate amounts.** The waiting due day is derived, not stored: due, no row, entry running. The clock does not book it, and no new push kind exists. While a due day waits, the entry cannot be paused, ended, rescheduled, made exact or given an end date before it, because each of those would change what the waiting day means. The next due days wait behind the oldest one, which is asked first. The page shows one line per entry and counts the rest, so a household that is away for months does not meet a wall of forms. The confirmed amount becomes the next estimate. A second confirmation of a day that has a booking writes nothing. A fixed split cannot be approximate, because typed amounts cannot follow an estimate.

**Direct payments.** One booking per person and due day, paid by that person for that person alone, with `repeat_part` in the booking key. The month view counts it as cost, and the balance does not move, because payer and sharer are the same person. The settle-up shows nothing owed. A direct entry needs an expense with a split, and the first person of it is the stored payer.

## Consequences

Migration 14 adds columns and one table, and widens one unique index. Old entries are neither approximate nor direct, so nothing changes for them. Rent in the month view is counted once either way.
