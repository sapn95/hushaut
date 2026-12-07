// The form that adds an event and changes one. The server writes every field
// with its start value; public/calendar-form.js only reads the fields, hides
// what does not apply (the times of an all-day event, the end of a repetition
// that never ends) and sends the result.
import { t } from '../../i18n/index.mjs';
import { appPage, esc, icon } from './layout.mjs';
import { CATEGORIES } from '../../cal/categories.mjs';
import { bannerSlot, button, card, field } from './parts.mjs';
import { categoryIcon, categoryName } from './calendar-categories.mjs';

/** The texts the script shows, as data attributes of the form. */
function textAttrs(language) {
  const text = key => t(language, key);
  const pairs = {
    'msg-network': text('form.network'),
    // Own wording: an event that may or may not have been saved has to say so.
    'msg-timeout': text('cal.msg_timeout'),
    'msg-server': text('cal.msg_server'),
    'msg-expired': text('session.expired'),
    'msg-reload': text('session.reload'),
    'msg-stale': text('cal.stale'),
    'msg-save-anyway': text('cal.save_anyway'),
    // What a required field says when it is empty, the same words the server uses.
    'msg-title': text('error.event.title'),
    'msg-day': text('error.event.day'),
    'msg-time': text('error.event.time'),
  };
  return Object.entries(pairs).map(([name, value]) => ` data-${name}="${esc(value)}"`).join('');
}

const RECURRENCES = [
  ['none', 'cal.r_none'],
  ['weekly', 'cal.r_weekly'],
  ['monthly', 'cal.r_monthly'],
  ['yearly', 'cal.r_yearly'],
];

/**
 * The form page. `event` is the stored event for an edit, or undefined for a
 * new one. `members` is every member of the household; `day` is the day a new
 * event starts on.
 */
export function eventFormPage({ member, language, version, nav, base = '', event, members, day }) {
  const text = key => t(language, key);
  const editing = Boolean(event);
  const allDay = editing ? event.start_time === null : false;
  const chosen = new Set(event?.members ?? []);
  // Active people, and anybody the stored event already names, so that an edit keeps them.
  const rows = members.filter(m => m.active === 1 || chosen.has(m.id));
  const recurrence = event?.recurrence ?? 'none';
  const startDay = event?.start_day ?? day;
  const timeBox = body => `<div data-time${allDay ? ' hidden' : ''}>${body}</div>`;

  const category = event?.category ?? 'other';
  // The kinds are a row of choices that each show their icon, their name and their colour, so that none is hidden behind a select. The chosen one has a tick and a thicker edge: not the colour alone. The radio itself covers its label, so the whole choice is the tap target.
  const tick = icon('<path d="m5 12.5 4.5 4.5L19 7.5"></path>', 16);
  const choices = CATEGORIES.map(c => `<label class="cal-cat-choice cal-cat-${c}"><input type="radio" name="category" value="${c}"${c === category ? ' checked' : ''}><span class="cal-cat-face">${categoryIcon(c, 18)}<span class="cal-cat-name">${esc(categoryName(c, language))}</span><span class="cal-cat-tick" aria-hidden="true">${tick}</span></span></label>`).join('');
  const kind = `<fieldset class="field cal-cats" id="category" aria-describedby="category-error">
<legend>${esc(text('cal.f_category'))}</legend>
<div class="cal-cat-row">${choices}</div>
<p class="field-error" id="category-error" aria-live="polite" hidden></p>
</fieldset>`;
  const people = rows.map(m => `<label class="cal-check" for="member-${m.id}"><input type="checkbox" id="member-${m.id}" name="member_${m.id}"${chosen.has(m.id) ? ' checked' : ''}><span>${esc(m.name)}</span></label>`).join('\n');
  const left = card({
    body: `${field({ id: 'title', label: text('cal.f_title'), value: event?.title ?? '', extra: { maxlength: 80, autocomplete: 'off', 'aria-required': 'true' } })}
${kind}
<div class="field"><label class="cal-check" for="all_day"><input type="checkbox" id="all_day" name="all_day"${allDay ? ' checked' : ''}><span>${esc(text('cal.f_all_day'))}</span></label></div>
<div class="cal-pair">
${field({ id: 'start_day', label: text('cal.f_start'), type: 'date', value: startDay, extra: { 'aria-required': 'true' } })}
${timeBox(field({ id: 'start_time', label: text('cal.f_start_time'), type: 'time', value: event?.start_time ?? '18:00' }))}
</div>
<div class="cal-pair">
${field({ id: 'end_day', label: text('cal.f_end'), type: 'date', value: event?.end_day ?? startDay, extra: { 'aria-required': 'true' } })}
${timeBox(field({ id: 'end_time', label: text('cal.f_end_time'), type: 'time', value: event?.end_time ?? '19:00' }))}
</div>
${field({ id: 'place', label: text('cal.f_place'), value: event?.place ?? '', extra: { maxlength: 80, autocomplete: 'off' } })}
${field({ id: 'note', label: text('cal.f_note'), value: event?.note ?? '', extra: { maxlength: 200, autocomplete: 'off' } })}`,
  });
  const right = card({
    body: `<fieldset class="cal-members" id="members" name="members" aria-describedby="members-hint members-error">
<legend>${esc(text('cal.f_concerns'))}</legend>
${people}
<p class="hint" id="members-hint">${esc(text('cal.f_concerns_hint'))}</p>
<p class="field-error" id="members-error" aria-live="polite" hidden></p>
</fieldset>
${field({ id: 'recurrence', label: text('cal.f_repeat'), options: RECURRENCES.map(([value, key]) => ({ value, label: text(key), selected: value === recurrence })) })}
<div id="until-box"${recurrence === 'none' ? ' hidden' : ''}>${field({ id: 'recur_until', label: text('cal.f_until'), type: 'date', value: event?.recur_until ?? '' })}</div>`,
  });

  const form = `<form id="event-form" class="event-form" novalidate data-members="${rows.map(m => m.id).join(',')}"${editing ? ` data-id="${event.id}" data-version="${event.version}"` : ''}${textAttrs(language)}>
<div class="form-cols">
<div class="col">${left}</div>
<div class="col">${right}</div>
</div>
${bannerSlot()}
<div class="form-actions">
${button({ label: text('cal.cancel'), kind: 'quiet', href: editing ? `${base}/calendar/${event.id}` : `${base}/calendar` })}
${button({ label: text('cal.save'), kind: 'primary', type: 'submit' })}
</div>
</form>`;
  const title = text(editing ? 'cal.edit_title' : 'cal.new_title');
  return appPage({
    member,
    language,
    version,
    title,
    current: 'calendar',
    exact: false,
    header: { title, back: editing ? `/calendar/${event.id}` : '/calendar' },
    body: form,
    script: 'calendar-form.js',
    nav,
  });
}
