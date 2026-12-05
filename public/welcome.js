// The welcome form: sends the person's name, short code and language to the
// server, then goes to the home page. Texts that are shown here come from the
// server, in the person's language: the form's data attributes for the three
// the page knows, and the answer's `error` for the rest.
import { registerServiceWorker } from './install.js';

registerServiceWorker();

const form = document.getElementById('welcome');
const status = document.getElementById('status');

/** Shows `text` under the form. */
function say(text) {
  status.textContent = text;
}

/** With a 401 Access has ended the session; the only way on is a reload, which sends the person to the sign-in. */
function sessionExpired() {
  say(`${form.dataset.expired} `);
  const link = document.createElement('a');
  link.href = '';
  link.textContent = form.dataset.reload;
  status.append(link);
}

form?.addEventListener('submit', async event => {
  event.preventDefault();
  say('');
  const body = JSON.stringify({ name: form.name.value, short: form.short.value, language: form.language.value });
  let res;
  try {
    // X-Requested-With makes Access answer an expired session with 401
    // instead of a redirect to its login page, which fetch could not show.
    res = await fetch('/api/members', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
      body,
    });
  } catch {
    say(form.dataset.network);
    return;
  }
  if (res.status === 201) {
    location.assign('/');
    return;
  }
  if (res.status === 401) {
    sessionExpired();
    return;
  }
  let answer = null;
  try {
    answer = await res.json();
  } catch {
    // Not JSON: an error page from something in front of the app.
  }
  // The member exists already: an earlier try went through and its answer was
  // lost on the way. The home page is where this form leads anyway.
  if (res.status === 409 && answer?.field === 'email') {
    location.assign('/');
    return;
  }
  say(answer?.error ?? form.dataset.network);
});
