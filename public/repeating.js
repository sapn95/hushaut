// The page of a repeating entry: the form of a standing order (a repeating
// expense uses expense-form.js), and the buttons that pause, resume and end an
// entry. The server wrote every field and the texts; this script reads the
// fields and sends the call. Paths are the household's own: `send` puts the
// `/h/<id>` in front.
import { go } from './lib/api.js';
import { clearErrors, clientId, fieldError, focusFirstInvalid, report, resetClientId, send, showBanner } from './lib/form.js';
import { parseAmount } from './lib/money.js';
import { readSchedule, scheduleProblems, showSchedulePreview } from './lib/schedule.js';

const byId = id => document.getElementById(id);

/** Shows that somebody else changed the entry first. The page asks for a reload and never offers to overwrite. */
function stale(form) {
  showBanner(form, 'error', form.dataset.msgStale, { href: '', text: form.dataset.msgReload ?? '' });
}

/** Sends a call for the entry of `form` to `path` and goes to its page on success. */
async function change(form, path, body) {
  const result = await send(form, 'POST', path, { version: Number(form.dataset.version), ...body });
  if (result.busy) return;
  if (result.status === 200) {
    go(`/repeating/${form.dataset.id}?saved=1`);
    return;
  }
  if (result.status === 409 && result.data?.field === 'version') {
    stale(form);
    return;
  }
  report(form, result);
}

/** What the standing order form holds, as the body of a call. */
function collect() {
  const find = id => byId(id);
  return {
    kind: 'settlement',
    from_member: Number(find('from_member').value),
    to_member: Number(find('to_member').value),
    amount: parseAmount(find('amount').value),
    way: find('way').value,
    purpose: find('purpose').value,
    ...readSchedule(find),
  };
}

/** What is missing, as `[field, text]` in the order of the page. The server checks it all again. */
function problems(form, body) {
  const text = form.dataset;
  const found = [];
  if (!Number.isSafeInteger(body.from_member) || body.from_member < 1) found.push(['from_member', text.msgFrom]);
  if (!Number.isSafeInteger(body.to_member) || body.to_member < 1) found.push(['to_member', text.msgTo]);
  if (!Number.isSafeInteger(body.amount) || body.amount <= 0) found.push(['amount', text.msgAmount]);
  found.push(...scheduleProblems(body, text));
  return found;
}

const standing = byId('repeating-form');
if (standing) {
  for (const button of standing.querySelectorAll('[data-way]')) {
    button.addEventListener('click', () => {
      byId('way').value = button.dataset.way;
      for (const other of standing.querySelectorAll('[data-way]')) other.setAttribute('aria-pressed', String(other === button));
    });
  }
  for (const name of ['first_day', 'interval_months', 'day_of_month', 'weekend', 'last_day']) byId(name).addEventListener('input', () => showSchedulePreview(byId));
  showSchedulePreview(byId);
  standing.addEventListener('submit', async event => {
    event.preventDefault();
    const body = collect();
    const missing = problems(standing, body);
    if (missing.length > 0) {
      clearErrors(standing);
      for (const [name, text] of missing) fieldError(standing, name, text);
      focusFirstInvalid(standing);
      return;
    }
    const editing = standing.dataset.id;
    if (editing) body.version = Number(standing.dataset.version);
    else body.client_id = clientId(standing);
    const result = await send(standing, editing ? 'PUT' : 'POST', editing ? `/api/repeating/${editing}` : '/api/repeating', body);
    if (result.busy) return;
    if (result.status === 200 || result.status === 201) {
      resetClientId(standing);
      go(Number.isSafeInteger(result.data?.id) ? `/repeating/${result.data.id}?saved=1` : '/repeating?saved=1');
      return;
    }
    if (result.status === 409 && result.data?.field === 'version') {
      stale(standing);
      return;
    }
    report(standing, result);
  });
}

const pause = byId('pause-form');
pause?.addEventListener('submit', event => {
  event.preventDefault();
  void change(pause, `/api/repeating/${pause.dataset.id}/pause`, {});
});
const resume = byId('resume-form');
resume?.addEventListener('submit', event => {
  event.preventDefault();
  void change(resume, `/api/repeating/${resume.dataset.id}/resume`, {});
});

const dialog = byId('end-dialog');
const endForm = byId('end-form');
byId('end-open')?.addEventListener('click', () => {
  clearErrors(endForm);
  dialog.showModal();
});
byId('end-cancel')?.addEventListener('click', () => dialog.close());
endForm?.addEventListener('submit', event => {
  event.preventDefault();
  void change(endForm, `/api/repeating/${endForm.dataset.id}/end`, { day: byId('end_day').value });
});
