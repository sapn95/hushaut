// One expense: the question before a delete, and the restore of a deleted
// one. The texts come from the data attributes of the forms.
import { go } from './lib/api.js';
import { clearErrors, report, send } from './lib/form.js';
import { restoreExpense } from './expense-restore.js';

const dialog = document.getElementById('delete-dialog');
const deleteForm = document.getElementById('delete-form');
const restoreForm = document.getElementById('restore-form');

document.getElementById('delete-open')?.addEventListener('click', () => {
  // A banner from an earlier try must not greet the next one.
  clearErrors(deleteForm);
  dialog.showModal();
});

document.getElementById('delete-cancel')?.addEventListener('click', () => dialog.close());

deleteForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const result = await send(deleteForm, 'POST', `/api/expenses/${deleteForm.dataset.id}/remove`, { version: Number(deleteForm.dataset.version) });
  if (result.busy) return;
  if (result.status === 200) {
    go(deleteForm.dataset.next);
    return;
  }
  report(deleteForm, result);
});

restoreForm?.addEventListener('submit', event => {
  event.preventDefault();
  void restoreExpense(restoreForm, Number(restoreForm.dataset.id), Number(restoreForm.dataset.version), restoreForm.dataset.next);
});
