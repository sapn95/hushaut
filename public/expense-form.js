// The form for a new or an edited expense. The server wrote every field and
// a start value for the preview. This script keeps the preview current with
// computeShares, the same function the server checks the booking with, and
// sends the booking. It reads the fields, never keeps a copy of them: what is
// on screen is what is sent.
import { go } from './lib/api.js';
import { clearErrors, clientId, fieldError, focusFirstInvalid, report, resetClientId, send, showBanner } from './lib/form.js';
import { formatAmount, parseAmount } from './lib/money.js';
import { computeShares } from './lib/split.js';

const MODES = ['equal', 'percent', 'fixed'];

const form = document.getElementById('expense-form');
const box = document.getElementById('split');

const byId = id => document.getElementById(id);
const ids = form ? form.dataset.members.split(',').map(Number) : [];
const viewer = form ? Number(form.dataset.viewer) : 0;
// With two people the form is simpler: percent has a slider, and the person
// who is not the viewer follows or takes the rest.
const two = ids.length === 2;
// An edit of a fixed split keeps the person who took the rest.
const storedRest = form?.dataset.rest ? Number(form.dataset.rest) : null;
let mode = box?.dataset.mode;

const nameOf = id => byId(`row-${id}`).dataset.name;

/** Fills the `{placeholders}` of a text the server sent. */
const fill = (template, values) => template.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole));

/** The people who take part. With two people and a percent or fixed split both do, and the checkboxes are out of play. */
function participants() {
  if (two && mode !== 'equal') return ids;
  return ids.filter(id => byId(`part-${id}`).checked);
}

/** Who takes what is left of a fixed split: the stored person on an edit, the other one of two, the payer, else the last. */
function restOf(chosen, paidBy) {
  if (storedRest !== null && chosen.includes(storedRest)) return storedRest;
  if (two) return chosen.find(id => id !== viewer) ?? chosen[0];
  return chosen.includes(paidBy) ? paidBy : chosen.at(-1);
}

/** A whole percentage as typed, or NaN, which the split module refuses. */
const toPercent = text => (/^\s*[0-9]{1,3}\s*$/.test(text) ? Number(text) : Number.NaN);

/** An amount typed in a fixed split. Empty means nothing; what cannot be read is null, which the split module refuses. */
const toTyped = text => (text.trim() === '' ? 0 : parseAmount(text));

function readSplit(chosen, paidBy) {
  if (mode === 'percent') {
    return { mode, members: chosen, percent: Object.fromEntries(chosen.map(id => [id, toPercent(byId(`percent-${id}`).value)])) };
  }
  if (mode === 'fixed') {
    const rest = restOf(chosen, paidBy);
    return { mode, members: chosen, rest, fixed: Object.fromEntries(chosen.filter(id => id !== rest).map(id => [id, toTyped(byId(`fixed-${id}`).value)])) };
  }
  return { mode: 'equal', members: chosen };
}

/** What the form sends, as it stands. */
function collect() {
  const paidBy = Number(byId('paid_by').value);
  return {
    amount: parseAmount(byId('amount').value),
    purpose: byId('purpose').value,
    day: byId('day').value,
    category: byId('category').value,
    paid_by: paidBy,
    split: readSplit(participants(), paidBy),
  };
}

/** The row controls that depend on who takes part and who takes the rest. */
function syncRows() {
  const chosen = participants();
  const rest = mode === 'fixed' ? restOf(chosen, Number(byId('paid_by').value)) : null;
  for (const id of ids) {
    const part = byId(`part-${id}`);
    // With two people and no equal split there is nothing to choose.
    part.hidden = two && mode !== 'equal';
    part.disabled = two && mode !== 'equal';
    byId(`percent-${id}`).disabled = !chosen.includes(id);
    byId(`fixed-${id}`).disabled = !chosen.includes(id);
    byId(`fixed-${id}`).hidden = id === rest;
    byId(`rest-${id}`).hidden = id !== rest;
  }
}

/** Shows a warning under the split, or takes it away. The split is marked invalid only while a warning stands. */
function warn(text) {
  const slot = byId('split-error');
  slot.textContent = text ?? '';
  slot.hidden = !text;
  if (!text) box.removeAttribute('aria-invalid');
}

/** The text for a split the shared module refuses. */
function warning(key) {
  const text = form.dataset;
  if (key === 'error.split.percent_sum') return text.msgPercentSum;
  if (key === 'error.split.fixed_over') return text.msgFixedOver;
  if (key === 'error.split.members') return text.msgMembers;
  return text.msgSplit;
}

