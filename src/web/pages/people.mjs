// The pages about the people: members, profile, start balance and privacy.
// All four are pages below "more": a back link, no date, the same frame.
import { formatAmount } from '../../../public/lib/money.js';
import { t } from '../../i18n/index.mjs';
import { appPage, avatarFace, esc } from './layout.mjs';
import { bannerSlot, banner, button, card, field, formAttrs, leader, peoplePath } from './parts.mjs';

/** The frame of a page below "more". */
function below({ member, language, version, nav, title, body, script }) {
  return appPage({ member, language, version, title, current: 'more', header: { title, back: '/more' }, body, script, nav });
}

/** The form attributes a script needs: the texts of form.js and the ones this page adds (`extra`, text keys by attribute name). */
function attrsFor(language, extra = {}) {
  const more = Object.entries(extra).map(([name, key]) => ` data-${name}="${esc(t(language, key))}"`).join('');
  return `${formAttrs(language)}${more}`;
}

const languageOptions = selected => [
  { value: 'de', label: 'Deutsch', selected: selected === 'de' },
  { value: 'en', label: 'English', selected: selected === 'en' },
];

/**
 * The members, for everybody: name, short code and whether the person can
 * sign in at all, never the address. `members` are the active ones. Adding,
 * changing and removing people is the administrators' page.
 */
export function membersPage({ member, language, version, nav, members, base = '' }) {
  const text = (key, values) => t(language, key, values);
  const rows = members.map(m => {
    const mine = m.id === member.id;
    const status = m.addresses > 0 ? text('members.signed_in') : text('members.not_signed_in');
    return `<li class="person">
<span class="avatar" aria-hidden="true">${avatarFace({ member: m, language, base })}</span>
<span class="person-main"><span class="person-name">${esc(m.name)}${mine ? ` <span class="person-you">(${esc(text('members.you'))})</span>` : ''}</span><span class="person-meta"><span>${esc(text('members.short_label', { short: m.short }))}</span><span>${esc(status)}</span></span></span>
</li>`;
  }).join('\n');
  const admin = member.role === 'admin';
  // An administrator is the one who adds people, so the hint for them is the link to where it is done.
  const aloneKey = admin ? 'members.alone_admin' : 'members.alone';
  const adminLink = admin ? `\n${button({ label: text('members.admin_link'), kind: 'secondary', href: `${base}/more/admin` })}` : '';
  const list = card({
    title: text('members.list_title'),
    body: `<ul class="people">\n${rows}\n</ul>${members.length < 2 ? `\n<p class="hint">${esc(text(aloneKey))}</p>` : ''}${adminLink}`,
  });
  return below({
    member, language, version, nav,
    title: text('members.title'),
    body: `<div class="page-cols">\n<div class="col">\n${list}\n</div>\n</div>`,
  });
}

/**
 * The card for the person's own picture: what they have now, the file field,
 * the preview the script draws on a canvas (a blob: address would need
 * `img-src blob:`, which the policy does not allow) and the buttons. The
 * browser scales the file to 256 pixels before it is sent (public/picture.js).
 */
function pictureCard({ member, language, base }) {
  const text = key => t(language, key);
  const has = Boolean(member.picture);
  // Only an upload of their own can be removed here: the sign-in picture is switched off in its own card.
  const remove = member.picture_source === 'own' ? `\n${button({ label: text('picture.remove'), kind: 'danger', id: 'picture-remove' })}` : '';
  return card({
    title: text('picture.title'),
    body: `<div class="picture-now"><span class="avatar avatar-large">${avatarFace({ member, language, base })}</span><p class="hint">${esc(text(has ? 'picture.have' : 'picture.none'))}</p></div>
<form id="picture-form"${attrsFor(language, { 'msg-unreadable': 'picture.unreadable', 'msg-choose': 'error.picture.empty', 'msg-big': 'error.picture.size' })}>
${field({ id: 'picture-file', name: 'file', label: text('picture.file'), type: 'file', hint: text('picture.intro'), extra: { accept: 'image/jpeg,image/png,image/webp' } })}
<div class="picture-preview" id="picture-preview" hidden>
<p class="eyebrow">${esc(text('picture.preview'))}</p>
<canvas id="picture-canvas" class="picture-canvas" width="256" height="256" role="img" aria-label="${esc(text('picture.preview'))}"></canvas>
</div>
${bannerSlot()}
${button({ label: text('picture.save'), type: 'submit' })}${remove}
</form>`,
  });
}

