// The QR bill page, /settle/qr: a Swiss QR code that the debtor scans with a
// banking app held to another screen, and the payee details in text below it,
// each with a button that copies it, for a banking app on the same phone. There is no PDF and no payment slip, and the page says so. It
// holds the creditor's IBAN, so it is shown only for the rule in
// `accounts.open` and is never cached (the default `no-store`).
import { formatAmount, MAX_AMOUNT } from '../../../public/lib/money.js';
import { buildQrBill, groupIban } from '../../../public/lib/qrbill.js';
import { encodeQr, qrSvg } from '../../../public/lib/qrcode.js';
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, button, card, field } from './parts.mjs';

/** The message the bank statement shows: the app and the month of the payment, which no language changes. */
export const billMessage = month => `hushaut ${month}`;

/** What the form is asked: the amount typed, and the reason it was not taken. */
function amountForm({ language, to, owed, typed, error }) {
  const text = key => t(language, key);
  return `<form class="bill-amount" method="get" action="" novalidate>
<input type="hidden" name="to" value="${esc(to)}">
${field({ id: 'amount', label: text('account.bill_amount'), value: typed || formatAmount(Math.min(owed, MAX_AMOUNT)), hint: t(language, 'account.bill_amount_hint', { owed: formatAmount(owed) }), error, extra: { inputmode: 'decimal', autocomplete: 'off', class: 'input-amount' } })}
${button({ label: text('account.bill_update'), kind: 'secondary', type: 'submit' })}
</form>`;
}

/** One detail of the payee: its label, the text to read and a button that copies `copy` (what is typed into a banking app). */
function detail({ language, label, value, copy = value, what = label, id }) {
  const text = key => t(language, key);
  return `<li class="bill-row"><span class="bill-label">${esc(label)}</span><span class="bill-value mono" id="${id}">${esc(value)}</span>${button({ label: text('account.bill_copy'), kind: 'secondary', extra: { 'data-copy-text': copy, 'data-copy-what': what, 'aria-label': t(language, 'account.bill_copy_label', { what }) } })}</li>`;
}

/**
 * `creditor` is the member the money goes to, `open` what `accounts.bill`
 * returned (`{ owed, amount, account }`) or, when the typed amount was
 * refused, `{ owed }` with the `error` text. `typed` is the text of the amount
 * field as it stands. `month` is `YYYY-MM`, for the message of the bill.
 * `asOf` is the day and the time (`{ day, time }`) the amount was worked out.
 */
export function qrBillPage({ member, language, version, nav, creditor, bill, typed, error = null, month, asOf, base = '' }) {
  const text = key => t(language, key);
  const title = text('account.bill_title');
  const frame = body => appPage({ member, language, version, title, current: 'settle', header: { title, back: '/settle' }, body, nav, script: 'qrbill.js' });
  const intro = `<p class="lead-text">${esc(t(language, 'account.bill_lead', { name: creditor.name, owed: formatAmount(bill.owed) }))}</p>
<p class="hint">${esc(t(language, 'account.bill_asof', asOf))}</p>`;
  const form = amountForm({ language, to: creditor.id, owed: bill.owed, typed, error });
  if (error) return frame(`${intro}\n${card({ body: form })}`);
  const { account, amount } = bill;
  const code = encodeQr(buildQrBill({ account, amount, message: billMessage(month) }));
  // The alternative text names the sum and the person and never the IBAN, which a screen reader would read out.
  const label = t(language, 'account.bill_alt', { amount: formatAmount(amount), name: creditor.name });
  // The amount is copied as plain digits and the IBAN without spaces: a banking app takes both, and a space or an apostrophe it may not.
  const rows = [
    { id: 'bill-payee', label: text('account.bill_payee'), value: account.name },
    { id: 'bill-street', label: text('account.bill_street'), value: `${account.street}${account.number ? ` ${account.number}` : ''}` },
    { id: 'bill-town', label: text('account.bill_town'), value: `${account.country}-${account.postalCode} ${account.town}`, copy: `${account.postalCode} ${account.town}` },
    { id: 'bill-iban', label: text('account.iban'), value: groupIban(account.iban), copy: account.iban, what: text('account.iban_plain') },
    { id: 'bill-sum', label: text('account.bill_sum'), value: `CHF ${formatAmount(amount)}`, copy: formatAmount(amount).replaceAll("'", '') },
    { id: 'bill-message', label: text('account.bill_message'), value: billMessage(month) },
  ];
  const details = `<p class="hint">${esc(text('account.bill_same_phone'))}</p>
<ul class="bill-rows">
${rows.map(row => detail({ language, ...row })).join('\n')}
</ul>
<p class="sr-only" id="copy-status" role="status" data-msg-copied="${esc(text('account.bill_copied'))}" data-msg-failed="${esc(text('account.bill_copy_failed'))}" data-msg-short="${esc(text('account.bill_copied_short'))}"></p>`;
  return frame(`${intro}
<div class="page-cols">
<div class="col">
${card({ title: text('account.bill_code_title'), body: `<div class="qr-box">${qrSvg(code, { label, id: 'qr' })}</div>\n<p class="hint">${esc(text('account.bill_scan'))}</p>\n<p class="hint">${esc(text('account.bill_no_slip'))}</p>` })}
</div>
<div class="col">
${card({ body: form })}
${card({ title: text('account.bill_details'), body: details })}
${card({ title: text('account.bill_after_title'), body: `<p>${esc(text('account.bill_after'))}</p>\n${button({ label: text('account.bill_record'), href: `${base}/settle?pay=${creditor.id}&amount=${amount}` })}` })}
</div>
</div>`);
}

/** The page for a debtor who asked too often. */
export function qrBillBusyPage({ member, language, version, nav }) {
  const title = t(language, 'account.bill_title');
  return appPage({ member, language, version, title, current: 'settle', header: { title, back: '/settle' }, body: banner({ kind: 'info', text: t(language, 'account.bill_busy') }), nav });
}
