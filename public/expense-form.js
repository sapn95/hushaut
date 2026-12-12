// The form for a new or an edited expense. The server wrote every field and
// a start value for the preview. This script keeps the preview current with
// computeShares, the same function the server checks the booking with, and
// sends the booking. It reads the fields, never keeps a copy of them: what is
// on screen is what is sent.
import { go } from './lib/api.js';
import { clearErrors, clientId, fieldError, focusFirstInvalid, report, resetClientId, send, setBusy, showBanner } from './lib/form.js';
import { formatAmount, parseAmount } from './lib/money.js';
import { normalizePeriod, periodDays } from './lib/period.js';
import { readSchedule, scheduleProblems, showSchedulePreview } from './lib/schedule.js';
import { computeShares, spreadShares } from './lib/split.js';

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
// A repeating expense has a schedule where a booking has a day and a period.
const repeating = Boolean(form?.dataset.repeating);
// The stays of the members, written by the server: they weigh the days of a period.
const stays = form?.dataset.stays ? JSON.parse(form.dataset.stays) : {};
const periodBox = form ? byId('period-on') : null;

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

/** Whether the form asks for a period: the box is ticked. A fixed split may have one too, its amounts then being for the whole period. */
const periodOn = () => Boolean(periodBox) && periodBox.checked;

/** What the form sends, as it stands. */
function collect() {
  const paidBy = Number(byId('paid_by').value);
  const body = {
    amount: parseAmount(byId('amount').value),
    purpose: byId('purpose').value,
    category: byId('category').value,
    paid_by: paidBy,
    split: readSplit(participants(), paidBy),
  };
  // The select says `none` for no time; the server reads that as none.
  if (repeating) return { ...body, ...readSchedule(byId), period_of: byId('period_of').value, approx: byId('approx').checked, direct: byId('pay').value === 'direct' };
  // The checked shopping-list items this expense finishes: the server takes exactly these off the list in the transaction that saves the expense.
  const finish = form.dataset.finish ? form.dataset.finish.split(',').map(Number) : [];
  return { ...body, day: byId('day').value, period: periodOn() ? { from: byId('period_from').value, to: byId('period_to').value } : null, ...(finish.length > 0 ? { finish_list: finish } : {}) };
}

/** The text for a refusal of the period. */
function periodText(key) {
  const text = form.dataset;
  if (key === 'error.period.incomplete') return text.msgPeriodIncomplete;
  if (key === 'error.period.order') return text.msgPeriodOrder;
  if (key === 'error.period.long') return text.msgPeriodLong;
  return text.msgPeriodDay;
}

/**
 * What the period of a body is: `{ period }` (null for none), or `{ key }`
 * for one that cannot be used. With the box ticked and both days empty the
 * person has not typed yet, which the preview waits for and Save refuses.
 */
function readPeriod(body) {
  if (!body.period) return { period: null };
  if (body.period.from === '' && body.period.to === '') return { period: null, empty: true };
  const checked = normalizePeriod(body.period);
  return checked.ok ? { period: checked.period } : { key: checked.key };
}

/** Shows the refusal of the period under its fields, or takes it away. */
function periodWarn(text) {
  const slot = byId('period-error');
  if (!slot) return;
  slot.textContent = text ?? '';
  slot.hidden = !text;
}

