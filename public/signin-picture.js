// The switch of the sign-in picture on the profile page. The picture itself is
// fetched by the server, never by this script: the page only says whether the
// person wants it.
import { go } from './lib/api.js';
import { report, send } from './lib/form.js';

const form = document.getElementById('signin-picture-form');

form?.addEventListener('submit', async event => {
  event.preventDefault();
  const result = await send(form, 'PUT', '/api/picture/signin', { enabled: form.querySelector('[name="enabled"]').checked === true });
  if (result.busy) return;
  if (result.status === 200) {
    go('/more/profile?saved=1');
    return;
  }
  report(form, result);
});
