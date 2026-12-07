// Brings a deleted event back. The month view ("Deleted. Undo") and the page
// of a deleted event both do it, so the call lives here once. It has the same
// ten lines as expense-restore.js for another address: that helper belongs to
// the expense pages and stays as it is.
import { go } from './lib/api.js';
import { report, send } from './lib/form.js';

/**
 * Sends the restore for event `id`, which the page knew at `version`, from a
 * form or a box that holds the page's texts and a banner slot. A 200 goes on
 * to `next`; anything else is shown by `report`, so a stale version says so.
 */
export async function restoreEvent(box, id, version, next) {
  const result = await send(box, 'POST', `/api/events/${id}/restore`, { version });
  if (result.busy) return;
  if (result.status === 200) {
    go(next);
    return;
  }
  report(box, result);
}

const undoBox = document.getElementById('undo-box');

document.getElementById('undo')?.addEventListener('click', () => {
  void restoreEvent(undoBox, Number(undoBox.dataset.id), Number(undoBox.dataset.version), undoBox.dataset.next);
});
