// The money pages: the statement at /settle (the receipt, how to settle, the
// settlements and the dialog for one) and the export page. The pieces the
// overview shares with them (the balance sentence, how an amount and a day
// are written) are exported from here, so the two pages cannot disagree.
//
// Every amount is whole Rappen and is printed through public/lib/money.js.
import { formatAmount } from '../../../public/lib/money.js';
import { addMonths } from '../../../public/lib/period.js';
import { t } from '../../i18n/index.mjs';
import { localDate } from '../../cal/zone.mjs';
import { appPage, esc } from './layout.mjs';
import { amount, attrs, banner, bannerSlot, button, card, empty, field, formAttrs, leader, peoplePath, receipt, rule } from './parts.mjs';
import { formatDate } from './dates.mjs';

/** A `YYYY-MM-DD` day as a moment in the middle of that day, which is the same day in every zone the household could live in. */
export const dayDate = day => new Date(`${day}T12:00:00Z`);

/** `CHF 1'234.50`. */
export const chf = rappen => `CHF ${formatAmount(rappen)}`;

/** An amount in the mono face: the sign decides the colour and, with `signed`, is written out for a screen reader too. */
export function amountHtml(rappen, language, { signed = true, prefix = '' } = {}) {
  return amount({ text: `${prefix}${formatAmount(Math.abs(rappen))}`, sign: Math.sign(rappen), signed, language });
}

/** The name of a member, or "Someone" for a person the list does not hold. */
export const plainName = (members, language) => id => members.find(m => m.id === id)?.name ?? t(language, 'home.someone');

/**
 * The name of a member in a sentence where the subject can be "you": `you`
 * for the person looking. Not for a place where the name follows a
 * preposition, as in "Mara to Luca": German would need "an dich" there.
 */
export const nameOf = (members, viewer, language) => id => (id === viewer.id ? t(language, 'home.you') : plainName(members, language)(id));

/**
 * The balance of the person looking, as a sentence and a number: the sentence
 * is one key per case. With two active members it names the other one, with
 * more (or fewer) it says what the person gets or owes in total. The other one
 * is named only while the whole sum is between the two, which is while
 * everybody else is even: a person who left keeps their balance, and "Mara
 * owes you" in front of a sum that Mara owes half of would be a wrong sentence.
 */
export function balanceSentence({ language, viewer, members, balances }) {
  const mine = balances.find(row => row.member === viewer.id)?.balance ?? 0;
  const active = members.filter(m => m.active === 1);
  const pair = active.length === 2 && active.some(m => m.id === viewer.id) ? active.find(m => m.id !== viewer.id) : null;
  // Not "the two balances cancel": with two people who left, one owed and one owing, they cancel as well, and the ledger may still send the other one's money elsewhere.
  const other = pair && balances.every(row => row.balance === 0 || row.member === viewer.id || row.member === pair.id) ? pair : null;
  let text;
  if (mine === 0) text = t(language, 'home.even');
  else if (other) text = t(language, mine > 0 ? 'home.owes_you' : 'home.you_owe', { name: other.name });
  else text = t(language, mine > 0 ? 'home.gets_total' : 'home.owes_total');
  return { text, rappen: Math.abs(mine), sign: Math.sign(mine) };
}

/** The sentence and the big amount that head a receipt. It shrinks with the screen, so CHF 12'345.60 fits at 320px. */
export function balanceHead(sentence, language) {
  return `<div class="balance">
<p class="lead-text">${esc(sentence.text)}</p>
<div class="big-amount">${amountHtml(sentence.sign * sentence.rappen, language, { signed: false, prefix: 'CHF ' })}</div>
</div>`;
}

/** The label of a way of paying. */
const WAYS = { twint: 'settle.way_twint', bank: 'settle.way_bank', cash: 'settle.way_cash' };
const wayLabel = (language, way) => t(language, WAYS[way] ?? 'settle.way_bank');

