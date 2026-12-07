// The budgets page: reads one amount per category from the form and sends
// them with the month they hold from. An empty field means no budget (0).
// Each field carries the version of its category as the server saw it, which
// is how two people changing the same category are told apart. Amounts go
// through the shared money module, in whole Rappen. Only a category whose
// amount differs from what the page showed is sent: the page shows the budget
// of the current month, so an untouched category sent along with a later
// "holds from" month would be written there and undo a change planned for it.
import { go } from './lib/api.js';
import { clearErrors, fieldError, report, send, values } from './lib/form.js';
import { parseAmount } from './lib/money.js';

const form = document.getElementById('budgets');

/** The categories of the form, in the order it lists them. */
const categories = () => (form.dataset.categories ? form.dataset.categories.split(',') : []);

/** The field of a category. */
const amountField = category => form.querySelector(`[name="amount_${category}"]`);

/** What the form holds, changed fields only: `{ items }`, or `{ bad }` with the name of the first field that cannot be read. */
function readItems() {
  const items = [];
  for (const category of categories()) {
    const input = amountField(category);
    const typed = input.value.trim();
    const amount = typed === '' ? 0 : parseAmount(typed);
    if (amount === null) return { bad: `amount_${category}` };
    // `defaultValue` is the amount the server rendered, an empty one meaning no budget.
    const shown = input.defaultValue.trim() === '' ? 0 : parseAmount(input.defaultValue.trim());
    if (amount !== shown) items.push({ category, amount, version: Number(input.dataset.version) });
  }
  return { items };
}

if (form) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const read = readItems();
    if (read.bad) {
      clearErrors(form);
      fieldError(form, read.bad, form.dataset.msgInvalid);
      return;
    }
    // Nothing changed, so there is nothing to write: the server refuses an empty list.
    if (read.items.length === 0) {
      go('/budgets');
      return;
    }
    const result = await send(form, 'PUT', '/api/budgets', { month: values(form, ['month']).month.trim(), items: read.items });
    if (result.busy) return;
    if (result.status === 200) {
      go('/budgets?saved=1');
      return;
    }
    report(form, result);
  });
}
