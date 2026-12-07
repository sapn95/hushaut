// The list of expenses: the "Deleted. Undo" line that follows a delete.
import { restoreExpense } from './expense-restore.js';

const undoBox = document.getElementById('undo-box');

document.getElementById('undo')?.addEventListener('click', () => {
  void restoreExpense(undoBox, Number(undoBox.dataset.id), Number(undoBox.dataset.version), undoBox.dataset.next);
});