/**
 * What the statement is made of, from the stores: for each member what they
 * paid, what they owe, the start balance, the settlements and the balance
 * (which the ledger works out, and the other figures must add up to).
 */
export function statementData(stores) {
  const { open_month: open } = stores.household.get();
  const members = stores.members.list();
  const rows = new Map(members.map(m => [m.id, { member: m.id, paid: 0, share: 0, carry: 0, sent: 0, received: 0, balance: 0 }]));
  for (const month of stores.expenses.months().filter(m => m >= open)) {
    for (const expense of stores.expenses.list({ month })) {
      rows.get(expense.paid_by).paid += expense.amount;
      for (const share of expense.shares) rows.get(share.member).share += share.amount;
    }
  }
  const settlements = stores.settlements.list().filter(s => s.day >= `${open}-01`);
  for (const s of settlements) {
    rows.get(s.from_member).sent += s.amount;
    rows.get(s.to_member).received += s.amount;
  }
  // The carry of the open month: the start balance in the first month, the balances at the end of the month before after a close.
  const carried = stores.household.carry();
  for (const { member, amount: carry } of carried.balances) rows.get(member).carry = carry;
  const balances = stores.ledger.balances();
  for (const { member, balance } of balances) rows.get(member).balance = balance;
  return { open, carrySource: carried.source, members, rows: [...rows.values()], balances, settlements };
}

/**
 * The statement receipt: the result, then what each person paid and owes, and
 * the balances. The recorded settlements are not listed here: the card with
 * edit and delete lists them, once.
 */
function statementReceipt({ language, viewer, timeZone, data }) {
  const { members, rows, balances, open, carrySource } = data;
  const text = key => t(language, key);
  // Everybody who is active, and anybody with a figure of their own: a person who moved out still owes or is owed.
  const shown = rows
    .filter(r => members.find(m => m.id === r.member).active === 1 || r.paid || r.share || r.carry || r.sent || r.received || r.balance)
    .sort((a, b) => (b.member === viewer.id) - (a.member === viewer.id) || a.member - b.member);
  const label = row => {
    const who = members.find(m => m.id === row.member).name;
    return row.member === viewer.id ? t(language, 'settle.member_you', { name: who }) : who;
  };
  // The first line of the statement says where the carry comes from: the start balance, or the month that was closed.
  const carryLabel = carrySource === 'close' ? t(language, 'settle.carry_close', { month: formatDate(dayDate(`${addMonths(open, -1)}-15`), language, timeZone, 'month') }) : text('settle.start_balance');
  const blocks = shown.map(row => `<p class="eyebrow">${esc(label(row))}</p>
${leader({ label: carryLabel, valueHtml: amountHtml(row.carry, language) })}
${leader({ label: text('settle.paid'), valueHtml: amountHtml(row.paid, language, { signed: false }) })}
${leader({ label: text('settle.share'), valueHtml: amountHtml(-row.share, language) })}
${leader({ label: text('settle.settlements'), valueHtml: amountHtml(row.sent - row.received, language) })}`).join(`\n${rule()}\n`);
  const result = shown.map(row => leader({
    label: label(row),
    valueHtml: amountHtml(row.balance, language),
    strong: true,
  })).join('\n');
  return receipt({
    label: text('nav.settle'),
    meta: t(language, 'settle.since', { month: formatDate(dayDate(`${open}-01`), language, timeZone, 'monthShort') }),
    body: `${balanceHead(balanceSentence({ language, viewer, members, balances }), language)}
${rule()}
${blocks}
${rule()}
<p class="eyebrow">${esc(text('settle.balance'))}</p>
${result}`,
  });
}

