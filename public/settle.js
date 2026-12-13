// The statement page: the dialog for a new or an edited settlement, the
// delete and undo buttons of the list, and "copy amount". Every text this
// script shows is in a data attribute of the page, written by the server in
// the person's language. The numbers on the page are the server's, so after
// each change that went through the page is loaded again instead of patched.
import { go } from './lib/api.js';
import { formatAmount, parseAmount } from './lib/money.js';
import { clearErrors, clientId, fieldError, report, resetClientId, send, showBanner } from './lib/form.js';

const root = document.getElementById('settle-root');
const dialog = document.getElementById('settle-dialog');
const form = document.getElementById('settle-form');
const list = document.getElementById('settle-list');

/** How long "Amount copied" stays on the button, in milliseconds. */
const COPIED_MS = 2000;

const control = name => form.querySelector(`[name="${name}"]`);

/** Marks one way of paying as chosen, on the buttons and in the field the form sends. */
function pickWay(way) {
  for (const button of form.querySelectorAll('[data-way]')) button.setAttribute('aria-pressed', String(button.dataset.way === way));
  control('way').value = way;
}

/**
 * Opens the dialog. `data` is `{ id, version, from, to, amount, day, way }`
 * of a settlement to edit, or only what a button proposes (`from`, `to`,
 * `amount` of an open transfer, or nothing at balance zero, where the person
 * says who paid whom). Every opening gets a client id of its own: the id is
 * reused only by a second try of the same form, never by the next entry.
 */
function openDialog(data) {
  clearErrors(form);
  resetClientId(form);
  const editing = Boolean(data.id);
  form.dataset.editId = editing ? data.id : '';
  form.dataset.version = editing ? data.version : '';
  document.getElementById('settle-title').textContent = editing ? dialog.dataset.titleEdit : dialog.dataset.titleNew;
  control('from_member').value = data.from ?? '';
  control('to_member').value = data.to ?? '';
  control('amount').value = data.amount ? formatAmount(Number(data.amount)) : '';
  control('day').value = data.day || form.dataset.today;
  pickWay(data.way || 'twint');
  if (dialog.showModal) dialog.showModal();
  else dialog.setAttribute('open', '');
}

function closeDialog() {
  if (dialog.close) dialog.close();
  else dialog.removeAttribute('open');
}

/** The body of the call, or null when the amount cannot be read (the field then says so). */
function readForm() {
  const rappen = parseAmount(control('amount').value);
  if (rappen === null) {
    fieldError(form, 'amount', form.dataset.msgAmount);
    return null;
  }
  const member = text => (text === '' ? null : Number(text));
  return {
    from_member: member(control('from_member').value),
    to_member: member(control('to_member').value),
    amount: rappen,
    day: control('day').value,
    way: control('way').value,
  };
}

/**
 * Sends the form. `version` is only given by "save anyway", which sends the
 * version the stale answer named, so the edit overwrites what changed.
 */
async function save(version) {
  clearErrors(form);
  const body = readForm();
  if (!body) return;
  const id = form.dataset.editId;
  const result = id
    ? await send(form, 'PUT', `/api/settlements/${id}`, { ...body, version: version ?? Number(form.dataset.version) })
    : await send(form, 'POST', '/api/settlements', { client_id: clientId(form), ...body });
  if (result.busy) return;
  if (result.status === 200 || result.status === 201) {
    resetClientId(form);
    // The flag makes the page say "Saved", as ?undo= makes it offer the undo.
    // A payment for a closed month is stored on the first open day: the page then says so.
    const stored = result.data?.day;
    const moved = !id && typeof stored === 'string' && stored !== body.day && /^\d{4}-\d{2}-\d{2}$/.test(body.day);
    go(moved ? `/settle?saved=1&closed=${body.day.slice(0, 7)}` : '/settle?saved=1');
    return;
  }
  if (result.status === 409 && result.data?.field === 'version' && Number.isSafeInteger(result.data.current)) {
    showBanner(form, 'error', result.data.error, [
      { text: form.dataset.msgReload, onClick: () => location.reload() },
      { text: form.dataset.msgAnyway, onClick: () => save(result.data.current) },
    ]);
    return;
  }
  report(form, result);
}

/** Deletes a settlement; the page then loads with "Deleted. Undo" for it. */
async function remove(button) {
  const { id, version } = button.dataset;
  const result = await send(list, 'POST', `/api/settlements/${id}/remove`, { version: Number(version) });
  if (result.busy) return;
  if (result.status === 200) go(`/settle?undo=${id}`);
  else report(list, result);
}

/** Brings the deleted settlement back, with the version the page was given. */
async function restore(undo) {
  const result = await send(list, 'POST', `/api/settlements/${undo.dataset.id}/restore`, { version: Number(undo.dataset.version) });
  if (result.busy) return;
  if (result.status === 200) go('/settle');
  else report(list, result);
}

/** What each copy button said before the first copy, and the timer that puts it back. */
const copyLabels = new WeakMap();
const copyTimers = new WeakMap();
/** The classes of the status line as the server wrote them: hidden for the eye, there for the ear. */
const copyStatus = document.getElementById('copy-status');
const quietClass = copyStatus ? copyStatus.className : '';

/** Puts the amount on the clipboard as plain digits (TWINT does not take the thousands apostrophe). */
async function copyAmount(button) {
  // The label is read once: a second click while the button says "Copied" must not take that for the label.
  if (!copyLabels.has(button)) copyLabels.set(button, button.textContent);
  let done = true;
  try {
    await navigator.clipboard.writeText(formatAmount(Number(button.dataset.amount)).replaceAll("'", ''));
  } catch {
    // No clipboard here (an insecure page, or the browser refused): the text says so.
    done = false;
  }
  if (copyStatus) {
    copyStatus.textContent = done ? root.dataset.msgCopied : root.dataset.msgCopyFailed;
    // A failure is for everybody to read, so the line leaves its screen-reader-only class; it stays the live region.
    copyStatus.className = done ? quietClass : 'banner banner-error';
  }
  if (done) {
    button.textContent = root.dataset.msgCopied;
    clearTimeout(copyTimers.get(button));
    copyTimers.set(button, setTimeout(() => { button.textContent = copyLabels.get(button); }, COPIED_MS));
  }
}

if (root && dialog && form && list) {
  for (const button of document.querySelectorAll('[data-record]')) button.addEventListener('click', () => openDialog(button.dataset));
  for (const button of document.querySelectorAll('[data-edit]')) button.addEventListener('click', () => openDialog(button.dataset));
  for (const button of document.querySelectorAll('[data-remove]')) button.addEventListener('click', () => { remove(button); });
  for (const button of document.querySelectorAll('[data-copy]')) button.addEventListener('click', () => { copyAmount(button); });
  for (const button of form.querySelectorAll('[data-way]')) button.addEventListener('click', () => pickWay(button.dataset.way));
  document.getElementById('settle-cancel').addEventListener('click', closeDialog);
  // The QR bill page links here after the payment: the dialog opens with what was paid, by bank.
  if (root.dataset.openTo) openDialog({ from: root.dataset.openFrom, to: root.dataset.openTo, amount: root.dataset.openAmount, way: 'bank' });
  const undo = document.getElementById('undo');
  if (undo) document.getElementById('undo-restore').addEventListener('click', () => { restore(undo); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    save();
  });
}
