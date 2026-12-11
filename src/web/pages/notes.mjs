// The household notes page: the text as it is, who changed it last and when,
// and the form to change it. The text is plain: it is written into the page
// escaped, with its line breaks kept by the stylesheet, and nothing in it is
// turned into a link or markup. It may hold a password, so the page says who
// sees it and where it goes. public/notes.js sends the save, and on a stale
// version shows the stored text next to the person's own.
import { t } from '../../i18n/index.mjs';
import { appPage, esc } from './layout.mjs';
import { banner, bannerSlot, button, card, formAttrs } from './parts.mjs';
import { formatDate } from './dates.mjs';

/** The page. `notes` is `stores.notes.get()`, `members` the household's members. */
export function notesPage({ member, language, version, nav, timeZone, notes, members }) {
  const text = key => t(language, key);
  const by = members.find(m => m.id === notes.updated_by)?.name;
  const last = notes.updated_at
    ? t(language, 'notes.last', { name: by ?? t(language, 'home.someone'), when: formatDate(new Date(notes.updated_at), language, timeZone, 'rowTime') })
    : text('notes.never');
  const shown = notes.body
    ? `<div class="notes-text" id="notes-text">${esc(notes.body)}</div>`
    : `<p class="hint" id="notes-text">${esc(text('notes.empty'))}</p>`;
  const view = card({ title: text('notes.title'), body: `${shown}\n<p class="hint" id="notes-last">${esc(last)}</p>` });
  // `method="post"`: a submit before the script runs (or with no script) must not put the text into the address, where history and logs keep it. The route answers a POST with 404 and writes nothing.
  // The textarea has no native maxlength (it counts UTF-16 units, the store counts characters; the store refuses too much). One newline follows the start tag, because the HTML parser drops the first one and a stored text may begin with one.
  const form = `<form id="notes-form" method="post" data-version="${notes.version}" novalidate${formAttrs(language)}
 data-msg-stale="${esc(text('notes.stale'))}" data-msg-saved="${esc(text('notes.saved'))}" data-msg-last="${esc(text('notes.last_meanwhile'))}" data-msg-empty="${esc(text('notes.empty'))}">
${bannerSlot()}
<div class="field">
<label for="body">${esc(text('notes.f_body'))}</label>
<textarea id="body" name="body" rows="12" aria-describedby="body-hint body-error" spellcheck="true">
${esc(notes.body)}</textarea>
<p class="hint" id="body-hint">${esc(text('notes.f_hint'))}</p>
<p class="field-error" id="body-error" aria-live="polite" hidden></p>
</div>
<div class="notes-current" id="notes-current" hidden>
<label for="current-body">${esc(text('notes.current'))}</label>
<textarea id="current-body" rows="8" readonly></textarea>
</div>
<div class="form-actions">${button({ label: text('notes.save'), type: 'submit' })}</div>
</form>`;
  const edit = card({ title: text('notes.edit_title'), body: `${form}\n${banner({ kind: 'info', text: text('notes.privacy') })}` });
  return appPage({
    member, language, version, title: text('notes.title'), current: 'more', header: { title: text('notes.title'), back: '/more' },
    body: `<div class="page-cols">\n<div class="col">\n${view}\n</div>\n<div class="col">\n${edit}\n</div>\n</div>`, script: 'notes.js', nav,
  });
}
