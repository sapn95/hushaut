// The receipt on the expense page: a tap on the small photo shows it large in
// a dialog, and "remove receipt" asks first and then deletes the bytes for good.
// The large photo is loaded when the dialog opens, from the same address, so a
// page that is never tapped loads it once.
import { go } from './lib/api.js';
import { clearErrors, report, send } from './lib/form.js';

const viewer = document.getElementById('receipt-dialog');
const large = document.getElementById('receipt-large');
const confirm = document.getElementById('receipt-remove-dialog');
const removeForm = document.getElementById('receipt-remove-form');

document.getElementById('receipt-open')?.addEventListener('click', () => {
  if (!large.getAttribute('src')) large.setAttribute('src', large.dataset.src);
  viewer.showModal();
});
document.getElementById('receipt-close')?.addEventListener('click', () => viewer.close());
// A tap beside the photo, on the backdrop, closes it too.
viewer?.addEventListener('click', event => {
  if (event.target === viewer) viewer.close();
});

document.getElementById('receipt-remove-open')?.addEventListener('click', () => {
  // A banner from an earlier try must not greet the next one.
  clearErrors(removeForm);
  confirm.showModal();
});
document.getElementById('receipt-remove-cancel')?.addEventListener('click', () => confirm.close());

removeForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const result = await send(removeForm, 'DELETE', `/api/expenses/${removeForm.dataset.id}/receipt`, { version: Number(removeForm.dataset.version) });
  if (result.busy) return;
  if (result.status === 200) {
    go(removeForm.dataset.next);
    return;
  }
  report(removeForm, result);
});
