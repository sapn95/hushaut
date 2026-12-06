// The form a person fills in once, on first sign-in, to become a member.
import { t } from '../../i18n/index.mjs';
import { esc, layout } from './layout.mjs';
import { bannerSlot, button, card, field, formAttrs } from './parts.mjs';

export function welcomePage({ language, version }) {
  const text = key => t(language, key);
  const form = `<p>${esc(text('welcome.intro'))}</p>
<form id="welcome"${formAttrs(language)}>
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
