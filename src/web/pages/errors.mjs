// The pages for a request that did not work out, and the one the service
// worker shows when there is no network. They are in the bare document: they
// may be shown to somebody the app does not know, so they carry nothing
// personal, no address and no token.
import { t } from '../../i18n/index.mjs';
import { esc, layout } from './layout.mjs';
import { button, card } from './parts.mjs';

/** The kinds of error page: the text keys, and whether a way back is offered. */
const KINDS = {
  forbidden: { home: false },
  not_found: { home: true },
  method: { home: true },
  bad_request: { home: true },
  server: { home: true },
};

/** An error page of `kind` (forbidden, not_found, method, bad_request or server) in `language`. */
export function errorPage({ language, version, kind }) {
  const { home } = KINDS[kind];
  const body = `<p>${esc(t(language, `page.${kind}_text`))}</p>${home ? `\n${button({ label: t(language, 'page.home'), kind: 'secondary', href: '/' })}` : ''}`;
  const title = t(language, `page.${kind}_title`);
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
</section>
</main>`;
  return layout({ language, title: t(language, 'offline.title'), version, body, script: null });
}
