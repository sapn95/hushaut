// The form for a new or an edited event. The server wrote every field with a
// start value. This script hides what does not apply, keeps the end from
// falling before the start, and sends what is on screen: it keeps no copy of
// the fields.
import { go } from './lib/api.js';
import { clearErrors, clientId, fieldError, focusFirstInvalid, report, resetClientId, send, showBanner } from './lib/form.js';

const form = document.getElementById('event-form');
const byId = id => document.getElementById(id);
const ids = form ? form.dataset.members.split(',').filter(Boolean).map(Number) : [];

const allDay = () => byId('all_day').checked;

/** The people ticked in "Concerns". Nobody ticked means everybody, and the server reads an empty list so. */
const concerned = () => ids.filter(id => byId(`member-${id}`).checked);

/** What the form sends, as it stands. An all-day event sends no times. */
function collect() {
  const repeats = byId('recurrence').value;
  return {
    title: byId('title').value,
    category: form.querySelector('input[name="category"]:checked')?.value ?? 'other',
    place: byId('place').value,
    note: byId('note').value,
    start_day: byId('start_day').value,
    end_day: byId('end_day').value,
    start_time: allDay() ? null : byId('start_time').value,
    end_time: allDay() ? null : byId('end_time').value,
    recurrence: repeats,
    // The server refuses an end day on an event that does not repeat, so none is sent.
    recur_until: repeats === 'none' || byId('recur_until').value === '' ? null : byId('recur_until').value,
    members: concerned(),
  };
}

/** Shows the times only for a timed event, and the last day only for a repeating one. */
function syncVisibility() {
  for (const box of form.querySelectorAll('[data-time]')) box.hidden = allDay();
  byId('until-box').hidden = byId('recurrence').value === 'none';
}

/** An end that would fall before the start moves to the start. */
function keepOrder() {
  if (byId('end_day').value < byId('start_day').value) byId('end_day').value = byId('start_day').value;
}

/** What is missing, as `[field name, text]` in the order of the page. The server checks all of it again. */
function problems(body) {
  const text = form.dataset;
  const found = [];
  if (body.title.trim() === '') found.push(['title', text.msgTitle]);
  if (body.start_day === '') found.push(['start_day', text.msgDay]);
  if (body.end_day === '') found.push(['end_day', text.msgDay]);
  if (!allDay()) {
    if (body.start_time === '') found.push(['start_time', text.msgTime]);
    if (body.end_time === '') found.push(['end_time', text.msgTime]);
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
  const result = await send(form, editing ? 'PUT' : 'POST', editing ? `/api/events/${editing}` : '/api/events', body);
  if (result.busy) return;
  if (result.status === 200 || result.status === 201) {
    resetClientId(form);
    // The flag makes the page of the event say that the save arrived.
    go(`/calendar/${result.data.id}?saved=1`);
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
  byId('all_day').addEventListener('input', syncVisibility);
  byId('recurrence').addEventListener('input', syncVisibility);
  byId('start_day').addEventListener('input', keepOrder);
  form.addEventListener('submit', event => {
    event.preventDefault();
    void submitForm();
  });
  syncVisibility();
}
