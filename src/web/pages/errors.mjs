// The pages for a request that did not work out, and the one the service
// worker shows when there is no network. They are in the bare document: they
// may be shown to somebody the app does not know, so they carry nothing
// personal, no address and no token.
import { t } from '../../i18n/index.mjs';
import { appPage, esc, layout } from './layout.mjs';
import { button, card } from './parts.mjs';

/** The kinds of error page: the text keys, and whether a way back is offered. */
const KINDS = {
  forbidden: { home: false },
  // A signed-in member who opened a page for administrators: the way back is the More page.
  admin_only: { home: true, to: '/more' },
  not_found: { home: true },
  method: { home: true },
  bad_request: { home: true },
  server: { home: true },
};

/**
 * An error page of `kind` (forbidden, not_found, method, bad_request or
 * server) in `language`. A member who is known (`member` and the `nav` the
 * dispatcher hands to handlers) gets it inside the app frame, so that a
 * mistyped address leaves the navigation at hand. Anybody else, and always the
 * 403, gets the bare page, which carries nothing personal.
 */
export function errorPage({ language, version, kind, member, nav }) {
  const { home, to = '/' } = KINDS[kind];
  // Inside a household the way back is that household's overview, not the
  // root, which would only choose one again.
  const base = member && nav ? nav.base ?? '' : '';
  const body = `<p>${esc(t(language, `page.${kind}_text`))}</p>${home ? `\n${button({ label: t(language, to === '/' ? 'page.home' : 'page.back_more'), kind: 'secondary', href: `${base}${to}` })}` : ''}`;
  const title = t(language, `page.${kind}_title`);
  if (member && nav && kind !== 'forbidden') {
    return appPage({
      member,
      language,
      version,
      title,
      header: { title },
      // The card spaces its direct children, so the kind marks the text and no wrapper stands between.
      body: card({ body: body.replace('<p>', `<p data-error="${kind}">`) }),
      nav,
    });
  }
  return layout({
    language,
    title,
    version,
    body: `<header class="top brand"><div class="heading"><h1>hushaut</h1></div></header>\n<main id="main" data-error="${kind}">\n${card({ title, body })}\n</main>`,
    script: null,
  });
}

/**
 * What the service worker shows when a page cannot be fetched. It holds
 * nothing personal, so the worker may keep it; the stylesheet is the one it
 * keeps along with it.
 */
export function offlinePage(version, language) {
  const text = key => esc(t(language, key));
  const body = `<header class="top brand"><div class="heading"><h1>hushaut</h1></div></header>
<main id="main">
<section class="card">
<h2 class="card-title">${text('offline.title')}</h2>
<p>${text('offline.text')}</p>
<p><a href="/">${text('offline.retry')}</a></p>
<ul class="offline-lists" id="offline-lists" hidden data-label="${text('offline.list')}" data-label-many="${text('offline.list_many')}"></ul>
</section>
</main>`;
  return layout({ language, title: t(language, 'offline.title'), version, body, script: 'offline.js' });
}
