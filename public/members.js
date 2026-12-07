// The members page: adds a person, and removes one after a confirm dialog.
// The store has the last word on a removal, and its refusal is shown in the
// dialog.
import { report, send, values } from './lib/form.js';
import { autoShort, wireDialogs } from './people.js';

const add = document.getElementById('add');

if (add) {
  autoShort(add.querySelector('[name="name"]'), add.querySelector('[name="short"]'));
  add.addEventListener('submit', async event => {
    event.preventDefault();
    const result = await send(add, 'POST', '/api/members/add', values(add, ['name', 'short', 'language']));
    if (result.busy) return;
    if (result.status === 201) {
      location.assign('/more/members');
      return;
    }
    report(add, result);
  });
}

wireDialogs();

for (const form of document.querySelectorAll('form[data-remove]')) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    // The server wrote the id; a value that is not a whole number is not sent anywhere.
    if (!/^[1-9][0-9]{0,14}$/.test(form.dataset.remove)) return;
    const result = await send(form, 'POST', `/api/members/${form.dataset.remove}/remove`, {});
    if (result.busy) return;
    if (result.status === 200) {
      location.assign('/more/members');
      return;
    }
    report(form, result);
  });
}
