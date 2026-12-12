// The fixed costs that wait for an amount: each has a small form that sends the
// amount of the oldest due day. The server wrote the forms and every text.
import { go } from './lib/api.js';
import { clearErrors, fieldError, focusFirstInvalid, report, send, showBanner } from './lib/form.js';
import { parseAmount } from './lib/money.js';

for (const form of document.querySelectorAll('.wait-form')) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const amount = parseAmount(form.querySelector('[name="amount"]').value);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      clearErrors(form);
      fieldError(form, 'amount', form.dataset.msgAmount);
      focusFirstInvalid(form);
      return;
    }
    const result = await send(form, 'POST', `/api/repeating/${form.dataset.id}/confirm`, { version: Number(form.dataset.version), due_day: form.dataset.dueDay, amount });
    if (result.busy) return;
    if (result.status === 200 || result.status === 201) {
      // 201 is a new booking, 200 one that somebody else had made for this day first.
      go(`/repeating?booked=${result.status === 201 ? 1 : 0}`);
      return;
    }
    if (result.status === 409 && result.data?.field === 'version') {
      showBanner(form, 'error', form.dataset.msgStale, { href: '', text: form.dataset.msgReload ?? '' });
      return;
    }
    report(form, result);
  });
}
