// The overview: the first page of the app. In 0.2.0 this is the greeting
// receipt of today; the balance and the month come with the expenses.
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { card, receipt } from './parts.mjs';
import { formatDate } from './dates.mjs';

/** The overview page. `nav` is what the dispatcher gives every handler. */
export function overviewPage({ member, language, version, timeZone, now, nav }) {
  const text = key => t(language, key);
  const greeting = receipt({
    label: text('home.receipt'),
    meta: formatDate(now, language, timeZone, 'monthShort'),
    body: `<h2 class="hello">${esc(t(language, 'home.hello', { name: member.name }))}</h2>\n<p>${esc(text('home.skeleton'))}</p>`,
  });
  const next = card({ title: text('home.next_title'), body: `<p>${esc(text('home.next'))}</p>` });
  return appPage({
    member,
    language,
    version,
    title: 'hushaut',
    current: 'overview',
    exact: true,
    header: { title: 'hushaut', date: formatDate(now, language, timeZone, 'header') },
    body: `<div class="page-grid">\n<div class="col">\n${greeting}\n</div>\n<div class="col">\n${next}\n</div>\n</div>`,
    nav,
  });
}
