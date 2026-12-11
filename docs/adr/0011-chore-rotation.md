# 11. Chores, the rotation, waste days and household notes

## Context

0.13.0 adds chores that go round the household, the days waste is collected,
and one page of notes that every member can edit. The first needs a rule for
who has a chore in a week, and what happens to that rule when a person leaves.
The second needs a place to store the days: the calendar's events or a model
of its own.

## Decision

**Who has a chore is computed, never stored per week.** A chore has rotation
rows `chore_member(position, from_week, to_week)`: the people in a fixed order,
valid from one Monday up to (not including) another. A week is its Monday as
`YYYY-MM-DD`, in the household's time zone (`weekStart`, `localDate` of
`src/cal`). The people in the ring in a week are the rows whose range holds it.
The first week goes to the first person in position order. Every later week
goes to the person who comes after the previous holder in position order,
among those in the ring that week (`holdersBetween` in `src/store/chores.mjs`).
Without a change this is `n mod length`. With a change nobody is skipped and
nobody has it twice in a row, which `n mod length` of the current ring cannot
promise.

**A change takes effect from next week.** Renaming is at once. A new order, a
person added and a person removed close the open rows at the next Monday and
open new ones from there. The week that has begun and every week before it are
never worked out again, so the past does not shift.

**A person who leaves the household leaves the rotation from the next
week.** `members.setActive(id, { active: false })` closes that person's rows at
the next Monday, in all chores. A person is also left out by their dates: they
are in a week only if `moved_in <= Monday <= moved_out`, the last day counting
as inside. A person who has left keeps their place for the "next after" lookup,
so the person who followed them comes next. Switching a person on again does
not put them back: that is a choice for the form. A person in a rotation or a
week row cannot be removed from the household; they are part of the history.
Editing `moved_out` for a past date changes the weeks after it. That is a
known limit: the dates are the household's own facts, and the rotation follows
them.

**The week has one stored row only when somebody does something.**
`chore_week(chore, week)` holds who ticked it and when, a hand-over for that
week only, or a skip (nobody has it, the rotation does not shift). A skipped
week excludes the other two (a SQL CHECK). Every action has its undo and the
row has a `version` that the write quotes. A tick is for a week that has begun,
a hand-over and a skip up to eight weeks ahead. A paused chore refuses them.

**Waste days are a table of their own, not calendar events.** The event model
repeats weekly, monthly or yearly, never every n weeks, and a kind needs a name
in two languages, which an event title cannot have. `waste` holds a kind from a
fixed list (general, paper, cardboard, organic, glass and metal, other with a
free label), a day, and optionally a rhythm in weeks and a last day. The
calendar page and the feed draw them beside the events: the page as marks with
a count in the household colour pair, the feed as all-day entries with the kind
as title. A window of the arithmetic is at most 400 days.

**Household notes are one text per household, versioned.** Plain text, 4000
characters, no markup, no link. The page writes it escaped. A stale save is a
409 and the page offers the stored text. The history row holds the version and
the length, never the text, because the text may be a Wi-Fi password. The
text is in the JSON export, which is the person's own copy, and in no log line
and no feed.

## Consequences

- No row per chore and week for the plan: the plan cannot go stale, and the
  calendar and the feed can ask for a year of weeks in one walk.
- A retroactive edit of a person's move-out date moves past weeks. The ADR is
  the place that says so.
- Calendar clients get the chores of the person whose feed it is, as all-day
  weeks from the Monday, with a short title. No notes, no names, no amounts.
- Migration 11 adds `chore`, `chore_member`, `chore_week`, `waste` and
  `household_note` with the cross-household triggers of the other tables.
