// The page that manages chores and waste collection days: add, change, pause,
// delete and bring back. Every form is written by the server and sent by
// public/chores-manage.js, which quotes the version in `data-version`. The
// rotation is a list of the active members in order, with a tick for who is in
// it and two buttons to move a person up or down.
import { addDays, localDate } from '../../cal/zone.mjs';
import { KINDS, KIND_KEYS } from '../../cal/waste.mjs';
import { weekStart } from '../../cal/week.mjs';
import { t } from '../../i18n/index.mjs';
import { MAX_NAME, MAX_NOTE } from '../../store/chores.mjs';
import { MAX_LABEL } from '../../store/waste.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { bannerSlot, button, card, field, formAttrs } from './parts.mjs';
import { showDay } from './expenses.mjs';
import { ICONS, wasteName } from './chores-parts.mjs';

/** The rotation list of a form. `order` is the ids of the people in it, in order; the other active members follow, not ticked. */
function rotationList({ id, members, order, language }) {
  const active = members.filter(m => m.active === 1);
  const ticked = order.map(i => active.find(m => m.id === i)).filter(Boolean);
  const rest = active.filter(m => !order.includes(m.id));
  const items = [...ticked.map(m => [m, true]), ...rest.map(m => [m, false])].map(([m, on]) => `<li class="rotation-item" data-member="${m.id}">
<label class="rotation-pick"><input type="checkbox"${on ? ' checked' : ''}><span>${esc(m.name)}</span></label>
<button type="button" class="shop-tool" data-move="up" aria-label="${esc(t(language, 'chores.move_up', { name: m.name }))}">${icon(ICONS.up, 20)}</button>
<button type="button" class="shop-tool" data-move="down" aria-label="${esc(t(language, 'chores.move_down', { name: m.name }))}">${icon(ICONS.down, 20)}</button>
</li>`).join('\n');
  return `<fieldset class="rotation" name="members" id="members-${id}"><legend>${esc(t(language, 'chores.f_rotation'))}</legend>
<p class="hint">${esc(t(language, 'chores.f_rotation_hint'))}</p>
<ol class="rotation-list">
${items}
</ol>
<p class="field-error" id="members-${id}-error" aria-live="polite" hidden></p>
</fieldset>`;
}

/** The form of a chore: a new one (`chore` null) or the change of a stored one. */
function choreForm({ chore, members, language, weeks }) {
  const text = key => t(language, key);
  const id = chore ? `c${chore.id}` : 'cnew';
  const start = chore ? '' : field({
    id: `start-${id}`, name: 'start_week', label: text('chores.f_start'), options: weeks.map((w, i) => ({ value: w, label: `${text(i === 0 ? 'chores.start_this' : 'chores.start_next')} (${showDay(w, language)})`, selected: i === 0 })),
  });
  return `<form class="chore-form" data-kind="chore"${chore ? ` data-id="${chore.id}" data-version="${chore.version}"` : ''} novalidate${formAttrs(language)}>
${field({ id: `name-${id}`, name: 'name', label: text('chores.f_name'), value: chore?.name ?? '', extra: { maxlength: MAX_NAME, autocomplete: 'off', 'aria-required': 'true' } })}
${field({ id: `note-${id}`, name: 'note', label: text('chores.f_note'), value: chore?.note ?? '', extra: { maxlength: MAX_NOTE, autocomplete: 'off' } })}
${start}
${rotationList({ id, members, order: chore?.members ?? members.filter(m => m.active === 1).map(m => m.id), language })}
${bannerSlot()}
<div class="form-actions">${button({ label: chore ? text('chores.save') : text('chores.add'), type: 'submit' })}</div>
</form>`;
}

/** One chore of the list: what it is, the form to change it behind a disclosure, and pause and delete. */
function choreItem(chore, { members, language, weeks }) {
  const text = key => t(language, key);
  const names = chore.members.map(i => members.find(m => m.id === i)?.name).filter(Boolean).join(', ');
  const meta = [names ? t(language, 'chores.rotation_is', { names }) : text('chores.rotation_empty'), t(language, 'chores.starts', { week: showDay(chore.start_week, language) })];
  if (chore.paused) meta.unshift(text('chores.paused'));
  return `<li class="manage-item${chore.paused ? ' is-paused' : ''}" data-chore="${chore.id}" data-version="${chore.version}">
<div class="manage-head"><span class="chore-name">${esc(chore.name)}</span>${chore.paused ? `<span class="tag">${esc(text('chores.paused'))}</span>` : ''}</div>
${chore.note ? `<p class="chore-note">${esc(chore.note)}</p>` : ''}
<p class="hint">${esc(meta.join(' · '))}</p>
<details class="manage-edit"><summary class="btn btn-secondary">${esc(text('chores.edit'))}</summary>
${choreForm({ chore, members, language, weeks })}
<p class="hint">${esc(text('chores.edit_hint'))}</p>
</details>
<div class="btn-row">
<button type="button" class="btn btn-secondary" data-act="${chore.paused ? 'resume' : 'pause'}">${esc(text(chore.paused ? 'chores.resume' : 'chores.pause'))}</button>
<button type="button" class="btn btn-danger" data-act="remove">${esc(text('chores.delete'))}</button>
</div>
</li>`;
}

/** What a collection says about its rhythm. */
function rhythm(entry, language) {
  if (!entry.every_weeks) return showDay(entry.day, language, 'full');
  const every = entry.every_weeks === 1 ? t(language, 'waste.every_one') : t(language, 'waste.every_n', { n: entry.every_weeks });
  const from = t(language, 'waste.from', { day: showDay(entry.day, language, 'full') });
  return [every, from, entry.until_day ? t(language, 'waste.until', { day: showDay(entry.until_day, language, 'full') }) : ''].filter(Boolean).join(' · ');
}

