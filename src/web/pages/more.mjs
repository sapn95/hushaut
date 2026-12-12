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
 * an i18n key. `admin: true` marks the page only an administrator of the
 * household gets (the route is flagged the same way, and refuses anybody else).
 */
export const SETTINGS = Object.freeze([
  { key: 'profile', href: '/more/profile', label: 'more.link_profile' },
  { key: 'account', href: '/more/account', label: 'more.link_account' },
  { key: 'members', href: '/more/members', label: 'more.link_members' },
  { key: 'start', href: '/more/start', label: 'more.link_start' },
  { key: 'split', href: '/more/split', label: 'more.link_split' },
  { key: 'notifications', href: '/more/notifications', label: 'more.link_notifications' },
  { key: 'export', href: '/more/export', label: 'more.link_export' },
  { key: 'privacy', href: '/more/privacy', label: 'more.link_privacy' },
  { key: 'admin', href: '/more/admin', label: 'more.link_admin', admin: true },
].map(Object.freeze));

/**
 * The pages that plan ahead: the repeating entries, the year view, the budgets, the shopping list, the chores, the household notes and the month close. They
 * are a card of their own on the More page, and the same rule applies: a link
 * shows only when the route table has the path.
 */
export const PLANNING = Object.freeze([
  { key: 'repeating', href: '/repeating', label: 'more.link_repeating' },
  { key: 'year', href: '/year', label: 'more.link_year' },
  { key: 'budgets', href: '/budgets', label: 'more.link_budgets' },
  { key: 'list', href: '/list', label: 'more.link_list' },
  { key: 'chores', href: '/chores', label: 'more.link_chores' },
  { key: 'notes', href: '/notes', label: 'more.link_notes' },
  { key: 'close', href: '/close', label: 'more.link_close' },
].map(Object.freeze));

/** The items of PLANNING whose path is one of `paths`. */
export const planningFor = paths => PLANNING.filter(item => new Set(paths).has(item.href));

/**
 * The items of SETTINGS whose path is one of `paths`, the GET routes of the
 * table, and that this person may open: the administrators' page only for an
 * administrator.
 */
export function settingsFor(paths, { admin = false } = {}) {
  const have = new Set(paths);
  return SETTINGS.filter(item => have.has(item.href) && (!item.admin || admin));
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
    // The household pages only: the pages that belong to no household (the
    // switch and the start of a household) are not settings of one.
    tablePaths = ROUTES.filter(route => route.method === 'GET' && route.scope !== 'person').map(route => route.path);
  }
  return tablePaths;
}

const CHEVRON_RIGHT = '<path d="m9 5 7 7-7 7"></path>';

/**
 * The small text at the right of a link: what the page holds right now.
 * `facts` is `{ name, members, startMonth, openMonth, splitMode, accountSet }`; the export says what it gives, the month close the open month.
 */
function note(key, { language, timeZone, facts }) {
  switch (key) {
    case 'profile': return facts.name;
    // Whether there is one, never what it is.
    case 'account': return facts.accountSet ? t(language, 'more.note_account_set') : '';
    case 'members': return facts.members.join(', ');
    case 'start': return facts.startMonth ? formatDate(new Date(`${facts.startMonth}-15T12:00:00Z`), language, timeZone, 'month') : '';
    case 'split': return t(language, facts.splitMode === 'percent' ? 'more.note_split_percent' : 'more.note_split_equal');
    case 'export': return t(language, 'more.note_export');
    case 'close': return facts.openMonth ? formatDate(new Date(`${facts.openMonth}-15T12:00:00Z`), language, timeZone, 'month') : '';
    default: return '';
  }
}

/** One row of the list of links. */
function row(item, context) {
  const value = note(item.key, context);
  return `<a class="menu-row" href="${esc(context.base + item.href)}"><span class="menu-label">${esc(t(context.language, item.label))}</span>${value ? `<span class="menu-value">${esc(value)}</span>` : ''}${icon(CHEVRON_RIGHT, 18)}</a>`;
}

/**
 * `paths` are the GET routes of the table (see routePaths), `facts` what the
 * notes beside the links say (see `note`), and `timeZone` the household's.
 */
export function morePage({ member, language, version, nav, paths = [], facts = { name: member.name, members: [], startMonth: null }, timeZone = 'Europe/Zurich', signOut = false }) {
  const text = key => t(language, key);
  const { base = '', household, memberships = [] } = nav;
  const links = settingsFor(paths, { admin: member.role === 'admin' }).map(item => row(item, { language, timeZone, facts, base })).join('\n');
  // The way to another household, for somebody who has more than one. One
  // household has nothing to switch to.
  const switchRow = household && memberships.length > 1
    ? `<a class="menu-row" href="/switch"><span class="menu-label">${esc(text('more.household'))}</span><span class="menu-value">${esc(household.name)}</span>${icon(CHEVRON_RIGHT, 18)}</a>\n`
    : '';
  const settings = links || switchRow ? card({ title: text('more.settings_title'), body: `<nav class="menu" aria-label="${esc(text('more.settings_title'))}">\n${switchRow}${links}\n</nav>` }) : '';
  const planning = planningFor(paths).map(item => row(item, { language, timeZone, facts, base })).join('\n');
  const planningCard = planning ? `${card({ title: text('more.planning_title'), body: `<nav class="menu" aria-label="${esc(text('more.planning_title'))}">\n${planning}\n</nav>` })}\n` : '';
  // The statement has no place in the phone bar (the rail has it), so a phone finds it first on this page. The card is hidden from the rail on.
  const settleRow = new Set(paths).has('/settle')
    ? `${card({ className: 'phone-only', body: `<nav class="menu" aria-label="${esc(text('nav.settle'))}">\n${row({ key: 'settle', href: '/settle', label: 'nav.settle' }, { language, timeZone, facts, base })}\n</nav>` })}\n`
    : '';
  const install = card({ title: text('install.title'), body: `<p>${esc(text('install.android'))}</p>\n<p>${esc(text('install.ios'))}</p>` });
  // Cloudflare Access ends the session at this path, on its own edge: the app
  // has no route there. Without Access (AUTH_MODE=none) there is no session to end.
  const signOutBlock = signOut
    ? `\n${button({ label: text('more.signout'), kind: 'secondary', href: '/cdn-cgi/access/logout' })}\n<p class="hint">${esc(text('more.signout_hint'))}</p>`
    : '';
  const session = card({
    title: text('more.session_title'),
    body: `${button({ label: text('session.reset'), kind: 'secondary', id: 'reset' })}\n<p class="hint">${esc(text('session.reset_hint'))}</p>${signOutBlock}`,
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
    body: `<div class="page-cols">\n<div class="col">\n${settleRow}${planningCard}${settings}${settings ? '\n' : ''}${install}\n</div>\n<div class="col">\n${session}\n${about}\n</div>\n</div>`,
    script: 'more.js',
    nav,
  });
}
