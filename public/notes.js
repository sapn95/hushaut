// The household notes page: saves the text with the version the page showed.
// When somebody saved in between (409), the stored text is fetched and shown
// beside the person's own, the version is moved on to the stored one, and the
// person decides: saving again keeps their text, and the stored one is in the
// box to copy from.
import { call, go } from './lib/api.js';
import { clearErrors, report, send, showBanner } from './lib/form.js';

const form = document.getElementById('notes-form');

async function showStored() {
  const { status, data } = await call('GET', '/api/notes');
  if (status !== 200 || typeof data?.body !== 'string') return false;
  document.getElementById('current-body').value = data.body;
  document.getElementById('notes-current').hidden = false;
  form.dataset.version = String(data.version);
  // The card above shows the stored text too, so that the page never holds two different "stored" texts.
  const shown = document.getElementById('notes-text');
  shown.className = data.body ? 'notes-text' : 'hint';
  shown.textContent = data.body || form.dataset.msgEmpty;
  document.getElementById('notes-last').textContent = form.dataset.msgLast;
  return true;
}

if (form) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const body = form.querySelector('[name="body"]').value;
    const result = await send(form, 'PUT', '/api/notes', { body, version: Number(form.dataset.version) });
    if (result.busy) return;
    if (result.status === 200) {
      go('/notes');
      return;
    }
    if (result.status === 409 && result.data?.field === 'version' && await showStored()) {
      clearErrors(form);
      // A decision for the person, not a failure: the info colour, and the focus on the notice, since the form is tall.
      showBanner(form, 'info', form.dataset.msgStale);
      const slot = form.querySelector('[data-banner]');
      slot.tabIndex = -1;
      slot.focus();
      return;
    }
    report(form, result);
  });
}
