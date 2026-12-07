// The subscription page: where a member makes, renews and turns off their own
// calendar link. The link is shown once, in the answer to the call that makes
// it. The page never holds it: the server keeps only a hash and cannot show it
// again, so a member who lost it makes a new one.
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { bannerSlot, button, card, field } from './parts.mjs';
import { formatDate } from './dates.mjs';

/** The texts the script shows, as data attributes of the box. */
function textAttrs(language) {
  const text = key => t(language, key);
  const pairs = {
    'msg-network': text('form.network'),
    'msg-timeout': text('form.timeout'),
    'msg-server': text('form.server'),
    'msg-expired': text('session.expired'),
    'msg-reload': text('session.reload'),
    'msg-copied': text('cal.feed_copied'),
    'msg-confirm-rotate': text('cal.feed_confirm_rotate'),
    'msg-confirm-off': text('cal.feed_confirm_off'),
  };
  return Object.entries(pairs).map(([name, value]) => ` data-${name}="${esc(value)}"`).join('');
}

/** `status` is what `feeds.status` returned: `{ on, created_at }`. */
export function feedPage({ member, language, version, nav, timeZone, status }) {
  const text = key => t(language, key);
  const state = status.on
    ? `<p id="feed-state">${esc(t(language, 'cal.feed_on_since', { date: formatDate(new Date(status.created_at), language, timeZone, 'full') }))}</p>`
    : `<p id="feed-state">${esc(text('cal.feed_none'))}</p>`;
  // The buttons of the other state are there too and hidden, so that the
  // script can switch after a call without building markup.
  const actions = `<div class="btn-row">
${button({ label: text('cal.feed_create'), kind: 'primary', id: 'feed-create', extra: { hidden: status.on } })}
${button({ label: text('cal.feed_rotate'), kind: 'secondary', id: 'feed-rotate', extra: { hidden: !status.on } })}
${button({ label: text('cal.feed_off'), kind: 'danger', id: 'feed-off', extra: { hidden: !status.on } })}
</div>`;
  const result = `<div id="feed-result" hidden>
${field({ id: 'feed_url', label: text('cal.feed_url_label'), value: '', extra: { readonly: true, autocomplete: 'off', spellcheck: 'false' } })}
<p class="hint">${esc(text('cal.feed_shown_once'))}</p>
${button({ label: text('cal.feed_copy'), kind: 'secondary', id: 'feed-copy' })}
<p class="hint" id="feed-copied" role="status" hidden></p>
</div>`;
  const dialog = `<dialog class="dialog" id="confirm-dialog" aria-labelledby="confirm-text">
<div id="confirm-form">
<p class="dialog-title" id="confirm-text"></p>
<div class="dialog-actions">
${button({ label: text('cal.cancel'), kind: 'secondary', id: 'confirm-cancel', extra: { autofocus: true } })}
${button({ label: text('cal.feed_rotate'), kind: 'danger-fill', id: 'confirm-yes' })}
</div>
</div>
</dialog>`;
  const body = `<div class="page-grid">
<div class="col">
${card({ title: text('cal.feed_title'), body: `<p>${esc(text('cal.feed_intro'))}</p>\n<p>${esc(text('cal.feed_warn_public'))}</p>\n<p class="hint">${esc(text('cal.feed_refresh'))}</p>` })}
</div>
<div class="col">
<section class="card" id="feed-box"${textAttrs(language)}>
${state}
${bannerSlot()}
${actions}
${result}
</section>
<p class="hint">${esc(text('cal.feed_test'))} <a href="/cal/test.ics">/cal/test.ics</a></p>
</div>
</div>
${dialog}`;
  return appPage({
    member,
    language,
    version,
    title: text('cal.feed_title'),
    current: 'calendar',
    exact: false,
    header: { title: text('cal.feed_title'), back: '/calendar' },
    body,
    script: 'calendar-feed.js',
    nav,
  });
}
