// The welcome page: "I am new" sends the person's name, short code and
// language, "I am Mara" binds this sign-in to a member who is in the list.
// Both go to the home page afterwards. The texts shown here come from the
// server, in the person's language: the forms' data attributes for the ones
// the page knows, and the answer's `error` for the rest.
import { registerServiceWorker } from './install.js';
import { report, send, values } from './lib/form.js';
import { autoShort } from './people.js';

registerServiceWorker();

const form = document.getElementById('welcome');

if (form) autoShort(form.querySelector('[name="name"]'), form.querySelector('[name="short"]'));

form?.addEventListener('submit', async event => {
  event.preventDefault();
  const result = await send(form, 'POST', '/api/members', values(form, ['name', 'short', 'language']));
  if (result.busy) return;
  // The member exists already: an earlier try went through and its answer was
  // lost on the way. The home page is where this form leads anyway.
  if (result.status === 201 || (result.status === 409 && result.data?.field === 'email')) {
    location.assign('/');
    return;
  }
  report(form, result);
});

const claim = document.getElementById('claim');

/**
 * Shows the confirm panel of member `id`, or the list again for `null`. The
 * choice is kept on the form, so the submit knows whom the person confirmed,
 * and the focus follows: to the question, and back to the button on "no".
 */
function choose(id) {
  claim.dataset.member = id === null ? '' : String(id);
  claim.querySelector('[data-picks]').hidden = id !== null;
  for (const panel of claim.querySelectorAll('[data-confirm]')) panel.hidden = panel.dataset.confirm !== String(id);
  const target = id === null
    ? claim.querySelector(`[data-pick="${claim.dataset.last}"]`)
    : claim.querySelector(`[data-confirm="${id}"] .claim-question`);
  target?.focus();
}

if (claim) {
  for (const pick of claim.querySelectorAll('[data-pick]')) {
    pick.addEventListener('click', () => {
      claim.dataset.last = pick.dataset.pick;
      choose(pick.dataset.pick);
    });
  }
  for (const back of claim.querySelectorAll('[data-back]')) back.addEventListener('click', () => choose(null));
  claim.addEventListener('submit', async event => {
    event.preventDefault();
    const member = Number(claim.dataset.member);
    if (!Number.isSafeInteger(member) || member < 1) return;
    const result = await send(claim, 'POST', '/api/members/claim', { member });
    if (result.busy) return;
    // This sign-in has a member already: an earlier try went through.
    if (result.status === 200 || (result.status === 409 && result.data?.field === 'email')) {
      location.assign('/');
      return;
    }
    report(claim, result);
  });
}
