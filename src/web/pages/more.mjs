// The "more" page: the links to the settings pages, install hints, the
// button that resets what the browser keeps for the app, and the version.
import { t } from '../../i18n/index.mjs';
import { formatDate } from './dates.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { button, card, leader } from './parts.mjs';

/**
 * Every settings page the app will have, in the order of the list. The page
 * shows a link only when the route table holds its path, the way the
 * navigation does, so a page that another part adds later (the export) shows
 * up by itself and nothing links to a page that is not there yet. `label` is
 * an i18n key.
 */
export const SETTINGS = Object.freeze([
  { key: 'profile', href: '/more/profile', label: 'more.link_profile' },
  { key: 'members', href: '/more/members', label: 'more.link_members' },
  { key: 'start', href: '/more/start', label: 'more.link_start' },
  { key: 'export', href: '/more/export', label: 'more.link_export' },
  { key: 'privacy', href: '/more/privacy', label: 'more.link_privacy' },
].map(Object.freeze));

/** The items of SETTINGS whose path is one of `paths`, the GET routes of the table. */
export function settingsFor(paths) {
  const have = new Set(paths);
  return SETTINGS.filter(item => have.has(item.href));
}

let tablePaths;

/**
 * The paths of the GET routes in the route table. It is read when a request
 * asks for it and not when this file loads: the table imports the route
 * files, which import the pages, so a static import here would be a cycle.
 */
export async function routePaths() {
  if (!tablePaths) {
    const { ROUTES } = await import('../routes/index.mjs');
    tablePaths = ROUTES.filter(route => route.method === 'GET').map(route => route.path);
  }
  return tablePaths;
}

const CHEVRON_RIGHT = '<path d="m9 5 7 7-7 7"></path>';

/**
 * The small text at the right of a link: what the page holds right now.
 * `facts` is `{ name, members, startMonth }`; the export says what it gives.
 */
function note(key, { language, timeZone, facts }) {
  switch (key) {
    case 'profile': return facts.name;
    case 'members': return facts.members.join(', ');
    case 'start': return facts.startMonth ? formatDate(new Date(`${facts.startMonth}-15T12:00:00Z`), language, timeZone, 'month') : '';
    case 'export': return t(language, 'more.note_export');
    default: return '';
  }
}

/** One row of the list of links. */
function row(item, context) {
  const value = note(item.key, context);
  return `<a class="menu-row" href="${esc(item.href)}"><span class="menu-label">${esc(t(context.language, item.label))}</span>${value ? `<span class="menu-value">${esc(value)}</span>` : ''}${icon(CHEVRON_RIGHT, 18)}</a>`;
}

/**
 * `paths` are the GET routes of the table (see routePaths), `facts` what the
 * notes beside the links say (see `note`), and `timeZone` the household's.
 */
export function morePage({ member, language, version, nav, paths = [], facts = { name: member.name, members: [], startMonth: null }, timeZone = 'Europe/Zurich' }) {
  const text = key => t(language, key);
  const links = settingsFor(paths).map(item => row(item, { language, timeZone, facts })).join('\n');
  const settings = links ? card({ title: text('more.settings_title'), body: `<nav class="menu" aria-label="${esc(text('more.settings_title'))}">\n${links}\n</nav>` }) : '';
  const install = card({ title: text('install.title'), body: `<p>${esc(text('install.android'))}</p>\n<p>${esc(text('install.ios'))}</p>` });
  const session = card({
    title: text('more.session_title'),
    body: `${button({ label: text('session.reset'), kind: 'secondary', id: 'reset' })}\n<p class="hint">${esc(text('session.reset_hint'))}</p>`,
  });
  const about = card({
    title: text('more.about_title'),
    body: `${leader({ label: text('more.version'), value: `v${version}` })}\n<p class="hint">${esc(text('more.license'))}</p>`,
  });
  return appPage({
    member,
    language,
    version,
    title: text('nav.more'),
    current: 'more',
    exact: true,
    header: { title: text('nav.more') },
    body: `<div class="page-cols">\n<div class="col">\n${settings}${settings ? '\n' : ''}${install}\n</div>\n<div class="col">\n${session}\n${about}\n</div>\n</div>`,
    script: 'more.js',
    nav,
  });
}
