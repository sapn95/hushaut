// The way in for an address that is on the allow list and has no member yet:
// the form, and the call that makes the member.
import { json, page, redirect } from '../answers.mjs';
import { welcomePage } from '../pages/welcome.mjs';
import { validateMember } from '../../store/members.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/welcome',
    member: false,
    handler: ({ member, language, version }) => (member ? redirect('/') : page(welcomePage({ language, version }))),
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
      return json(201, { name: created.name, short: created.short, language: created.language });
    },
  },
];
