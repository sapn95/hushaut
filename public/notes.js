// The household notes page: saves the text with the version the page showed.
// When somebody saved in between (409), the stored text is fetched and shown
// beside the person's own, the version is moved on to the stored one, and the
// person decides: saving again keeps their text, and the stored one is in the
// box to copy from.
import { call, go } from './lib/api.js';
import { clearErrors, report, send, setBusy, showBanner } from './lib/form.js';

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

/** One save at a time, conflict recovery included: a second press must not start a second read of the stored text. */
let saving = false;

if (form) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    saving = true;
    const box = form.querySelector('[name="body"]');
    const body = box.value;
    // Read-only while the save runs, so that text typed meanwhile is not lost when the page reloads.
    box.readOnly = true;
    let leaving = false;
    try {
      const result = await send(form, 'PUT', '/api/notes', { body, version: Number(form.dataset.version) });
      if (result.busy) return;
      if (result.status === 200) {
        leaving = true;
        go('/notes');
        return;
      }
      if (result.status === 409 && result.data?.field === 'version') {
        setBusy(form, true);
        const shown = await showStored().finally(() => setBusy(form, false));
        if (shown) {
          clearErrors(form);
          // A decision for the person, not a failure: the info colour, and the focus on the notice, since the form is tall.
          showBanner(form, 'info', form.dataset.msgStale);
          const slot = form.querySelector('[data-banner]');
          slot.tabIndex = -1;
          slot.focus();
          return;
        }
      }
      report(form, result);
    } finally {
      // After a good save the page is on its way out: the box stays locked until it is gone.
      if (!leaving) box.readOnly = false;
      saving = false;
    }
  });
}
