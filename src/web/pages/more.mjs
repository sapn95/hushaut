// The "more" page: install hints, the button that resets what the browser
// keeps for the app, and the version. The links to the other settings pages
// are added by the features that own them.
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { button, card, leader } from './parts.mjs';

export function morePage({ member, language, version, nav }) {
  const text = key => t(language, key);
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
    body: `<div class="page-cols">\n<div class="col">\n${install}\n</div>\n<div class="col">\n${session}\n${about}\n</div>\n</div>`,
    script: 'more.js',
    nav,
  });
}
