// The two documents every page is built on. Server-rendered, no framework.
// Every value that came from a person goes through `esc`; the only scripts
// are the module files in public/, which the Content-Security-Policy in
// server.mjs pins (no inline script, no inline style, so nothing here may
// carry either).
import { t } from '../../i18n/index.mjs';

/** Escapes text for HTML element content and attribute values. */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** The path every static file of this release is served under. Page scripts import their helpers with relative paths, which then carry it by themselves. */
export const staticBase = version => `/static/${encodeURIComponent(version)}/`;

/**
 * The bare document: the welcome and switch pages, the offline page and the
 * error pages. `script` is a file name of public/, or a list of them. `prefix`
 * is the household prefix (`/h/2`), written on the body for the scripts
 * (`data-base`, see public/lib/api.js); a page that belongs to no household
 * has none.
 */
export function layout({ language, title, version, body, script, bodyClass = 'bare', prefix = '' }) {
  const base = staticBase(version);
  const scripts = [script ?? []].flat().map(name => `<script type="module" src="${base}${esc(name)}"></script>`).join('\n');
  return `<!doctype html>
<html lang="${esc(language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f3f1ec" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0d1424" media="(prefers-color-scheme: dark)">
<title>${esc(title)}</title>
<link rel="icon" href="${base}icons/icon-48.png" type="image/png" sizes="48x48">
<link rel="icon" href="${base}icon.svg" type="image/svg+xml" sizes="any">
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="${base}icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="hushaut">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="preload" href="${base}fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${base}app.css">
</head>
<body class="${esc(bodyClass)}" data-base="${esc(prefix)}">
${body}
${scripts}
</body>
</html>`;
}

const CHEVRON_LEFT = '<path d="m15 5-7 7 7 7"></path>';

/** An icon: decorative, so a screen reader skips it. */
export const icon = (inner, size = 22) => `<svg class="icon" aria-hidden="true" focusable="false" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;

/** One entry of the navigation. */
function navItem(item, { language, current, exact, base }) {
  const label = esc(t(language, item.label));
  const here = item.key === current ? ` aria-current="${exact ? 'page' : 'true'}"` : '';
  return `<a class="nav-item${item.primary ? ' nav-new' : ''}" data-nav="${esc(item.key)}" href="${esc(base + item.href)}"${here} title="${label}">${icon(item.icon, item.primary ? 24 : 22)}<span class="nav-label">${label}</span></a>`;
}

/** The avatar: a link to the profile when the app has that page, else a plain mark. */
function avatar({ member, language, profile, className }) {
  const values = { name: member.name, short: member.short };
  if (profile) return `<a class="avatar ${className}" href="${esc(profile)}" aria-label="${esc(t(language, 'frame.profile', values))}">${esc(member.short)}</a>`;
  return `<span class="avatar ${className}" role="img" aria-label="${esc(t(language, 'frame.avatar', values))}">${esc(member.short)}</span>`;
}

/**
 * The household's name under the person in the rail, as a link to the switch
 * page. Only a person with more than one household gets it: for one household
 * the switch page has nothing to offer.
 */
function railHousehold({ household, language, switchable }) {
  if (!household || !switchable) return '';
  // The class of the person's own row: it is hidden on a phone and laid out on
  // a wide screen already, and the stylesheet needs no second rule for this.
  return `<a class="rail-user" href="/switch" title="${esc(t(language, 'more.switch'))}"><span class="rail-name">${esc(household.name)}</span></a>`;
}

/**
 * The household's name in the header, for a person who has more than one. The
 * rail shows it from 64rem on; below that the header is the only place, so a
 * phone never leaves one in doubt which household a booking goes into. A link
 * to the switch page, like the name in the rail.
 */
function headerHousehold({ household, language, switchable }) {
  if (!household || !switchable) return '';
  return `\n    <a class="top-household" href="/switch" title="${esc(t(language, 'more.switch'))}">${esc(household.name)}</a>`;
}

/** The person at the foot of the rail on a wide screen: their mark and name, a link to the profile when the app has that page. */
function railUser({ member, language, profile }) {
  const values = { name: member.name, short: member.short };
  const name = `<span class="rail-name">${esc(member.name)}</span>`;
  if (profile) return `<a class="rail-user" href="${esc(profile)}" aria-label="${esc(t(language, 'frame.profile', values))}"><span class="avatar" aria-hidden="true">${esc(member.short)}</span>${name}</a>`;
  return `<div class="rail-user"><span class="avatar" role="img" aria-label="${esc(t(language, 'frame.avatar', values))}">${esc(member.short)}</span>${name}</div>`;
}

/**
 * The app frame: skip link, navigation (a bottom bar on a phone, a rail from
 * 48rem), header and `<main id="main">`.
 *
 * - `member`: `{ name, short }`, the person looking.
 * - `title`: the title of the document, without the app's name.
 * - `current`: the key of the navigation item this page belongs to, `exact`
 *   when the page is that item's own page (aria-current="page"), not one
 *   below it (aria-current="true").
 * - `header`: `{ title, date }` for a page of a section (with the avatar), or
 *   `{ title, back }` for a page below one, `back` being the path of the
 *   page to go back to.
 * - `body`: the HTML of the page, built from `esc` and the parts.
 * - `script`: a file name of public/ for this page, if it has a script.
 * - `nav`: what `navFor` made from the route table. The dispatcher hands it
 *   to every handler.
 *   The dispatcher also puts the household on it: `base` (the prefix, `/h/2`,
 *   which every path this function writes gets: the navigation, the profile,
 *   the way back, so `header.back` is written without it), `household`, and
 *   `memberships`, for the name under the person in the rail of somebody who
 *   has more than one household.
 */
export function appPage({ member, language, version, title, current, exact = false, header, body, script, nav }) {
  if (!nav || !Array.isArray(nav.items)) throw new TypeError('appPage needs the nav the dispatcher passes to a handler');
  const { base = '', household, memberships = [] } = nav;
  const profile = nav.profile ? `${base}/more/profile` : null;
  const items = nav.items.map(item => navItem(item, { language, current, exact, base })).join('\n');
  const chip = headerHousehold({ household, language, switchable: memberships.length > 1 });
  const top = header.back === undefined
    ? `<header class="top">
  <div class="heading">
    <h1>${esc(header.title)}</h1>${header.date ? `\n    <span class="date">${esc(header.date)}</span>` : ''}${chip}
  </div>
  ${avatar({ member, language, profile, className: 'top-avatar' })}
</header>`
    : `<header class="top top-below">
  <a class="back" href="${esc(header.back.startsWith('/h/') ? header.back : base + header.back)}" aria-label="${esc(t(language, 'frame.back'))}">${icon(CHEVRON_LEFT)}</a>
  <div class="heading">
    <h1>${esc(header.title)}</h1>${chip}
  </div>
</header>`;
  const html = `<a class="skip" href="#main">${esc(t(language, 'frame.skip'))}</a>
<div class="app">
<div class="rail">
<nav class="nav" aria-label="${esc(t(language, 'frame.nav'))}">
${items}
</nav>
${railUser({ member, language, profile })}
${railHousehold({ household, language, switchable: memberships.length > 1 })}
</div>
<div class="frame">
${top}
<main id="main" tabindex="-1">
${body}
</main>
</div>
</div>`;
  return layout({
    language,
    title: title === 'hushaut' ? title : `${title} · hushaut`,
    version,
    body: html,
    script: ['frame.js', script ?? []].flat(),
    bodyClass: 'app-body',
    prefix: base,
  });
}
