// Which writes tell somebody, and what. The dispatcher hands every answered
// write to `triggerOf`; a write that tells nobody returns null. It is read off
// the route and the answer, so the routes and stores stay as they were, and it
// runs only after the handler has returned: a refused or failed write has no
// answer to read.
//
// A spec is `{ kind, household, actor, name, entity, audience, ... }`:
// `actor` is the member who did it and never hears about it, `audience` the
// members it concerns (null for everybody in the household).

/** The routes of the shopping list that change it. */
const LIST_WRITES = new Set([
  'POST /api/list', 'POST /api/list/clear-done', 'PUT /api/list/:id', 'POST /api/list/:id/check',
  'POST /api/list/:id/uncheck', 'POST /api/list/:id/remove', 'POST /api/list/:id/restore',
]);

/**
 * The spec for a write, or null. `route` is `METHOD pattern`, `answer` the
 * dispatcher's answer (`{ kind, status, value }`), `member` and `household` the
 * ones from the request.
 */
export function triggerOf({ method, pattern, answer, member, household }) {
  if (answer?.kind !== 'json' || !(answer.status === 200 || answer.status === 201)) return null;
  const route = `${method} ${pattern}`;
  const base = { household: household.id, actor: member.id, name: member.name };
  const { value } = answer;
  if (route === 'POST /api/expenses') {
    // 200 is a repeated request that found its booking already made: nothing new happened.
    if (answer.status !== 201 || !value || !Number.isSafeInteger(value.id)) return null;
    const shares = new Map((value.shares ?? []).map(share => [share.member, share.amount]));
    // The people the expense concerns: whoever has a share, and whoever paid.
    const audience = [...new Set([...shares.keys(), value.paid_by])].filter(Number.isSafeInteger);
    return { ...base, kind: 'expense', entity: value.id, purpose: String(value.purpose ?? ''), shares, audience };
  }
  if (route === 'POST /api/settlements') {
    if (answer.status !== 201 || !value || !Number.isSafeInteger(value.id) || !Number.isSafeInteger(value.amount)) return null;
    // A payment is between two people; a third one has nothing to do with it and would learn an amount that is not theirs.
    return { ...base, kind: 'settlement', entity: value.id, amount: value.amount, audience: [value.from_member, value.to_member] };
  }
  if (LIST_WRITES.has(route)) return { ...base, kind: 'list', audience: null };
  return null;
}
