// How a household starts: the form, and the call behind it. Only an address
// that is in ALLOWED_EMAILS (a founder) gets either; the dispatcher refuses
// everybody else before the handler runs. Everybody else joins a household
// by being invited (an administrator's work, see admin.mjs).
import { json, page } from '../answers.mjs';
import { welcomePage } from '../pages/welcome.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/welcome',
    scope: 'person',
    founder: true,
    handler: ({ language, version }) => page(welcomePage({ language, version })),
  },
  {
    // The store checks the names and makes the household, its first member
    // (an administrator) and the sign-in in one transaction. A person may
    // start as many households as they like.
    method: 'POST',
    path: '/api/households',
    scope: 'person',
    founder: true,
    handler: ({ email, body, stores, now }) => {
      const { household, name, short, language } = body;
      const made = stores.access.createHousehold({ email, household, name, short, language }, now);
      return json(201, { household: made.household });
    },
  },
];
