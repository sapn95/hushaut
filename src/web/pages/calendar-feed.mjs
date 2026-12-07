// The subscription page: where a member makes, renews and turns off their own
// calendar link and adds it to a calendar app in one tap. The link is shown
// once, in the answer to the call that makes it. The page never holds it: the
// server keeps only a hash and cannot show it again, so a member who lost it
// makes a new one. The one-tap addresses are built in the browser from that
// answer (public/lib/subscribe.js), so none of them is in this markup.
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

/** The ways to add the calendar: id of the button, its two texts. The script sets each address when the link is at hand. */
const WAYS = [
  { id: 'sub-google', name: 'cal.feed_add_google', for: 'cal.feed_add_google_for', blank: true },
  { id: 'sub-apple', name: 'cal.feed_add_apple', for: 'cal.feed_add_apple_for', blank: false },
  { id: 'sub-outlook-live', name: 'cal.feed_add_outlook_live', for: 'cal.feed_add_outlook_live_for', blank: true },
  { id: 'sub-outlook-work', name: 'cal.feed_add_outlook_work', for: 'cal.feed_add_outlook_work_for', blank: true },
];

/** One big button. It has no address on purpose: the block is hidden, and the script sets the address once the link is at hand. */
function wayButton(way, language) {
  const text = key => esc(t(language, key));
  // The destination is another site and the address carries the secret: no referrer, no opener.
  const target = way.blank ? ' target="_blank" rel="noopener noreferrer"' : '';
  return `<a class="btn btn-primary cal-sub" id="${way.id}"${target}><span class="cal-sub-name">${text(way.name)}</span><span class="cal-sub-for">${text(way.for)}</span></a>`;
}

/** The instructions of one app, folded away until opened. */
function steps({ title, items, note }, language) {
  const li = key => `<li>${esc(t(language, key))}</li>`;
  return `<details class="cal-help">
<summary>${esc(t(language, title))}</summary>
<ol class="cal-steps">${items.map(li).join('')}</ol>
${note ? `<p class="hint">${esc(t(language, note))}</p>` : ''}
</details>`;
}

/** The help for each app. Every key is written out in full where it is used, so that the i18n test finds it. */
function help(language) {
  const google = steps({ title: 'cal.feed_google_title', items: ['cal.feed_google_open', 'cal.feed_google_confirm', 'cal.feed_google_tick'], note: 'cal.feed_google_slow' }, language);
  const apple = steps({ title: 'cal.feed_apple_title', items: ['cal.feed_apple_open', 'cal.feed_apple_confirm'] }, language);
  const outlook = steps({ title: 'cal.feed_outlook_title', items: ['cal.feed_outlook_open', 'cal.feed_outlook_manual'], note: 'cal.feed_outlook_not_upload' }, language);
  const other = steps({ title: 'cal.feed_other_title', items: ['cal.feed_other_copy'] }, language);
  return `${google}\n${apple}\n${outlook}\n${other}`;
}

/** `status` is what `feeds.status` returned: `{ on, created_at }`. */
export function feedPage({ member, language, version, nav, timeZone, status }) {
  const text = key => t(language, key);
  const state = status.on
    ? `<p id="feed-state">${esc(t(language, 'cal.feed_on_since', { date: formatDate(new Date(status.created_at), language, timeZone, 'full') }))}</p>`
    : `<p id="feed-state">${esc(text('cal.feed_none'))}</p>`;
  // The page cannot show the link again, so a member who has switched it on
  // and lost it is told what to do instead of being shown nothing.
  const lost = `<p class="hint" id="feed-lost"${status.on ? '' : ' hidden'}>${esc(text('cal.feed_lost'))}</p>`;
  // The buttons of the other state are there too and hidden, so that the
  // script can switch after a call without building markup.
  const actions = `<div class="btn-row">
${button({ label: text('cal.feed_create'), kind: 'primary', id: 'feed-create', extra: { hidden: status.on } })}
${button({ label: text('cal.feed_rotate'), kind: 'secondary', id: 'feed-rotate', extra: { hidden: !status.on } })}
${button({ label: text('cal.feed_off'), kind: 'danger', id: 'feed-off', extra: { hidden: !status.on } })}
</div>`;
  const result = `<div class="cal-result" id="feed-result" hidden>
<h2 class="card-title">${esc(text('cal.feed_add_title'))}</h2>
<div class="cal-subs">
${WAYS.map(way => wayButton(way, language)).join('\n')}
</div>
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
<section class="card" id="feed-box"${textAttrs(language)} data-calendar-name="hushaut">
<p>${esc(text('cal.feed_intro'))}</p>
<p class="hint">${esc(text('cal.feed_once'))}</p>
${state}
${lost}
${bannerSlot()}
${actions}
${result}
</section>
</div>
<div class="col">
${card({ title: text('cal.feed_help_title'), body: help(language) })}
<p class="hint">${esc(text('cal.feed_warn_public'))}</p>
<p class="hint">${esc(text('cal.feed_refresh'))}</p>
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
