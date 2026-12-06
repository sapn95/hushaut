// The welcome form: sends the person's name, short code and language to the
// server, then goes to the home page. The texts shown here come from the
// server, in the person's language: the form's data attributes for the ones
// the page knows, and the answer's `error` for the rest.
import { registerServiceWorker } from './install.js';
import { report, send, values } from './lib/form.js';

registerServiceWorker();

const form = document.getElementById('welcome');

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