/** One open transfer: who pays whom, the amount, and what to do about it. Recording it is the one button under the list. */
function transferRow({ language, viewer, members, transfer, qr = false, base = '' }) {
  const name = plainName(members, language);
  const pays = transfer.from === viewer.id;
  const gets = transfer.to === viewer.id;
  const sentence = pays
    ? t(language, 'settle.transfer_pay', { name: name(transfer.to) })
    : gets
      ? t(language, 'settle.transfer_get', { name: name(transfer.from) })
      : t(language, 'settle.transfer_other', { from: name(transfer.from), to: name(transfer.to) });
  const hint = pays ? t(language, 'settle.hint_pay') : gets ? t(language, 'settle.hint_get') : '';
  return `<li class="transfer">
<div class="transfer-main"><span class="transfer-text">${esc(sentence)}</span>${amountHtml(transfer.amount, language, { signed: false, prefix: 'CHF ' })}</div>
${hint ? `<p class="hint">${esc(hint)}</p>` : ''}
<div class="btn-row">
${button({ label: t(language, 'settle.copy'), kind: 'secondary', extra: { 'data-copy': true, 'data-amount': transfer.amount } })}
${qr ? button({ label: t(language, 'account.pay_by_bill'), kind: 'secondary', href: `${base}/settle/qr?to=${transfer.to}` }) : ''}
</div>
</li>`;
}

/** One recorded settlement, with the values the dialog needs to edit it. */
function settlementRow({ language, timeZone, members, s, base }) {
  const name = plainName(members, language);
  const summary = t(language, 'settle.row', { from: name(s.from_member), to: name(s.to_member) });
  const data = { 'data-id': s.id, 'data-version': s.version, 'data-from': s.from_member, 'data-to': s.to_member, 'data-amount': s.amount, 'data-day': s.day, 'data-way': s.way };
  return `<li class="settlement">
<div class="settlement-main"><span class="settlement-text">${esc(summary)}</span>${amountHtml(s.amount, language, { signed: false, prefix: 'CHF ' })}</div>
<p class="settlement-meta">${esc(formatDate(dayDate(s.day), language, timeZone, 'row'))} · ${esc(wayLabel(language, s.way))}${s.repeating_id ? ` · <a href="${esc(base)}/repeating/${s.repeating_id}">${esc(t(language, 'repeating.badge'))}</a>` : ''}</p>
<div class="settlement-actions">
<button class="btn btn-quiet" type="button"${attrs({ 'data-edit': true, ...data })}>${esc(t(language, 'settle.edit'))}<span class="sr-only"> ${esc(summary)}</span></button>
<button class="btn btn-quiet" type="button"${attrs({ 'data-remove': true, 'data-id': s.id, 'data-version': s.version })}>${esc(t(language, 'settle.delete'))}<span class="sr-only"> ${esc(summary)}</span></button>
</div>
</li>`;
}

/** The dialog for a new or an edited settlement. Its script fills the fields; the markup holds the state texts. */
function settleDialog({ language, timeZone, today, people, open }) {
  const text = key => t(language, key);
  const choices = [{ value: '', label: text('settle.choose') }, ...people.map(m => ({ value: m.id, label: m.name }))];
  const way = ['twint', 'bank', 'cash'].map(key => `<button type="button" aria-pressed="${key === 'twint'}"${attrs({ 'data-way': key })}>${esc(wayLabel(language, key))}</button>`).join('\n');
  return `<dialog class="dialog" id="settle-dialog" aria-labelledby="settle-title"${attrs({ 'data-title-new': text('settle.dialog_new'), 'data-title-edit': text('settle.dialog_edit') })}>
<form id="settle-form" novalidate${formAttrs(language)}${attrs({ 'data-today': today, 'data-msg-amount': text('settle.amount_invalid'), 'data-msg-anyway': text('settle.anyway') })}>
<h2 class="dialog-title" id="settle-title">${esc(text('settle.dialog_new'))}</h2>
<p class="hint">${esc(text('settle.dialog_hint'))}</p>
${field({ id: 'from_member', label: text('settle.from'), options: choices })}
${field({ id: 'to_member', label: text('settle.to'), options: choices })}
${field({ id: 'amount', label: text('settle.amount'), extra: { inputmode: 'decimal', autocomplete: 'off', required: true, class: 'input-amount' } })}
${field({ id: 'day', label: text('settle.day'), type: 'date', value: today, hint: t(language, 'settle.day_hint', { month: formatDate(dayDate(`${open}-15`), language, timeZone, 'month'), day: formatDate(dayDate(`${open}-01`), language, timeZone, 'row') }), extra: { required: true } })}
<div class="field" role="group" aria-labelledby="way-label">
<span class="field-label" id="way-label">${esc(text('settle.way'))}</span>
<div class="segmented">
${way}
</div>
<input type="hidden" id="way" name="way" value="twint">
<p class="field-error" id="way-error" aria-live="polite" hidden></p>
</div>
${bannerSlot()}
<div class="dialog-actions">
${button({ label: text('settle.cancel'), kind: 'secondary', id: 'settle-cancel' })}
${button({ label: text('settle.save'), type: 'submit' })}
</div>
</form>
</dialog>`;
}

