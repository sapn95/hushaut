// The administration page: saves the household's name, invites a person,
// edits, promotes, deactivates and removes one, and adds and removes sign-in
// addresses. The server writes an id and a version on every form, never an
// address: an address is only the text of its row, and the only one this
// script ever sends is one the administrator typed into a field. Paths are
// the household's own; `call` (through `send`) puts the `/h/<id>` in front.
import { go } from './lib/api.js';
import { report, send, showBanner, values } from './lib/form.js';
import { autoShort, wireDialogs } from './people.js';

/** The page every success goes back to: the reload shows the new state and the notice. */
const DONE = '/more/admin?saved=1';

/** A whole number written by the server. Anything else is not sent anywhere. */
const whole = text => /^[1-9][0-9]{0,14}$/.test(String(text));

/**
 * Makes the call for `form`, and on success reloads the page. A 409 about the
 * version means somebody changed the person first, so the page asks for a
 * reload and does not offer to overwrite.
 */
async function change(form, method, path, body) {
  const result = await send(form, method, path, body);
  if (result.busy) return;
  if (result.status >= 200 && result.status < 300) {
    go(DONE);
    return;
  }
  if (result.status === 409 && result.data?.field === 'version') {
    showBanner(form, 'error', form.dataset.msgStale, { href: '', text: form.dataset.msgReload });
    return;
  }
  report(form, result);
}

/** The values of the named fields that the form has: a stay field a page does not carry is left out, which the store reads as "keep". */
const optional = (form, names) => values(form, names.filter(name => form.querySelector(`[name="${name}"]`)));

/** Runs `work` when the form is submitted, with the browser's own submit stopped. */
function onSubmit(form, work) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    await work(form);
  });
}

wireDialogs();

const household = document.getElementById('household');
if (household) onSubmit(household, form => change(form, 'PUT', '/api/household', values(form, ['name'])));

const invite = document.getElementById('invite');
if (invite) {
  autoShort(invite.querySelector('[name="name"]'), invite.querySelector('[name="short"]'));
  onSubmit(invite, async form => {
    const result = await send(form, 'POST', '/api/members/invite', { ...values(form, ['email', 'name', 'short', 'language', 'role']), ...optional(form, ['moved_in']) });
    if (result.busy) return;
    if (result.status === 201) go(DONE);
    else report(form, result);
  });
}

for (const form of document.querySelectorAll('form[data-attach]')) {
  onSubmit(form, f => {
    if (whole(f.dataset.attach)) return change(f, 'POST', `/api/members/${f.dataset.attach}/attach`, values(f, ['email']));
    return undefined;
  });
}

for (const form of document.querySelectorAll('form[data-edit]')) {
  onSubmit(form, f => {
    if (whole(f.dataset.edit)) return change(f, 'PUT', `/api/members/${f.dataset.edit}`, { ...values(f, ['name', 'short', 'language']), ...optional(f, ['moved_in', 'moved_out']), version: Number(f.dataset.version) });
    return undefined;
  });
}

for (const form of document.querySelectorAll('form[data-deactivate]')) {
  onSubmit(form, f => {
    if (whole(f.dataset.deactivate)) return change(f, 'POST', `/api/members/${f.dataset.deactivate}/active`, { active: false, version: Number(f.dataset.version) });
    return undefined;
  });
}

for (const form of document.querySelectorAll('form[data-remove]')) {
  onSubmit(form, f => (whole(f.dataset.remove) ? change(f, 'POST', `/api/members/${f.dataset.remove}/remove`, {}) : undefined));
}

for (const form of document.querySelectorAll('form[data-picture]')) {
  onSubmit(form, f => (whole(f.dataset.picture) ? change(f, 'DELETE', `/api/members/${f.dataset.picture}/picture`, {}) : undefined));
}

for (const form of document.querySelectorAll('form[data-signin]')) {
  onSubmit(form, f => (whole(f.dataset.signin) ? change(f, 'POST', `/api/signins/${f.dataset.signin}/remove`, {}) : undefined));
}

// The role and reactivate buttons sit in a row's form that only carries the notice of a refusal.
for (const form of document.querySelectorAll('form[data-person]')) {
  for (const button of form.querySelectorAll('[data-role]')) {
    button.addEventListener('click', () => {
      if (whole(form.dataset.person) && ['admin', 'member'].includes(button.dataset.role)) {
        change(form, 'POST', `/api/members/${form.dataset.person}/role`, { role: button.dataset.role, version: Number(form.dataset.version) });
      }
    });
  }
  for (const button of form.querySelectorAll('[data-active]')) {
    button.addEventListener('click', () => {
      if (whole(form.dataset.person)) change(form, 'POST', `/api/members/${form.dataset.person}/active`, { active: true, version: Number(form.dataset.version) });
    });
  }
}