/**
 * The words that say what the sign-in picture is doing for this person, a text
 * key or null. A picture that shows, or an own upload that wins, is said as
 * before. With none showing, the last try's outcome says why, in plain words;
 * a person who has switched it off needs no explanation.
 */
function signInStatus(member) {
  if (member.picture_source === 'sign_in') return 'picture.signin_active';
  if (member.picture_source === 'own') return member.signin_picture ? 'picture.signin_waiting' : null;
  if (!member.signin_picture) return null;
  if (member.signin_outcome === 'none') return 'picture.signin_none';
  if (member.signin_outcome === 'failed') return 'picture.signin_failed';
  return 'picture.signin_pending';
}

/**
 * The card of the sign-in picture, shown only while the option is on
 * (`SIGNIN_PICTURE`). It says what leaves the server, what is shown now, and
 * has the switch the person uses for themselves.
 */
function signInCard({ member, language }) {
  const text = key => t(language, key);
  const status = signInStatus(member);
  // With no picture to show and the switch on, the way out is the upload: a link to the file field of the card above.
  const upload = status && member.picture_source === null && member.signin_picture && ['picture.signin_none', 'picture.signin_failed'].includes(status)
    ? `\n<p>${button({ label: text('picture.signin_upload'), kind: 'secondary', href: '#picture-file', id: 'signin-upload' })}</p>`
    : '';
  return card({
    title: text('picture.signin_title'),
    body: `<p>${esc(text('picture.signin_intro'))}</p>
${status ? `<p class="hint" id="signin-picture-status">${esc(text(status))}</p>${upload}\n` : ''}<form id="signin-picture-form"${attrsFor(language)}>
<div class="field"><div class="check"><input type="checkbox" id="signin-picture" name="enabled"${member.signin_picture ? ' checked' : ''}><label for="signin-picture">${esc(text('picture.signin_use'))}</label></div>
<p class="field-error" id="signin-picture-error" aria-live="polite" hidden></p></div>
${bannerSlot()}
${button({ label: text('picture.signin_save'), type: 'submit' })}
</form>`,
  });
}

/** The profile of the person looking: their details and their picture. `saved` shows the notice after a save. */
export function profilePage({ member, language, version, nav, saved = false, signInPicture = false, base = '' }) {
  const text = (key, values) => t(language, key, values);
  const form = card({
    title: text('profile.form_title'),
    body: `<form id="profile" data-version="${esc(member.version)}" data-language="${esc(member.language)}"${attrsFor(language, { 'msg-stale': 'profile.stale' })}>
${field({ id: 'name', label: text('profile.name'), value: member.name, extra: { required: true, maxlength: 40, autocomplete: 'name' } })}
${field({ id: 'short', label: text('profile.short'), hint: text('profile.short_hint'), value: member.short, extra: { required: true, minlength: 2, maxlength: 3, autocapitalize: 'characters', autocomplete: 'off' } })}
${field({ id: 'language', label: text('profile.language'), options: languageOptions(member.language) })}
${bannerSlot()}
${button({ label: text('profile.save'), type: 'submit' })}
</form>`,
  });
  const notice = saved ? `${banner({ kind: 'info', text: text('profile.saved') })}\n` : '';
  return below({
    member, language, version, nav,
    title: text('profile.title'),
    body: `${notice}<div class="page-cols">\n<div class="col">\n${form}\n</div>\n<div class="col">\n${pictureCard({ member, language, base })}${signInPicture ? `\n${signInCard({ member, language })}` : ''}\n</div>\n</div>`,
    script: signInPicture ? ['profile.js', 'picture.js', 'signin-picture.js'] : ['profile.js', 'picture.js'],
  });
}

/** The balance of `id` in the start rows, 0 when there is none. */
const startOf = (start, id) => start.balances.find(row => row.member === id)?.amount ?? 0;

