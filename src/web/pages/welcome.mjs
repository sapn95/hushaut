// The way in for a person who is signed in and is nobody yet: pick the
// member you are (with a confirm step), or say that you are new.
import { t } from '../../i18n/index.mjs';
import { esc, layout } from './layout.mjs';
import { bannerSlot, button, card, field, formAttrs } from './parts.mjs';

/** The "I am new" form. `taken` are the short codes in use, for the script's proposal. */
function newForm({ language, taken, intro }) {
  const text = key => t(language, key);
  return `<p>${esc(intro)}</p>
<form id="welcome"${formAttrs(language)}>
${field({ id: 'name', label: text('welcome.name'), extra: { required: true, maxlength: 40, autocomplete: 'name' } })}
${field({ id: 'short', label: text('welcome.short'), hint: text('welcome.short_hint'), extra: { required: true, minlength: 2, maxlength: 3, autocapitalize: 'characters', autocomplete: 'off', 'data-taken': taken.join(',') } })}
${field({ id: 'language', label: text('welcome.language'), options: [{ value: 'de', label: 'Deutsch', selected: language === 'de' }, { value: 'en', label: 'English', selected: language === 'en' }] })}
${bannerSlot()}
${button({ label: text('welcome.submit'), type: 'submit' })}
</form>`;
}

/**
 * The pick list: one button per member. A click shows that member's confirm
 * panel (rendered here, so a sentence with a name is one text with its
 * placeholders filled by the server) and hides the list; the form sends the
 * chosen member to the server.
 */
function claimForm({ language, members }) {
  const text = (key, values) => t(language, key, values);
  const picks = members.map(m => `<button type="button" class="btn btn-secondary btn-block" data-pick="${esc(m.id)}">${esc(text('welcome.pick_button', { name: m.name }))}<span class="pick-short" aria-hidden="true">${esc(m.short)}</span></button>`).join('\n');
  const confirms = members.map(m => `<div class="claim-confirm" data-confirm="${esc(m.id)}" hidden>
<p class="claim-question" tabindex="-1">${esc(text('welcome.confirm', { name: m.name, short: m.short }))}</p>
<div class="btn-row">
${button({ label: text('welcome.confirm_yes', { name: m.name }), kind: 'primary', type: 'submit' })}
<button type="button" class="btn btn-secondary" data-back>${esc(text('welcome.confirm_back'))}</button>
</div>
</div>`).join('\n');
  return `<p>${esc(text('welcome.pick_intro'))}</p>
<form id="claim"${formAttrs(language)}>
<div class="claim-list" data-picks>
${picks}
</div>
${confirms}
${bannerSlot()}
</form>`;
}

/**
 * `members` are the active members without a sign-in, `{ id, name, short }`,
 * and `taken` the short codes of all active members. Without any member to
 * claim, the page is the form of 0.1.1: there is nobody to be.
 */
export function welcomePage({ language, version, members = [], taken = members.map(m => m.short) }) {
  const text = key => t(language, key);
  const cards = members.length
    ? `${card({ title: text('welcome.pick_title'), body: claimForm({ language, members }) })}\n${card({ title: text('welcome.new_title'), body: newForm({ language, taken, intro: text('welcome.new_intro') }) })}`
    : card({ title: text('welcome.title'), body: newForm({ language, taken, intro: text('welcome.intro') }) });
  const body = `<header class="top brand"><div class="heading"><h1>hushaut</h1></div></header>
<main id="main">
${cards}
</main>`;
  return layout({ language, title: text('welcome.title'), version, body, script: 'welcome.js' });
}
