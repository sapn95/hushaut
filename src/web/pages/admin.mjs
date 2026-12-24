// The administration page of one household: its name, its people with their
// sign-in addresses, and the form that invites a person. It is the only page
// of the app that shows a sign-in address (ADR 0008), and only to an active
// administrator of that household; the route is flagged `admin: true` and the
// store that hands the addresses over checks the role once more.
//
// An address is only ever the text of its row. Every `data-` attribute on this
// page holds a member id, a sign-in id, a version or a name, never an address,
// so that the script has no reason to read one.
import { t } from '../../i18n/index.mjs';
import { appPage, avatarFace, esc } from './layout.mjs';
import { banner, bannerSlot, button, card, field, formAttrs } from './parts.mjs';

const languageOptions = selected => [
  { value: 'de', label: 'Deutsch', selected: selected === 'de' },
  { value: 'en', label: 'English', selected: selected === 'en' },
];

/** The form attributes a script needs: the texts of form.js and the stale notice of this page. */
const attrsFor = language => `${formAttrs(language)} data-msg-stale="${esc(t(language, 'admin.stale'))}"`;

/**
 * A dialog that asks before a change. `body` is HTML put between the text and
 * the banner (the edit form's fields); `danger` picks the red confirm button.
 * The form carries the data attributes the script reads (`formData`).
 */
function dialog({ id, language, title, text, confirm, body = '', formData = '', danger = true }) {
  return `<dialog class="dialog" id="${esc(id)}" aria-labelledby="${esc(id)}-title">
<form id="${esc(id)}-form"${formData}${attrsFor(language)}>
<h2 class="dialog-title" id="${esc(id)}-title">${esc(title)}</h2>
${text ? `<p>${esc(text)}</p>\n` : ''}${body}
${bannerSlot()}
<div class="dialog-actions">
<button type="button" class="btn btn-secondary" data-close="${esc(id)}">${esc(t(language, 'admin.cancel'))}</button>
<button type="submit" class="btn ${danger ? 'btn-danger-fill' : 'btn-primary'}">${esc(confirm)}</button>
</div>
</form>
</dialog>`;
}

/** One sign-in of a person: the address as text, and the button that removes it. */
function signIn(entry, { person, language, last }) {
  // The store refuses the actor's own last address (error.member.self), so the page does not offer it.
  if (last) return `<li class="signin"><span class="signin-address">${esc(entry.address)}</span></li>`;
  const label = t(language, 'admin.for_person', { action: t(language, 'admin.sign_in_remove'), name: person.name });
  return `<li class="signin"><span class="signin-address">${esc(entry.address)}</span> <button type="button" class="btn btn-quiet" data-open="signin-${esc(entry.id)}" aria-label="${esc(label)}">${esc(t(language, 'admin.sign_in_remove'))}</button></li>`;
}

/** The form that adds an address to an active person (a second one when they have one). */
function addAddress(person, { language }) {
  return `<form class="signin-add" data-attach="${esc(person.id)}"${attrsFor(language)}>
${field({ id: `attach-${person.id}-email`, name: 'email', label: t(language, 'admin.address'), type: 'email', extra: { required: true, maxlength: 254, autocomplete: 'off', autocapitalize: 'none', spellcheck: false } })}
${bannerSlot()}
${button({ label: t(language, 'admin.sign_in_add'), type: 'submit', kind: 'secondary' })}
</form>`;
}

/** The buttons of a person's row: edit, role, deactivate or reactivate, remove. The form is only there to carry the notice of a refusal. */
function actions(person, { me, language, removable }) {
  const text = key => t(language, key);
  const label = key => t(language, 'admin.for_person', { action: text(key), name: person.name });
  const open = (key, id) => button({ label: text(key), kind: 'quiet', extra: { 'data-open': id, 'aria-label': label(key) } });
  const role = person.role === 'admin' ? 'member' : 'admin';
  const roleKey = person.role === 'admin' ? 'admin.make_member' : 'admin.make_admin';
  const buttons = [
    open('admin.edit', `edit-${person.id}`),
    // One click on the own row would take the administrator's own access away with no question asked, so the button is left out there. Another administrator changes the role.
    person.active && person.id !== me.id ? button({ label: text(roleKey), kind: 'quiet', extra: { 'data-role': role, 'aria-label': label(roleKey) } }) : '',
    person.id === me.id ? '' : person.active ? open('admin.deactivate', `deactivate-${person.id}`) : button({ label: text('admin.reactivate'), kind: 'quiet', extra: { 'data-active': 'true', 'aria-label': label('admin.reactivate') } }),
    // An administrator can take a picture away, never put one there: it is the person's own.
    person.picture ? open('admin.picture_remove', `picture-${person.id}`) : '',
    removable ? open('admin.remove', `remove-${person.id}`) : '',
  ].filter(Boolean).join('\n');
  return `<form class="person-actions" data-person="${esc(person.id)}" data-version="${esc(person.version)}"${attrsFor(language)}>
${buttons}
${bannerSlot()}
</form>`;
}

