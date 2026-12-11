// The month close page: two questions, each sent to the API with the month the
// page showed. That month is the version of the write: when somebody closed
// it in the meantime, the server answers 409 and the page says so.
import { go } from './lib/api.js';
import { clearErrors, report, send } from './lib/form.js';

/** Wires one question: the button that opens it, its cancel button and its form. */
function wire({ id, path, next }) {
  const dialog = document.getElementById(`${id}-dialog`);
  const form = document.getElementById(`${id}-form`);
  if (!dialog || !form) return;
  document.getElementById(`${id}-open`)?.addEventListener('click', () => {
    // A banner from an earlier try must not greet the next one.
    clearErrors(form);
    dialog.showModal();
  });
  document.getElementById(`${id}-cancel`)?.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const result = await send(form, 'POST', path, { month: form.dataset.month });
    if (result.busy) return;
    if (result.status === 200) {
      go(next);
      return;
    }
    report(form, result);
  });
}

wire({ id: 'close', path: '/api/close', next: '/close?closed=1' });
wire({ id: 'reopen', path: '/api/reopen', next: '/close?reopened=1' });
