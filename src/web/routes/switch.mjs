// The two pages that belong to no household: the root, which sends a person to
// theirs, and the list of households of one address.
import { landing } from '../choice.mjs';
import { page, redirect } from '../answers.mjs';
import { switchPage } from '../pages/switch.mjs';

export const routes = [
  {
    // An old bookmark of a household page (/expenses) and the installed app's
    // start_url end up here or in the redirect of the dispatcher, which asks
    // the same question: where does this address belong?
    method: 'GET',
    path: '/',
    scope: 'person',
    handler: ctx => redirect(landing(ctx)),
  },
  {
    method: 'GET',
    path: '/switch',
    scope: 'person',
    handler: ({ language, version, memberships, founder, hint }) => page(switchPage({ language, version, memberships, founder, hint })),
  },
];
