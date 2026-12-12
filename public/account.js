// The account page: sends the payee details, or removes them. The server
// wrote the form and the texts; the page is loaded again after a call went
// through, so that what it shows is what is stored. The IBAN is typed and
// sent as it is; the server takes out the spaces.
import { go } from './lib/api.js';
import { clearErrors, report, send, showBanner, values } from './lib/form.js';

const form = document.getElementById('account-form');

const NAMES = ['iban', 'name', 'street', 'number', 'postal_code', 'town', 'country'];

/** A stale version is a 409 on `version`: the page says so and offers a reload. `target` is the form that shows the notice. */
function stale(result, target = form) {
  if (result.status !== 409 || result.data?.field !== 'version') return false;
  showBanner(target, 'error', target.dataset.msgStale, { text: target.dataset.msgReload, onClick: () => location.reload() });
  return true;
}

if (form) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearErrors(form);
    const result = await send(form, 'PUT', '/api/account', { version: Number(form.dataset.version), ...values(form, NAMES) });
    if (result.busy) return;
    if (result.status === 200) {
      go('/more/account?saved=1');
      return;
    }
    if (!stale(result)) report(form, result);
  });
  // Removing asks first, in a dialog of its own; only its confirm button sends the call.
  const dialog = document.getElementById('account-remove-dialog');
  const removeForm = document.getElementById('account-remove-form');
  const open = document.getElementById('account-remove');
  if (open && dialog && removeForm) {
    open.addEventListener('click', () => {
      // A notice from an earlier try must not greet the next one.
      clearErrors(removeForm);
      dialog.showModal();
    });
    document.getElementById('account-remove-cancel').addEventListener('click', () => dialog.close());
    removeForm.addEventListener('submit', async event => {
      event.preventDefault();
      const result = await send(removeForm, 'POST', '/api/account/remove', { version: Number(removeForm.dataset.version) });
      if (result.busy) return;
      if (result.status === 200) {
        go('/more/account?removed=1');
        return;
      }
      if (!stale(result, removeForm)) report(removeForm, result);
    });
  }
}