/** The label of a month `YYYY-MM` in the person's language. */
const monthLabel = month => new Intl.DateTimeFormat(form.dataset.lang, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-15T12:00:00Z`));

/** The table of what a period means per month: one line a month, and each person's part of it. */
function showMonths(spread) {
  const list = byId('period-months-list');
  if (!list) return;
  list.textContent = '';
  for (const { month } of spread[0]?.months ?? []) {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'month-name';
    name.textContent = monthLabel(month);
    item.append(name);
    for (const { member, months } of spread) {
      const part = document.createElement('span');
      part.textContent = `${nameOf(member)} ${formatAmount(months.find(m => m.month === month).amount)}`;
      item.append(part);
    }
    list.append(item);
  }
  byId('period-months').hidden = false;
}

/** Shows the group of the period as the box asks: fields only when ticked, and a note about what a period means when the split is fixed. */
function syncPeriod() {
  if (!periodBox) return;
  byId('period-fixed-hint').hidden = mode !== 'fixed';
  byId('period-fields').hidden = !periodOn();
}

/** The row controls that depend on who takes part and who takes the rest. */
function syncRows() {
  syncPeriod();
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
  for (const id of ids) {
    const days = byId(`days-${id}`);
    if (days) days.hidden = true;
  }
  const list = byId('period-months');
  if (list) list.hidden = true;
  periodWarn(null);
  const when = readPeriod(body);
  // A period that cannot be read has no preview: the shares would be a guess. Nothing is said before a day is typed.
  if (when.key) {
    periodWarn(periodText(when.key));
    byId('preview-hint').hidden = false;
    return;
  }
  const { period } = when;
  const hasAmount = Number.isSafeInteger(body.amount) && body.amount > 0;
  byId('preview-hint').hidden = hasAmount;
  if (!hasAmount) return;
  const result = computeShares({ amount: body.amount, paidBy: body.paid_by, split: body.split, period, stays });
  if (!result.ok) {
    warn(warning(result.key));
    return;
  }
  const text = form.dataset;
  const amountOf = new Map(result.shares.map(s => [s.member, s.amount]));
  for (const id of chosen) {
    byId(`preview-${id}`).hidden = false;
    byId(`share-${id}`).textContent = formatAmount(amountOf.get(id));
    const days = byId(`days-${id}`);
    // A fixed split has no days: its amounts are for the whole period whoever was there.
    if (period && days && result.shares.find(s => s.member === id).days !== undefined) {
      days.textContent = fill(text.tDaysOf, { days: result.shares.find(s => s.member === id).days, total: periodDays(period) });
      days.hidden = false;
    }
  }
  if (period) {
    const cut = spreadShares({ paidBy: body.paid_by, split: body.split, period, stays, shares: result.shares });
    if (cut.ok) showMonths(cut.spread);
  }
  if (mode === 'fixed') {
    const rest = restOf(chosen, body.paid_by);
    byId(`rest-${rest}`).textContent = fill(text.tRest, { amount: formatAmount(amountOf.get(rest)) });
  }
  // Paid directly, each person pays their own share: nobody owes the payer, so no debt sentence is true.
  if (repeating && byId('pay').value === 'direct') return;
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
  if (!repeating && body.day === '') found.push(['day', text.msgDay]);
  if (body.category === '') found.push(['category', text.msgCategory]);
  if (repeating) found.push(...scheduleProblems(body, text));
  // A ticked box with no days is a mistake the server would swallow as "no period", so it is refused here.
  const when = readPeriod(body);
  if (when.empty) found.push(['period', text.msgPeriodIncomplete]);
  else if (when.key) found.push(['period', periodText(when.key)]);
  // With no amount yet the shares cannot be worked out: only "nobody" is known.
  if (body.split.members.length === 0) found.push(['split', text.msgMembers]);
  else if (Number.isSafeInteger(body.amount) && body.amount > 0) {
    const result = computeShares({ amount: body.amount, paidBy: body.paid_by, split: body.split, period: when.period ?? null, stays });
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
  if (repeating) body.kind = 'expense';
  const api = repeating ? '/api/repeating' : '/api/expenses';
  const result = await send(form, editing ? 'PUT' : 'POST', editing ? `${api}/${editing}` : api, body);
  if (result.busy) return;
  if (result.status === 200 || result.status === 201) {
    if (repeating) {
      resetClientId(form);
      go(Number.isSafeInteger(result.data?.id) ? `/repeating/${result.data.id}?saved=1` : '/repeating?saved=1');
      return;
    }
    // The receipt photo (receipt.js) goes after the expense, in a request of its own, so that a failed photo never loses the expense. The client id stays until then: a second press books nothing twice.
    const id = editing ? Number(editing) : result.data?.id;
    let photo = null;
    if (typeof form.afterSave === 'function' && Number.isSafeInteger(id)) {
      setBusy(form, true);
      photo = await form.afterSave({ id, version: result.data?.version });
    }
    resetClientId(form);
    const month = typeof result.data?.day === 'string' ? result.data.day.slice(0, 7) : null;
    // The flags make the target page say that the save arrived, and when the photo did not.
    // Checked items that somebody unchecked since the form opened stay on the list: the expense page says how many.
    const finished = Array.isArray(result.data?.finished) ? result.data.finished.length : 0;
    const left = Math.max(0, (form.dataset.finish ? form.dataset.finish.split(',').length : 0) - finished);
    if (photo === 'failed') go(`/expenses/${id}?saved=1&receipt=failed${left > 0 ? `&left=${left}` : ''}`);
    else if (left > 0 && !editing) go(`/expenses/${id}?saved=1&left=${left}`);
    else go(editing ? `/expenses/${editing}?saved=1` : month ? `/expenses?month=${month}&saved=1` : '/expenses?saved=1');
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
  if (periodBox) {
    periodBox.addEventListener('input', update);
    for (const name of ['period_from', 'period_to']) byId(name).addEventListener('input', render);
  }
  byId('paid_by').addEventListener('input', update);
  if (repeating) {
    // Each person pays directly: nobody is the payer, so the payer's field goes away.
    const showPayer = () => { byId('payer-field').hidden = byId('pay').value === 'direct'; };
    byId('pay').addEventListener('input', () => {
      showPayer();
      render();
    });
    showPayer();
    for (const name of ['first_day', 'interval_months', 'day_of_month', 'weekend', 'last_day']) byId(name).addEventListener('input', () => showSchedulePreview(byId));
    showSchedulePreview(byId);
  }
  for (const m of MODES) byId(`mode-${m}`).addEventListener('click', () => chooseMode(m));
  form.addEventListener('submit', event => {
    event.preventDefault();
    void submitForm();
  });
  update();
}
