// The form that starts a household: a founder (an address in ALLOWED_EMAILS)
// names it and says who they are in it. Everybody else gets in by being
// invited and never sees this page. It belongs to no household, so it is the
// bare document and its links have no prefix.
import { t } from '../../i18n/index.mjs';
import { esc, layout } from './layout.mjs';
import { bannerSlot, button, card, field, formAttrs } from './parts.mjs';

/** The page. `language` is the browser's: a person without a household has no language of their own yet. */
export function welcomePage({ language, version }) {
  const text = key => t(language, key);
  const form = `<p>${esc(text('welcome.intro'))}</p>\n<p class="hint">${esc(text('welcome.joining'))}</p>
<form id="welcome"${formAttrs(language)}>
${field({ id: 'household', label: text('welcome.household'), extra: { required: true, maxlength: 40, autocomplete: 'off' } })}
${field({ id: 'name', label: text('welcome.name'), extra: { required: true, maxlength: 40, autocomplete: 'name' } })}
${field({ id: 'short', label: text('welcome.short'), hint: text('welcome.short_hint'), extra: { required: true, minlength: 2, maxlength: 3, autocapitalize: 'characters', autocomplete: 'off' } })}
${field({ id: 'language', label: text('welcome.language'), options: [{ value: 'de', label: 'Deutsch', selected: language === 'de' }, { value: 'en', label: 'English', selected: language === 'en' }] })}
${bannerSlot()}
${button({ label: text('welcome.submit'), type: 'submit' })}
</form>`;
  const body = `<header class="top brand"><div class="heading"><h1>hushaut</h1></div></header>
<main id="main">
${card({ title: text('welcome.title'), body: form })}
</main>`;
  return layout({ language, title: text('welcome.title'), version, body, script: 'welcome.js' });
}