/** One person: mark, name, role, state, sign-ins and the forms and buttons to change them. */
function personRow(person, context) {
  const { me, language } = context;
  const text = (key, values) => t(language, key, values);
  const entries = person.signIns.map(entry => signIn(entry, { person, language, last: person.id === me.id && person.signIns.length === 1 })).join('\n');
  const signIns = person.signIns.length
    ? `<ul class="signins">\n${entries}\n</ul>`
    : `<p class="hint">${esc(text('admin.no_sign_in'))}</p>`;
  const state = [
    text(person.role === 'admin' ? 'admin.role_admin' : 'admin.role_member'),
    person.active ? '' : text('admin.inactive'),
    person.moved_in ? text('admin.stay_in', { day: person.moved_in }) : '',
    person.moved_out ? text('admin.stay_out', { day: person.moved_out }) : '',
  ].filter(Boolean);
  return `<li class="person admin-person">
<span class="avatar" aria-hidden="true">${avatarFace({ member: person, language, base: context.base })}</span>
<span class="person-main"><span class="person-name">${esc(person.name)}${person.id === me.id ? ` <span class="person-you">(${esc(text('admin.you'))})</span>` : ''}</span><span class="person-meta"><span>${esc(text('admin.short_label', { short: person.short }))}</span>${state.map(s => `<span>${esc(s)}</span>`).join('')}</span></span>
${signIns}
${person.active ? addAddress(person, context) : ''}
${actions(person, context)}
</li>`;
}

/** The dialogs of one person: edit, deactivate, remove, and one per sign-in. None holds an address. */
function personDialogs(person, { me, language, removable }) {
  const text = (key, values) => t(language, key, values);
  const edit = dialog({
    id: `edit-${person.id}`,
    language,
    title: text('admin.edit_title', { name: person.name }),
    confirm: text('admin.household_save'),
    danger: false,
    formData: ` data-edit="${esc(person.id)}" data-version="${esc(person.version)}"`,
    body: [
      field({ id: `edit-${person.id}-name`, name: 'name', label: text('admin.name'), value: person.name, extra: { required: true, maxlength: 40, autocomplete: 'off' } }),
      field({ id: `edit-${person.id}-short`, name: 'short', label: text('admin.short'), hint: text('admin.short_hint'), value: person.short, extra: { required: true, minlength: 2, maxlength: 3, autocapitalize: 'characters', autocomplete: 'off' } }),
      field({ id: `edit-${person.id}-language`, name: 'language', label: text('admin.language'), options: languageOptions(person.language) }),
      field({ id: `edit-${person.id}-moved_in`, name: 'moved_in', label: text('admin.moved_in'), type: 'date', value: person.moved_in ?? '', hint: text('admin.moved_in_hint') }),
      field({ id: `edit-${person.id}-moved_out`, name: 'moved_out', label: text('admin.moved_out'), type: 'date', value: person.moved_out ?? '', hint: text('admin.moved_out_hint') }),
    ].join('\n'),
  });
  const deactivate = person.active && person.id !== me.id ? dialog({
    id: `deactivate-${person.id}`,
    language,
    title: text('admin.deactivate_title', { name: person.name }),
    text: text('admin.deactivate_text', { name: person.name }),
    confirm: text('admin.deactivate'),
    formData: ` data-deactivate="${esc(person.id)}" data-version="${esc(person.version)}"`,
  }) : '';
  const remove = removable ? dialog({
    id: `remove-${person.id}`,
    language,
    title: text('admin.remove_title', { name: person.name }),
    text: text('admin.remove_text', { name: person.name }),
    confirm: text('admin.remove_confirm'),
    formData: ` data-remove="${esc(person.id)}"`,
  }) : '';
  const picture = person.picture ? dialog({
    id: `picture-${person.id}`,
    language,
    title: text('admin.picture_remove_title', { name: person.name }),
    text: text('admin.picture_remove_text', { name: person.name }),
    confirm: text('admin.picture_remove'),
    formData: ` data-picture="${esc(person.id)}"`,
  }) : '';
  const signIns = (person.id === me.id && person.signIns.length === 1 ? [] : person.signIns).map(entry => dialog({
    id: `signin-${entry.id}`,
    language,
    title: text('admin.sign_in_remove_title', { name: person.name }),
    text: text('admin.sign_in_remove_text'),
    confirm: text('admin.sign_in_remove'),
    formData: ` data-signin="${esc(entry.id)}"`,
  })).join('\n');
  return [edit, deactivate, picture, remove, signIns].filter(Boolean).join('\n');
}

