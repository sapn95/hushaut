// The pages that belong to no household: the root, which sends a person to
// theirs, and the list of households of one address (as a page and as JSON).
import { landing } from '../choice.mjs';
import { json, page, redirect } from '../answers.mjs';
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
  {
    // The same list the page shows, for a client that is not a browser (the
    // MCP server). Ids, the household's name and the person's own role: no
    // address, as on the page.
    method: 'GET',
    path: '/api/households',
    scope: 'person',
    handler: ({ memberships }) => json(200, { households: memberships.map(m => ({ id: m.household, name: m.name, member: m.member, role: m.role })) }),
  },
];
