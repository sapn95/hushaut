// The notifications page under More. The server writes every state the page
// can be in (this browser cannot do push, push is not set up on this server,
// the permission was refused, off, on) as a hidden block, and
// public/push.js shows the one that is true: what a browser can do is known
// only in the browser. The VAPID public key is not a secret and goes into a
// data attribute for the script.
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, button, card, formAttrs } from './parts.mjs';

/** The states the script picks from, each with its text key; `kind` is the banner colour. */
const STATES = [
  ['checking', 'info', 'push.state_checking'],
  ['no_service_worker', 'info', 'push.no_service_worker'],
  ['no_push', 'info', 'push.no_push'],
  ['ios_install', 'info', 'push.ios_install'],
  ['denied', 'error', 'push.denied'],
  ['refused', 'error', 'push.refused'],
  ['elsewhere', 'info', 'push.state_elsewhere'],
  ['off', 'info', 'push.state_off'],
  ['on', 'success', 'push.state_on'],
  ['failed', 'error', 'push.failed'],
];

/** The kinds in the order of the page, each with the keys of its name and its hint. Written out in full, because the i18n test finds a key by its literal text. */
const KIND_ROWS = [
  ['expense', 'push.kind_expense', 'push.kind_expense_hint'],
  ['settlement', 'push.kind_settlement', 'push.kind_settlement_hint'],
  ['list', 'push.kind_list', 'push.kind_list_hint'],
  ['chore', 'push.kind_chore', 'push.kind_chore_hint'],
];

/**
 * The page. `on` says the server has VAPID keys, `publicKey` is the one the
 * browser subscribes with, `devices` how many browsers the person has
 * (any household of this server counts only this household's), `kinds` is
 * `{ expense: true, ... }`.
 */
export function notificationsPage({ member, language, version, nav, on, publicKey, devices, kinds }) {
  const text = key => t(language, key);
  const blocks = STATES.map(([name, kind, key]) => `<div data-state="${name}" hidden>${banner({ kind, text: text(key) })}</div>`).join('\n');
  const device = on
    ? card({
      title: text('push.device_title'),
      body: `<div id="push-device" data-key="${esc(publicKey)}" data-devices="${esc(devices)}"${formAttrs(language)}>
<p>${esc(text('push.device_intro'))}</p>
${blocks}
<div class="form-actions">${button({ label: text('push.turn_on'), id: 'push-on', extra: { hidden: true } })}${button({ label: text('push.turn_off'), kind: 'secondary', id: 'push-off', extra: { hidden: true } })}</div>
<p class="hint">${esc(text('push.device_hint'))}</p>
</div>`,
    })
    : card({ title: text('push.device_title'), body: banner({ kind: 'info', text: text('push.not_set_up') }) });
  // The hint is tied to its switch (`aria-describedby`), and the answer to a tap sits in the same row as the switch, where the eye is.
  const rows = KIND_ROWS.map(([kind, label, hint]) => `<div class="field"><div class="check"><input type="checkbox" id="push-kind-${kind}" name="${kind}" aria-describedby="push-kind-${kind}-hint"${kinds[kind] ? ' checked' : ''}><label for="push-kind-${kind}">${esc(text(label))}</label><span class="push-saved" role="status" aria-live="polite"></span></div>
<p class="hint" id="push-kind-${kind}-hint">${esc(text(hint))}</p></div>`).join('\n');
  const chosen = card({
    title: text('push.kinds_title'),
    body: `<div id="push-kinds" class="push-kinds"${formAttrs(language)} data-msg-saved="${esc(text('push.saved'))}">
<p>${esc(text('push.kinds_intro'))}</p>
${rows}
</div>`,
  });
  const shown = card({
    title: text('push.shown_title'),
    body: `<p>${esc(text('push.shown_body'))}</p>\n<p>${esc(text('push.shown_never'))}</p>\n<p class="hint">${esc(text('push.shown_who'))}</p>`,
  });
  return appPage({
    member, language, version, title: text('push.title'), current: 'more',
    header: { title: text('push.title'), back: '/more' },
    // Without keys on the server nothing can arrive, so there is nothing to choose and nothing to say about what a message shows. Otherwise the order is the order of the steps: the device, the choice, then what a message shows.
    body: on
      ? `<div class="page-cols">\n<div class="col">\n${device}\n${chosen}\n</div>\n<div class="col">\n${shown}\n</div>\n</div>`
      : `<div class="page-cols">\n<div class="col">\n${device}\n</div>\n</div>`,
    script: 'push.js', nav,
  });
}