/** The form of a collection entry. */
function wasteForm({ entry, language }) {
  const text = key => t(language, key);
  const id = entry ? `w${entry.id}` : 'wnew';
  const kind = entry?.kind ?? KINDS[0];
  return `<form class="waste-form" data-kind="waste"${entry ? ` data-id="${entry.id}" data-version="${entry.version}"` : ''} novalidate${formAttrs(language)}>
${field({ id: `kind-${id}`, name: 'kind', label: text('waste.f_kind'), options: KINDS.map(k => ({ value: k, label: t(language, KIND_KEYS[k]), selected: k === kind })) })}
<div class="waste-label"${kind === 'other' ? '' : ' hidden'}>${field({ id: `label-${id}`, name: 'label', label: text('waste.f_label'), value: entry?.label ?? '', extra: { maxlength: MAX_LABEL, autocomplete: 'off' } })}</div>
${field({ id: `day-${id}`, name: 'day', label: text('waste.f_day'), type: 'date', value: entry?.day ?? '', extra: { 'aria-required': 'true' } })}
${field({ id: `every-${id}`, name: 'every_weeks', label: text('waste.f_every'), type: 'number', value: entry?.every_weeks ?? '', hint: text('waste.f_every_hint'), extra: { min: 1, max: 52, inputmode: 'numeric' } })}
${field({ id: `until-${id}`, name: 'until_day', label: text('waste.f_until'), type: 'date', value: entry?.until_day ?? '' })}
${bannerSlot()}
<div class="form-actions">${button({ label: entry ? text('chores.save') : text('waste.add'), type: 'submit' })}</div>
</form>`;
}

function wasteItem(entry, { language }) {
  const text = key => t(language, key);
  return `<li class="manage-item" data-waste="${entry.id}" data-version="${entry.version}">
<div class="manage-head">${icon(ICONS.bin, 18)}<span class="chore-name">${esc(wasteName(entry, language))}</span></div>
<p class="hint">${esc(rhythm(entry, language))}</p>
<details class="manage-edit"><summary class="btn btn-secondary">${esc(text('chores.edit'))}</summary>
${wasteForm({ entry, language })}
</details>
<div class="btn-row"><button type="button" class="btn btn-danger" data-act="waste-remove">${esc(text('chores.delete'))}</button></div>
</li>`;
}

/**
 * The page. `chores` and `removedChores` are `list()` of the chores store (live and deleted),
 * `waste` and `removedWaste` the same for the collection entries.
 */
export function choresManagePage({ member, language, version, nav, timeZone, now, members, chores, removedChores, waste, removedWaste }) {
  const text = key => t(language, key);
  const week = weekStart(localDate(now, timeZone));
  const weeks = [week, addDays(week, 7)];
  const ctx = { members, language, weeks };
  const choreCard = card({
    title: text('chores.manage_chores'),
    body: `<ul class="manage" id="chore-items">${chores.map(c => choreItem(c, ctx)).join('\n')}</ul>
${chores.length === 0 ? `<p class="hint">${esc(text('chores.none'))}</p>` : ''}`,
  });
  const newCard = card({ title: text('chores.add_title'), body: choreForm({ chore: null, members, language, weeks }) });
  const restoreChores = removedChores.length === 0 ? '' : card({
    title: text('chores.deleted_title'),
    body: `<ul class="manage">${removedChores.map(c => `<li class="manage-item" data-chore="${c.id}" data-version="${c.version}"><div class="manage-head"><span class="chore-name">${esc(c.name)}</span></div><div class="btn-row"><button type="button" class="btn btn-secondary" data-act="restore">${esc(text('chores.restore'))}</button></div></li>`).join('\n')}</ul>`,
  });
  const wasteCard = card({
    title: text('waste.manage'),
    body: `<ul class="manage" id="waste-items">${waste.map(w => wasteItem(w, ctx)).join('\n')}</ul>${waste.length === 0 ? `<p class="hint">${esc(text('chores.waste_none'))}</p>` : ''}`,
  });
  const newWaste = card({ title: text('waste.add_title'), body: wasteForm({ entry: null, language }) });
  const restoreWaste = removedWaste.length === 0 ? '' : card({
    title: text('waste.deleted_title'),
    body: `<ul class="manage">${removedWaste.map(w => `<li class="manage-item" data-waste="${w.id}" data-version="${w.version}"><div class="manage-head"><span class="chore-name">${esc(wasteName(w, language))}</span></div><p class="hint">${esc(rhythm(w, language))}</p><div class="btn-row"><button type="button" class="btn btn-secondary" data-act="waste-restore">${esc(text('chores.restore'))}</button></div></li>`).join('\n')}</ul>`,
  });
  const body = `<div id="manage-root"${formAttrs(language)}>
<p class="sr-only" id="manage-status" role="status" aria-live="polite"></p>
${bannerSlot()}
<div class="page-cols">
<div class="col">
${choreCard}
${newCard}
${restoreChores}
</div>
<div class="col">
${wasteCard}
${newWaste}
${restoreWaste}
</div>
</div>
</div>`;
  return appPage({
    member, language, version, title: text('chores.manage_title'), current: 'more', header: { title: text('chores.manage_title'), back: '/chores' }, body, script: 'chores-manage.js', nav,
  });
}
