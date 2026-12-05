// HTML for the pages. Server-rendered, no framework. Every value that came
// from a person goes through `esc`; the only scripts are the module files in
// public/, which the Content-Security-Policy in server.mjs pins (no inline
// script, no inline style, so nothing here may carry either).
import { t } from '../i18n/index.mjs';

/** Escapes text for HTML element content and attribute values. */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** The locale each UI language is formatted in. */
const LOCALES = { de: 'de-CH', en: 'en-GB' };

/** Formats `date` in the person's language and the household's time zone. */
function format(date, language, timeZone, options) {
  return new Intl.DateTimeFormat(LOCALES[language] ?? LOCALES.de, { timeZone, ...options }).format(date);
}

/** The frame every page shares. */
export function layout({ language, title, version, body, script }) {
  const v = encodeURIComponent(version);
  return `<!doctype html>
<html lang="${esc(language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f3f1ec" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0d1424" media="(prefers-color-scheme: dark)">
<title>${esc(title)}</title>
<link rel="icon" href="/static/icon.svg?v=${v}" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="/static/icons/apple-touch-icon.png?v=${v}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="hushaut">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="preload" href="/static/fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/app.css?v=${v}">
</head>
<body>
${body}
${script ? `<script type="module" src="/static/${esc(script)}?v=${v}"></script>` : ''}
</body>
</html>`;
}

/**
 * The home page of a signed-in member: the header of the overview, and one
 * till receipt, pinned with an amber magnet dot, that greets by name.
 * Nothing links to a page that does not exist yet.
 */
export function homePage({ member, version, timeZone, now }) {
  const { language, name, short } = member;
  const lang = text => esc(t(language, text));
  const body = `<header class="top">
  <div class="heading">
    <h1>hushaut</h1>
    <span class="date">${esc(format(now, language, timeZone, { weekday: 'long', day: 'numeric', month: 'long' }))}</span>
  </div>
  <span class="avatar" role="img" aria-label="${esc(t(language, 'home.avatar', { name, short }))}">${esc(short)}</span>
</header>
<main>
  <section class="receipt" aria-label="${lang('home.receipt')}">
    <span class="pin" aria-hidden="true"></span>
    <div class="paper">
      <div class="receipt-head"><span>${lang('home.receipt')}</span><span>${esc(format(now, language, timeZone, { month: 'short', year: 'numeric' }))}</span></div>
      <h2 class="hello">${esc(t(language, 'home.hello', { name }))}</h2>
      <p>${lang('home.skeleton')}</p>
      <div class="rule" aria-hidden="true"></div>
      <div class="leader"><span>${lang('home.version')}</span><span class="dots" aria-hidden="true"></span><span class="mono">v${esc(version)}</span></div>
    </div>
    <div class="edge" aria-hidden="true"></div>
  </section>
  <section class="install">
    <h2>${lang('install.title')}</h2>
    <p>${lang('install.android')}</p>
    <p>${lang('install.ios')}</p>
  </section>
  <section class="session">
    <button type="button" id="reset" class="secondary">${lang('session.reset')}</button>
    <p class="hint">${lang('session.reset_hint')}</p>
  </section>
</main>`;
  return layout({ language, title: 'hushaut', version, body, script: 'home.js' });
}

/** The form a person fills in once, on first sign-in, to become a member. */
export function welcomePage({ language, version }) {
  const lang = key => esc(t(language, key));
  const body = `<header class="top">
  <div class="heading"><h1>hushaut</h1></div>
</header>
<main>
  <section class="card">
    <h2>${lang('welcome.title')}</h2>
    <p>${lang('welcome.intro')}</p>
    <form id="welcome" data-expired="${lang('session.expired')}" data-reload="${lang('session.reload')}" data-network="${lang('welcome.network')}">
      <label for="name">${lang('welcome.name')}</label>
      <input id="name" name="name" type="text" maxlength="40" required autocomplete="name">
      <label for="short">${lang('welcome.short')}</label>
      <input id="short" name="short" type="text" minlength="2" maxlength="3" required autocapitalize="characters" autocomplete="off" aria-describedby="short-hint">
      <p id="short-hint" class="hint">${lang('welcome.short_hint')}</p>
      <label for="language">${lang('welcome.language')}</label>
      <select id="language" name="language">
        <option value="de"${language === 'de' ? ' selected' : ''}>Deutsch</option>
        <option value="en"${language === 'en' ? ' selected' : ''}>English</option>
      </select>
      <p id="status" class="status" role="alert"></p>
      <button type="submit">${lang('welcome.submit')}</button>
    </form>
  </section>
</main>`;
  return layout({ language, title: t(language, 'welcome.title'), version, body, script: 'welcome.js' });
}

/**
 * The web app manifest. Behind Access like every page, which is why the layout
 * links it with its cookie. Both colours are the light paper; once a page has
 * loaded, the layout's theme-color tags colour the status bar for either scheme.
 */
export function manifest(version) {
  const icon = (name, size, purpose) => ({ src: `/static/icons/${name}?v=${encodeURIComponent(version)}`, sizes: `${size}x${size}`, type: 'image/png', purpose });
  return {
    id: '/',
    name: 'hushaut',
    short_name: 'hushaut',
    description: 'A small household app for two.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f3f1ec',
    theme_color: '#f3f1ec',
    icons: [icon('icon-192.png', 192, 'any'), icon('icon-512.png', 512, 'any'), icon('icon-maskable-512.png', 512, 'maskable')],
  };
}

/**
 * What the service worker shows when a page cannot be fetched. It holds
 * nothing personal, so the worker may keep it; the stylesheet is the one it
 * keeps along with it.
 */
export function offlinePage(version, language) {
  const lang = key => esc(t(language, key));
  const body = `<header class="top"><div class="heading"><h1>hushaut</h1></div></header>
<main>
  <section class="card">
    <h2>${lang('offline.title')}</h2>
    <p>${lang('offline.text')}</p>
    <p><a href="/">${lang('offline.retry')}</a></p>
  </section>
</main>`;
  return layout({ language, title: t(language, 'offline.title'), version, body, script: null });
}
