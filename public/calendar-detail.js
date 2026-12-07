// One event: the question before a delete, the restore of a deleted one, and
// leaving one day of a repeating event out or taking it back.
// The texts come from the data attributes of the forms.
import { go } from './lib/api.js';
import { clearErrors, report, send } from './lib/form.js';
import { restoreEvent } from './calendar-restore.js';

const dialog = document.getElementById('delete-dialog');
const deleteForm = document.getElementById('delete-form');
const restoreForm = document.getElementById('restore-form');
const skipDialog = document.getElementById('skip-dialog');
const skipForm = document.getElementById('skip-form');
const unskipForm = document.getElementById('unskip-form');

document.getElementById('delete-open')?.addEventListener('click', () => {
  // A banner from an earlier try must not greet the next one.
  clearErrors(deleteForm);
  dialog.showModal();
});

document.getElementById('delete-cancel')?.addEventListener('click', () => dialog.close());

deleteForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const result = await send(deleteForm, 'POST', `/api/events/${deleteForm.dataset.id}/remove`, { version: Number(deleteForm.dataset.version) });
  if (result.busy) return;
  if (result.status === 200) {
    go(deleteForm.dataset.next);
    return;
  }
  report(deleteForm, result);
});

restoreForm?.addEventListener('submit', event => {
  event.preventDefault();
  void restoreEvent(restoreForm, Number(restoreForm.dataset.id), Number(restoreForm.dataset.version), restoreForm.dataset.next);
});

document.getElementById('skip-open')?.addEventListener('click', () => {
  clearErrors(skipForm);
  skipDialog.showModal();
});

document.getElementById('skip-cancel')?.addEventListener('click', () => skipDialog.close());

/** Sends the call that leaves a day out, or takes it back, and goes to the day in the calendar. The reason is read from the field, never kept. */
async function sendDay(form, path, extra) {
  const result = await send(form, 'POST', path, { version: Number(form.dataset.version), day: form.dataset.day, ...extra });
  if (result.busy) return;
  if (result.status === 200) {
    go(form.dataset.next);
    return;
  }
  report(form, result);
}

skipForm?.addEventListener('submit', event => {
  event.preventDefault();
  void sendDay(skipForm, `/api/events/${skipForm.dataset.id}/skip`, { reason: document.getElementById('reason').value });
});

unskipForm?.addEventListener('submit', event => {
  event.preventDefault();
  void sendDay(unskipForm, `/api/events/${unskipForm.dataset.id}/unskip`, {});
});
