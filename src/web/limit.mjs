// A light limit on how often one person may open a page that holds a secret:
// a few requests in a sliding minute, counted in memory per set of stores and
// per member. It is not a defence against a determined caller, who is signed
// in anyway; it keeps a loop or a stuck tab from asking for the same page over
// and over. A restart forgets the counts, which is fine for that.

/** How many pages a person may open in `WINDOW_MS`. */
export const BILL_LIMIT = 20;
export const WINDOW_MS = 60_000;

// One table per owner (the stores of a household), so that a test app starts with an empty one.
const seen = new WeakMap();

/** Counts a request of `key` at `now` (a Date) and says whether it is allowed. The table forgets the people who asked no more than `WINDOW_MS` ago. */
export function allowed(owner, key, now, limit = BILL_LIMIT) {
  if (!seen.has(owner)) seen.set(owner, new Map());
  const table = seen.get(owner);
  for (const [other, times] of table) {
    const recent = times.filter(at => now.getTime() - at < WINDOW_MS);
    if (recent.length === 0) table.delete(other);
    else table.set(other, recent);
  }
  const times = table.get(key) ?? [];
  if (times.length >= limit) return false;
  table.set(key, [...times, now.getTime()]);
  return true;
}