/**
 * The start month and the start balance. `members` are the people whose
 * balance is asked for, `start` is what `household.start()` returns, and
 * `locked` says a month has been closed since.
 */
export function startPage({ member, language, version, nav, members, start, locked, base = '' }) {
  const text = (key, values) => t(language, key, values);
  const off = locked ? { disabled: true } : {};
  const monthCard = card({
    body: field({ id: 'start_month', label: text('start.month'), type: 'month', value: start.start_month, hint: text('start.month_hint'), extra: { required: true, pattern: '[0-9]{4}-[0-9]{2}', placeholder: 'YYYY-MM', ...off } }),
  });
  let balance;
  let mode;
  if (members.length === 2) {
    mode = 'two';
    const [a, b] = members;
    // Positive means the others owe that member. At 0 either person may be the debtor: the one who is not looking.
    const debtor = startOf(start, a.id) > 0 ? b : startOf(start, b.id) > 0 ? a : (a.id === member.id ? b : a);
    const owed = Math.max(Math.abs(startOf(start, a.id)), Math.abs(startOf(start, b.id)));
    balance = `<p>${esc(text('start.intro_two'))}</p>
${field({ id: 'amount', label: text('start.amount'), value: formatAmount(owed), extra: { inputmode: 'decimal', autocomplete: 'off', ...off } })}
${field({ id: 'debtor', label: text('start.who'), options: [a, b].map(m => ({ value: String(m.id), label: text('start.owes', { debtor: m.name, creditor: (m === a ? b : a).name }), selected: m === debtor })), extra: off })}`;
  } else if (members.length > 2) {
    mode = 'many';
    const fields = members.map(m => field({ id: `balance_${m.id}`, label: m.name, value: formatAmount(startOf(start, m.id)), extra: { autocomplete: 'off', ...off } })).join('\n');
    balance = `<p>${esc(text('start.intro_many'))}</p>
${fields}
<input type="hidden" id="balances" name="balances">
${leader({ label: text('start.sum'), valueHtml: '<span class="mono" id="start-sum" aria-live="polite">0.00</span>' })}
<p class="hint">${esc(text('start.sum_hint'))}</p>
<p class="field-error" id="balances-error" aria-live="polite" hidden></p>`;
  } else {
    mode = 'none';
    balance = `<p>${esc(text('start.alone'))}</p>\n${button({ label: text('start.members_link'), kind: 'secondary', href: `${base}${peoplePath(member)}` })}`;
  }
  const balanceCard = card({ body: balance });
  const lock = locked ? banner({ kind: 'info', text: text('start.locked') }) : '';
  const actions = locked ? '' : `<div class="form-actions">${button({ label: text('start.save'), type: 'submit' })}</div>`;
  const form = `<form id="start" class="page-cols" data-mode="${mode}" data-members="${esc(members.map(m => m.id).join(','))}"${attrsFor(language, { 'msg-saved': 'start.saved', 'msg-invalid': 'start.amount_invalid' })}>
<div class="col">\n${monthCard}\n</div>
<div class="col">\n${balanceCard}\n</div>
<div class="span-all">\n${lock}\n${bannerSlot()}\n${actions}\n</div>
</form>`;
  return below({ member, language, version, nav, title: text('start.title'), body: form, script: 'start.js' });
}

/** What is stored, who sees it, where it lies and how to get it out. `hasExport` says the export page exists. */
export function privacyPage({ member, language, version, nav, hasExport, base = '' }) {
  const text = key => t(language, key);
  const section = (title, body) => card({ title: text(title), body: `<p>${esc(text(body))}</p>` });
  const out = card({
    title: text('privacy.out_title'),
    body: `<p>${esc(text('privacy.out'))}</p>${hasExport ? `\n${button({ label: text('privacy.export_link'), kind: 'secondary', href: `${base}/more/export` })}` : ''}`,
  });
  return below({
    member, language, version, nav,
    title: text('privacy.title'),
    body: `<div class="page-cols">\n<div class="col">\n${section('privacy.stored_title', 'privacy.stored')}\n${section('privacy.who_title', 'privacy.who')}\n</div>\n<div class="col">\n${section('privacy.where_title', 'privacy.where')}\n${out}\n</div>\n</div>`,
  });
}
