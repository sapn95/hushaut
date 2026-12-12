// The page "Account for the QR bill" below More: the person's own payee
// details, for the QR bill that a housemate who owes them money can scan.
// Only the owner opens it, and it is the one page that writes the IBAN out.
// It answers `no-store` like every page. public/account.js sends the form.
import { groupIban } from '../../../public/lib/qrbill.js';
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, bannerSlot, button, card, field, formAttrs } from './parts.mjs';

/**
 * `own` is what `accounts.own` returns: `{ account, version }`. `saved` and
 * `removed` are the flags the script sets in the address after a call went
 * through. `values` and `errors` hold what a page that was sent back shows;
 * a fresh page shows the stored account.
 */
export function accountPage({ member, language, version, nav, own, saved = false, removed = false }) {
  const text = key => t(language, key);
  const title = text('account.title');
  const a = own.account;
  const msgs = [['saved', 'account.saved'], ['removed', 'account.removed'], ['stale', 'account.stale']]
    .map(([name, key]) => ` data-msg-${name}="${esc(text(key))}"`).join('');
  const countries = ['CH', 'LI'].map(code => ({ value: code, label: text(code === 'CH' ? 'account.country_ch' : 'account.country_li'), selected: (a?.country ?? 'CH') === code }));
  const form = `<form id="account-form" novalidate data-version="${own.version}"${formAttrs(language)}${msgs}>
${card({
    title: text('account.payee_title'),
    body: `${field({ id: 'iban', label: text('account.iban'), value: a ? groupIban(a.iban) : '', hint: text('account.iban_hint'), extra: { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', inputmode: 'text', maxlength: 34, class: 'input-mono' } })}
${field({ id: 'name', label: text('account.name'), value: a?.name ?? '', hint: text('account.name_hint'), extra: { autocomplete: 'name', maxlength: 70 } })}
${field({ id: 'street', label: text('account.street'), value: a?.street ?? '', extra: { autocomplete: 'off', maxlength: 70 } })}
${field({ id: 'number', label: text('account.number'), value: a?.number ?? '', hint: text('account.number_hint'), extra: { autocomplete: 'off', maxlength: 16 } })}
${field({ id: 'postal_code', label: text('account.postal_code'), value: a?.postalCode ?? '', extra: { autocomplete: 'postal-code', maxlength: 16 } })}
${field({ id: 'town', label: text('account.town'), value: a?.town ?? '', extra: { autocomplete: 'address-level2', maxlength: 35 } })}
${field({ id: 'country', label: text('account.country'), options: countries })}`,
  })}
${bannerSlot()}
<div class="form-actions">
${button({ label: text('account.save'), type: 'submit' })}
</div>
</form>`;
  // Removing is its own card below the form, away from Save, and asks first.
  const remove = a ? `${card({ body: `<div class="btn-row">\n${button({ label: text('account.remove'), kind: 'danger', id: 'account-remove' })}\n</div>` })}
<dialog class="dialog" id="account-remove-dialog" aria-labelledby="account-remove-title">
<form id="account-remove-form" data-version="${own.version}"${formAttrs(language)}${msgs}>
<h2 class="dialog-title" id="account-remove-title">${text('account.remove_title')}</h2>
<p>${text('account.remove_text')}</p>
${bannerSlot()}
<div class="dialog-actions">
${button({ label: text('account.remove_keep'), kind: 'secondary', id: 'account-remove-cancel', extra: { autofocus: true } })}
${button({ label: text('account.remove'), kind: 'danger-fill', type: 'submit', id: 'account-remove-confirm' })}
</div>
</form>
</dialog>` : '';
  const intro = card({
    body: `<p>${esc(text('account.intro'))}</p>
<ul class="plain-list">
<li>${esc(text('account.who_sees'))}</li>
<li>${esc(text('account.who_not'))}</li>
<li>${esc(text('account.what_bill'))}</li>
</ul>
<p class="hint">${esc(text('account.stored'))}</p>`,
  });
  const notices = `${saved ? `${banner({ kind: 'success', text: text('account.saved') })}\n` : ''}${removed ? `${banner({ kind: 'info', text: text('account.removed') })}\n` : ''}`;
  return appPage({
    member,
    language,
    version,
    title,
    current: 'more',
    header: { title, back: '/more' },
    body: `${notices}<div class="page-cols">
<div class="col">
${intro}
</div>
<div class="col">
${form}
${remove}
</div>
</div>`,
    script: 'account.js',
    nav,
  });
}