/**
 * The statement page. `query` may carry `undo=<id>`: after a delete the page
 * is loaded again with it and offers "Deleted. Undo" for that settlement, if
 * it is deleted, and `saved=1`: after a save the page says so. Reading
 * either changes nothing. `closed` is a month (`YYYY-MM`) before the open one, from `?closed=`: the
 * payment entered for it was dated on the first open day, and the page says so. `pay` is `{ to, amount }` from `?pay=&amount=`, which the bill page links to: the dialog opens with a payment of the viewer to that member, paid by bank. With fewer than two active members there is nobody
 * to settle with, so the page says that and offers no settlement.
 */
export function settlePage({ member, language, version, timeZone, now, nav, stores, undo, saved = false, closed = null, pay = null, base = '' }) {
  const text = key => t(language, key);
  if (stores.members.list().filter(m => m.active === 1).length < 2) {
    return appPage({
      member,
      language,
      version,
      title: text('nav.settle'),
      current: 'settle',
      exact: true,
      header: { title: text('nav.settle'), date: formatDate(now, language, timeZone, 'header') },
      body: banner({ kind: 'info', text: text('settle.few_members'), action: { href: `${base}${peoplePath(member)}`, label: text('settle.few_members_action') } }),
      nav,
    });
  }
  const data = statementData(stores);
  const { members } = data;
  const transfers = stores.ledger.transfers();
  // Whom the viewer can pay by QR bill: ids only, the account itself is read on the bill page.
  const billable = new Set(stores.accounts.payableBy(member.id));
  const today = localDate(now, timeZone);
  // Who can be picked in the dialog: the active people, and anybody a recorded settlement names (a person who moved out).
  const named = new Set(data.settlements.flatMap(s => [s.from_member, s.to_member]));
  const people = members.filter(m => m.active === 1 || named.has(m.id));
  // The settlement the main button proposes: the first open transfer that involves the viewer, else the first one.
  const mine = transfers.find(tr => tr.from === member.id || tr.to === member.id) ?? transfers[0];
  const proposal = mine ? { 'data-from': mine.from, 'data-to': mine.to, 'data-amount': mine.amount } : {};

  // The one main action of the page. It proposes the open transfer, or at balance zero asks who paid whom.
  const record = `<div class="record">
${button({ label: text('settle.record'), id: 'settle-open', block: true, extra: { 'data-record': true, ...proposal } })}
<p class="hint">${esc(text('settle.record_hint'))}</p>
</div>`;
  const how = card({
    title: text('settle.how_title'),
    body: `${transfers.length
      ? `<ul class="transfers">\n${transfers.map(transfer => transferRow({ language, viewer: member, members, transfer, qr: transfer.from === member.id && billable.has(transfer.to), base })).join('\n')}\n</ul>\n<p class="sr-only" id="copy-status" role="status"></p>`
      : `<p>${esc(text('settle.nothing_open'))}</p>`}
${record}`,
  });
  const standing = card({
    title: text('repeating.settle_title'),
    body: `<p>${esc(text('repeating.settle_text'))}</p>
<div class="btn-row">
${button({ label: text('repeating.settle_action'), kind: 'secondary', href: `${base}/repeating/new?kind=settlement` })}
${button({ label: text('repeating.all'), kind: 'quiet', href: `${base}/repeating` })}
</div>`,
  });
  const closing = card({
    title: text('close.title'),
    body: `<p>${esc(t(language, 'close.card_text', { month: formatDate(dayDate(`${data.open}-15`), language, timeZone, 'month') }))}</p>
<div class="btn-row">
${button({ label: text('close.card_action'), kind: 'secondary', href: `${base}/close` })}
</div>`,
  });
  const undoBanner = undo
    ? `<div class="undo" id="undo"${attrs({ 'data-id': undo.id, 'data-version': undo.version })}>${banner({ kind: 'undo', text: text('settle.deleted'), action: { label: text('settle.undo'), id: 'undo-restore' } })}</div>`
    : '';
  const live = data.settlements;
  const list = `<section class="card" id="settle-list" aria-labelledby="settle-list-title"${formAttrs(language)}>
<h2 class="card-title" id="settle-list-title">${esc(text('settle.list_title'))}</h2>
${bannerSlot()}
${undoBanner}
${live.length
    ? `<ul class="settlements">\n${live.map(s => settlementRow({ language, timeZone, members, s, base })).join('\n')}\n</ul>`
    : empty({ title: text('settle.list_empty_title'), text: text('settle.list_empty') })}
</section>`;
  const moved = saved && closed ? `${banner({ kind: 'info', text: t(language, 'settle.moved', { month: formatDate(dayDate(`${closed}-15`), language, timeZone, 'month'), day: formatDate(dayDate(`${data.open}-01`), language, timeZone, 'row') }) })}\n` : '';
  const body = `${saved ? `${banner({ kind: 'info', text: text('settle.saved') })}\n` : ''}${moved}<div class="page-grid" id="settle-root"${attrs({ 'data-msg-copied': text('settle.copied'), 'data-msg-copy-failed': text('settle.copy_failed'), ...(pay ? { 'data-open-from': member.id, 'data-open-to': pay.to, 'data-open-amount': pay.amount } : {}) })}>
<div class="col">
${statementReceipt({ language, viewer: member, timeZone, data })}
</div>
<div class="col">
${how}
${standing}
${closing}
${list}
</div>
</div>
${settleDialog({ language, timeZone, today, people, open: data.open })}`;
  return appPage({
    member,
    language,
    version,
    title: text('nav.settle'),
    current: 'settle',
    exact: true,
    header: { title: text('nav.settle'), date: formatDate(now, language, timeZone, 'header') },
    body,
    script: 'settle.js',
    nav,
  });
}

/** The export page: three downloads. */
export function exportPage({ member, language, version, nav, base = '' }) {
  const text = key => t(language, key);
  const download = (title, hint, link, href) => card({
    title: text(title),
    body: `<p>${esc(text(hint))}</p>\n${button({ label: text(link), kind: 'secondary', href, extra: { download: true } })}`,
  });
  return appPage({
    member,
    language,
    version,
    title: text('export.title'),
    current: 'more',
    header: { title: text('export.title'), back: '/more' },
    body: `<p class="lead-text">${esc(text('export.intro'))}</p>
<div class="page-cols">
<div class="col">
${download('export.expenses_title', 'export.expenses_hint', 'export.expenses_link', `${base}/export/expenses.csv`)}
${download('export.settlements_title', 'export.settlements_hint', 'export.settlements_link', `${base}/export/settlements.csv`)}
</div>
<div class="col">
${download('export.json_title', 'export.json_hint', 'export.json_link', `${base}/export/hushaut.json`)}
</div>
</div>`,
    nav,
  });
}
