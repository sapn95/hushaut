// The way in for an address that is on the allow list and has no member yet:
// the page that asks who you are, the call that makes a new member, and the
// call that binds this address to a member who has no sign-in yet.
import { json, page, redirect } from '../answers.mjs';
import { welcomePage } from '../pages/welcome.mjs';
import { validateMember } from '../../store/members.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/welcome',
    member: false,
    handler: ({ member, language, version, stores }) => {
      if (member) return redirect('/');
      const active = stores.members.list().filter(m => m.active);
      // Only a person without a sign-in can be claimed. The short codes of
      // all of them stay in use, for the proposal on the "I am new" form.
      const members = active.filter(m => m.addresses === 0).map(({ id, name, short }) => ({ id, name, short }));
      return page(welcomePage({ language, version, members, taken: active.map(m => m.short) }));
    },
  },
  {
    // The signed-in address becomes a member. A taken short code or an
    // address that has a member throws the store's ConflictError, which the
    // dispatcher answers with 409.
    method: 'POST',
    path: '/api/members',
    member: false,
    handler: ({ email, body, stores, now, t }) => {
      const checked = validateMember(body);
      if (!checked.ok) return json(400, { error: t(checked.error), field: checked.field });
      const created = stores.members.create({ email, ...checked.value }, now);
      return json(201, { id: created.id, name: created.name, short: created.short, language: created.language });
    },
  },
  {
    // The signed-in address becomes the sign-in of a member who has none:
    // "I am Mara". The member is the actor of their own claim, as with
    // the sign-up. `get` answers 404 for an id that does not exist, which
    // must happen before the store writes, because a write needs an actor
    // that exists.
    method: 'POST',
    path: '/api/members/claim',
    member: false,
    handler: ({ email, body, stores, now }) => {
      const target = stores.members.get(body.member);
      const claimed = stores.members.claim(target.id, email, { by: target.id, now });
      return json(200, { name: claimed.name, short: claimed.short });
    },
  },
];
