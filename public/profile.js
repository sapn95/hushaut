// The profile page: saves the person's own details, and "this is not me",
// which detaches the address of this sign-in and leads to the welcome page.
import { report, send, showBanner, values } from './lib/form.js';
import { wireDialogs } from './people.js';

const form = document.getElementById('profile');

form?.addEventListener('submit', async event => {
  event.preventDefault();
  const result = await send(form, 'PUT', '/api/members/me', { ...values(form, ['name', 'short', 'language']), version: Number(form.dataset.version) });
  if (result.busy) return;
  if (result.status === 200) {
    // A reload shows the new name in the header and the rail, and the new
    // language, which the server picks from the stored member.
    location.assign('/more/profile?saved=1');
    return;
  }
  // Somebody else saved this profile first (a second sign-in of the same
  // person): what is typed here would overwrite it, so the page asks for a reload.
  if (result.status === 409 && result.data?.field === 'version') {
    showBanner(form, 'error', form.dataset.msgStale, { href: '', text: form.dataset.msgReload });
    return;
  }
  report(form, result);
});

wireDialogs();

const detach = document.getElementById('detach-form');

detach?.addEventListener('submit', async event => {
  event.preventDefault();
  const result = await send(detach, 'POST', '/api/members/detach', {});
  if (result.busy) return;
  if (result.status === 200) {
    location.assign('/welcome');
    return;
  }
  report(detach, result);
});
