// The start page: reads the start month and the start balance from the form
// and sends them. With two members the balance is one amount and the choice
// of who owes whom; with more it is one signed amount per member, and the sum
// is shown while the person types. Amounts go through the shared money
// module, in whole Rappen.
import { clearErrors, fieldError, report, send, showBanner, values } from './lib/form.js';
import { formatSigned, parseAmount } from './lib/money.js';

const form = document.getElementById('start');

/**
 * Reads a signed amount: an optional sign (+, -, or the real minus sign) and
 * then what `parseAmount` reads. An empty text is 0, so a field left alone
 * means no debt. Returns whole Rappen, or null for something unreadable.
 */
function parseSigned(text) {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  const sign = /^[-−]/.test(trimmed) ? -1 : 1;
  const rest = /^[-+−]/.test(trimmed) ? trimmed.slice(1).trim() : trimmed;
  const amount = parseAmount(rest);
  return amount === null ? null : sign * amount;
}

/** The ids of the people whose balance the form asks for. */
const ids = () => (form.dataset.members ? form.dataset.members.split(',').map(Number) : []);

/** The field of a person's balance in the form with more than two. */
const balanceField = id => form.querySelector(`[name="balance_${id}"]`);

/** What the form holds as balances, `{ '<id>': Rappen }`, or the name of the first field that cannot be read. */
function readBalances() {
  const mode = form.dataset.mode;
  if (mode === 'two') {
    const [a, b] = ids();
    // Who owes whom is the choice below, so the amount itself has no sign.
    const text = form.querySelector('[name="amount"]').value.trim();
    const amount = text === '' ? 0 : parseAmount(text);
    if (amount === null) return { bad: 'amount' };
    const debtor = Number(form.querySelector('[name="debtor"]').value);
    const creditor = debtor === a ? b : a;
    return { balances: { [creditor]: amount, [debtor]: -amount } };
  }
  const balances = {};
  if (mode === 'many') {
    for (const id of ids()) {
      const amount = parseSigned(balanceField(id).value);
      if (amount === null) return { bad: `balance_${id}` };
      balances[id] = amount;
    }
  }
  return { balances };
}

/** Shows the sum of the amounts while the person types, in the form with more than two people. */
function showSum() {
  const out = document.getElementById('start-sum');
  if (!out) return;
  let sum = 0;
  for (const id of ids()) {
    const amount = parseSigned(balanceField(id).value);
    if (amount === null) {
      out.textContent = '?';
      return;
    }
    sum += amount;
  }
  out.textContent = formatSigned(sum);
}

if (form) {
  if (form.dataset.mode === 'many') {
    for (const id of ids()) balanceField(id).addEventListener('input', showSum);
    showSum();
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const read = readBalances();
    if (read.bad) {
      clearErrors(form);
      fieldError(form, read.bad, form.dataset.msgInvalid);
      return;
    }
    const result = await send(form, 'PUT', '/api/start', { start_month: values(form, ['start_month']).start_month.trim(), balances: read.balances });
    if (result.busy) return;
    if (result.status === 200) {
      showBanner(form, 'info', form.dataset.msgSaved);
      return;
    }
    // The server names the whole balance; the form with two people has it in the amount.
    if (result.data?.field === 'balances' && form.dataset.mode === 'two') result.data.field = 'amount';
    report(form, result);
  });
}