/** Works the preview out: each share, the rest, and who owes whom. */
function render() {
  const body = collect();
  const chosen = body.split.members;
  warn(null);
  for (const id of ids) {
    byId(`preview-${id}`).hidden = true;
    byId(`owes-${id}`).hidden = true;
    byId(`rest-${id}`).textContent = '\u2013';
  }
  byId('owes-none').hidden = true;
  const hasAmount = Number.isSafeInteger(body.amount) && body.amount > 0;
  byId('preview-hint').hidden = hasAmount;
  if (!hasAmount) return;
  const result = computeShares({ amount: body.amount, paidBy: body.paid_by, split: body.split });
  if (!result.ok) {
    warn(warning(result.key));
    return;
  }
  const text = form.dataset;
  const amountOf = new Map(result.shares.map(s => [s.member, s.amount]));
  for (const id of chosen) {
    byId(`preview-${id}`).hidden = false;
    byId(`share-${id}`).textContent = formatAmount(amountOf.get(id));
  }
  if (mode === 'fixed') {
    const rest = restOf(chosen, body.paid_by);
    byId(`rest-${rest}`).textContent = fill(text.tRest, { amount: formatAmount(amountOf.get(rest)) });
  }
  let anyone = false;
  for (const { member, amount } of result.shares) {
    if (member === body.paid_by || amount === 0) continue;
    anyone = true;
    const line = byId(`owes-${member}`);
    const sentence = body.paid_by === viewer
      ? fill(text.tOwesYou, { name: nameOf(member), amount: formatAmount(amount) })
      : member === viewer
        ? fill(text.tYouOwe, { name: nameOf(body.paid_by), amount: formatAmount(amount) })
        : fill(text.tOwes, { debtor: nameOf(member), creditor: nameOf(body.paid_by), amount: formatAmount(amount) });
    line.textContent = sentence;
    line.hidden = false;
  }
  if (!anyone) {
    byId('owes-none').textContent = text.tNobody;
    byId('owes-none').hidden = false;
  }
}

function update() {
  syncRows();
  render();
}

/** With two people the other percentage follows: 100 minus the one just set. */
function followPercent(changed) {
  const other = ids.find(id => id !== changed);
  const value = toPercent(byId(`percent-${changed}`).value);
  if (Number.isInteger(value) && value <= 100) byId(`percent-${other}`).value = String(100 - value);
  const slider = byId('slider');
  const mine = toPercent(byId(`percent-${viewer}`).value);
  if (slider && Number.isInteger(mine) && mine <= 100) slider.value = String(mine);
}

function chooseMode(next) {
  mode = next;
  box.dataset.mode = next;
  for (const m of MODES) byId(`mode-${m}`).setAttribute('aria-pressed', String(m === next));
  update();
}

/**
 * What is missing or cannot be booked, as `[field name, text]` in the order
 * of the page, so that the person sees every problem after one press of
 * Save and the first one gets the focus. The server checks all of it again;
 * this saves the round trips of finding the errors one at a time.
 */
function problems(body) {
  const text = form.dataset;
  const found = [];
  if (!Number.isSafeInteger(body.amount) || body.amount <= 0) found.push(['amount', text.msgAmount]);
  if (body.purpose.trim() === '') found.push(['purpose', text.msgPurpose]);
  if (!ids.includes(body.paid_by)) found.push(['paid_by', text.msgPaidBy]);
  if (body.day === '') found.push(['day', text.msgDay]);
  if (body.category === '') found.push(['category', text.msgCategory]);
  // With no amount yet the shares cannot be worked out: only "nobody" is known.
  if (body.split.members.length === 0) found.push(['split', text.msgMembers]);
  else if (Number.isSafeInteger(body.amount) && body.amount > 0) {
    const result = computeShares({ amount: body.amount, paidBy: body.paid_by, split: body.split });
    if (!result.ok) found.push(['split', warning(result.key)]);
  }
  return found;
}

async function submitForm() {
  const editing = form.dataset.id;
  const body = collect();
  const missing = problems(body);
  if (missing.length > 0) {
    clearErrors(form);
    for (const [name, text] of missing) fieldError(form, name, text);
    focusFirstInvalid(form);
    return;
  }
  if (editing) body.version = Number(form.dataset.version);
  else body.client_id = clientId(form);
  const result = await send(form, editing ? 'PUT' : 'POST', editing ? `/api/expenses/${editing}` : '/api/expenses', body);
  if (result.busy) return;
  if (result.status === 200 || result.status === 201) {
    resetClientId(form);
    const month = typeof result.data?.day === 'string' ? result.data.day.slice(0, 7) : null;
    // The flag makes the target page say that the save arrived.
    go(editing ? `/expenses/${editing}?saved=1` : month ? `/expenses?month=${month}&saved=1` : '/expenses?saved=1');
    return;
  }
  // Somebody else saved first. The answer names the stored version: sending
  // that one is "save anyway", and the person has been told what it means.
  if (result.status === 409 && result.data?.field === 'version' && Number.isSafeInteger(result.data.current)) {
    const { current } = result.data;
    showBanner(form, 'error', form.dataset.msgStale, [
      { href: '', text: form.dataset.msgReload },
      { text: form.dataset.msgSaveAnyway, onClick: () => { form.dataset.version = String(current); void submitForm(); } },
    ]);
    return;
  }
  report(form, result);
}

if (form) {
  for (const id of ids) {
    byId(`part-${id}`).addEventListener('input', update);
    byId(`fixed-${id}`).addEventListener('input', render);
    byId(`percent-${id}`).addEventListener('input', () => {
      if (two) followPercent(id);
      render();
    });
  }
  byId('slider')?.addEventListener('input', () => {
    const value = Number(byId('slider').value);
    byId(`percent-${viewer}`).value = String(value);
    byId(`percent-${ids.find(id => id !== viewer)}`).value = String(100 - value);
    render();
  });
  byId('amount').addEventListener('input', render);
  byId('paid_by').addEventListener('input', update);
  for (const m of MODES) byId(`mode-${m}`).addEventListener('click', () => chooseMode(m));
  form.addEventListener('submit', event => {
    event.preventDefault();
    void submitForm();
  });
  update();
}