/**
 * The page. `people` is what `members.adminList()` returns (the one store call
 * that carries addresses), `household` is `{ id, name }`, `used` the ids of
 * people who appear in a booking or the start balance, and `saved` shows the
 * notice after a change. `base` is the household's path prefix, `/h/<id>`.
 * Only an administrator reaches this: the route and the store both check it.
 */
export function adminPage({ member, language, version, nav, base, household, people, used = new Set(), saved = false }) {
  const text = (key, values) => t(language, key, values);
  const ordered = [...people].sort((a, b) => Number(b.active) - Number(a.active) || a.id - b.id);
  // Removal is offered for nobody with a sign-in, nobody in a booking and not for oneself. The store decides in the end.
  const context = person => ({ me: member, language, base, removable: person.id !== member.id && person.signIns.length === 0 && !used.has(person.id) });
  const rows = ordered.map(person => personRow(person, context(person))).join('\n');
  const notice = saved ? `${banner({ kind: 'info', text: text('admin.saved') })}\n` : '';
  const householdCard = card({
    title: text('admin.household_title'),
    body: `<form id="household"${attrsFor(language)}>
${field({ id: 'household-name', name: 'name', label: text('admin.household_name'), value: household.name, extra: { required: true, maxlength: 40, autocomplete: 'off' } })}
${bannerSlot()}
${button({ label: text('admin.household_save'), type: 'submit' })}
</form>`,
  });
  const peopleCard = card({ title: text('admin.people_title'), body: `<ul class="people">\n${rows}\n</ul>` });
  const inviteCard = card({
    title: text('admin.invite_title'),
    body: `<p>${esc(text('admin.invite_intro'))}</p>
<form id="invite"${attrsFor(language)}>
${field({ id: 'invite-email', name: 'email', label: text('admin.address'), type: 'email', extra: { required: true, maxlength: 254, autocomplete: 'off', autocapitalize: 'none', spellcheck: false } })}
${field({ id: 'invite-name', name: 'name', label: text('admin.name'), extra: { required: true, maxlength: 40, autocomplete: 'off' } })}
${field({ id: 'invite-short', name: 'short', label: text('admin.short'), hint: text('admin.short_hint'), extra: { required: true, minlength: 2, maxlength: 3, autocapitalize: 'characters', autocomplete: 'off', 'data-taken': people.map(p => p.short).join(',') } })}
${field({ id: 'invite-language', name: 'language', label: text('admin.language'), options: languageOptions(language) })}
${field({ id: 'invite-moved_in', name: 'moved_in', label: text('admin.moved_in'), type: 'date', hint: text('admin.moved_in_hint') })}
${field({ id: 'invite-role', name: 'role', label: text('admin.role'), options: [{ value: 'member', label: text('admin.role_member'), selected: true }, { value: 'admin', label: text('admin.role_admin') }] })}
${bannerSlot()}
${button({ label: text('admin.invite_submit'), type: 'submit' })}
</form>`,
  });
  const dialogs = ordered.map(person => personDialogs(person, context(person))).filter(Boolean).join('\n');
  return appPage({
    member, language, version, nav, base,
    title: text('admin.title'),
    current: 'more',
    header: { title: text('admin.title'), back: `${base}/more` },
    body: `${notice}<p class="hint">${esc(text('admin.intro'))}</p>
<div class="page-cols">
<div class="col">
${householdCard}
${inviteCard}
</div>
<div class="col">
${peopleCard}
</div>
</div>
${dialogs}`,
    script: 'admin.js',
  });
}
