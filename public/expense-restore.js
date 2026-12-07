// Brings a deleted expense back. The list ("Deleted. Undo") and the page of a
// deleted expense both do it, so the call and what follows it live here once.
import { go } from './lib/api.js';
import { report, send } from './lib/form.js';

/**
 * Sends the restore for expense `id`, which the page knew at `version`, from
 * a form or a box that holds the page's texts and a banner slot. A 200 goes
 * on to `next`; anything else is shown by `report`, so a stale version or a
 * month that has closed meanwhile says so in words.
 */
export async function restoreExpense(box, id, version, next) {
  const result = await send(box, 'POST', `/api/expenses/${id}/restore`, { version });
  if (result.busy) return;
  if (result.status === 200) {
    go(next);
    return;
  }
  report(box, result);
}
