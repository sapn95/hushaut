// The page that starts a household: the household's name and who the founder
// is in it. The call makes the household with the person as its
// administrator, and the answer says where it is. The texts shown here come
// from the server, in the browser's language: the form's data attributes for
// the ones the page knows, and the answer's `error` for the rest.
import { go } from './lib/api.js';
import { registerServiceWorker } from './install.js';
import { report, send, values } from './lib/form.js';
import { autoShort } from './people.js';

registerServiceWorker();

const form = document.getElementById('welcome');

if (form) autoShort(form.querySelector('[name="name"]'), form.querySelector('[name="short"]'));

form?.addEventListener('submit', async event => {
  event.preventDefault();
  const result = await send(form, 'POST', '/api/households', values(form, ['household', 'name', 'short', 'language']));
  if (result.busy) return;
  // The answer holds the id of the household that was made; its overview is
  // the first page of it. Anything but an id goes to the root, which chooses.
  if (result.status === 201) {
    const id = result.data?.household;
    go(Number.isSafeInteger(id) && id > 0 ? `/h/${id}/` : '/');
    return;
  }
  report(form, result);
});
