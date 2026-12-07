// Which household an address lands in when the path names none: the one it
// has, or the one the hint cookie names when it has several. The cookie is
// only a hint. A value that names a household the address has no membership
// in is ignored, so it can never open a door.

/** The name of the hint cookie. It holds a household id and nothing else. */
export const HINT_COOKIE = 'hushaut_h';

/** The household id the request's Cookie header hints at, or null. */
export function hintFrom(header) {
  for (const part of String(header ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === HINT_COOKIE && /^[1-9][0-9]{0,14}$/.test(value.join('='))) return Number(value.join('='));
  }
  return null;
}

/**
 * The household to go to: the only one, or the hinted one among several, or
 * null when the person has to choose (or has none).
 * `memberships` is what `access.memberships(email)` returns.
 */
export function chosen(memberships, hint) {
  if (memberships.length === 1) return memberships[0].household;
  const hinted = memberships.find(m => m.household === hint);
  return hinted ? hinted.household : null;
}

/**
 * The path of the page a person without a household in the path goes to:
 * their household's overview, the choice between several, or, for a founder
 * with nothing yet, the form that starts one.
 */
export function landing({ memberships, hint, founder }) {
  const id = chosen(memberships, hint);
  if (id !== null) return `/h/${id}/`;
  return memberships.length === 0 && founder ? '/welcome' : '/switch';
}
