// The standard split page: switches between equal parts and percent, shows the
// sum while the person types and sends the choice. The server wrote the form.
import { clearErrors, fieldError, report, send, showBanner } from './lib/form.js';

const form = document.getElementById('split-default');
const byId = id => document.getElementById(id);

const ids = () => form.dataset.members.split(',').map(Number);
let mode = form?.dataset.mode;

/** A whole percentage as typed, or NaN. */
const toPercent = text => (/^\s*[0-9]{1,3}\s*$/.test(text) ? Number(text) : Number.NaN);

/** Shows the sum of the percentages the person typed. */
function showSum() {
  const out = byId('split-sum');
  const parts = ids().map(id => toPercent(byId(`percent_${id}`).value));
  out.textContent = out.dataset.text.replace('{sum}', parts.some(Number.isNaN) ? '?' : String(parts.reduce((a, b) => a + b, 0)));
}

/** Marks the chosen mode and shows the percentages only for percent. */
function choose(next) {
  mode = next;
  for (const name of ['equal', 'percent']) byId(`mode-${name}`).setAttribute('aria-pressed', String(name === next));
  byId('split-percent').hidden = next !== 'percent';
}

if (form) {
  for (const name of ['equal', 'percent']) byId(`mode-${name}`).addEventListener('click', () => choose(name));
  for (const id of ids()) byId(`percent_${id}`).addEventListener('input', showSum);
  showSum();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearErrors(form);
    const body = { version: Number(form.dataset.version), mode };
    if (mode === 'percent') {
      const percent = Object.fromEntries(ids().map(id => [String(id), toPercent(byId(`percent_${id}`).value)]));
      if (Object.values(percent).some(Number.isNaN)) {
        fieldError(form, 'percent', form.dataset.msgInvalid);
        return;
      }
      body.percent = percent;
    }
    const result = await send(form, 'PUT', '/api/split-default', body);
    if (result.busy) return;
    if (result.status === 200) {
      form.dataset.version = String(result.data.version);
      showBanner(form, 'info', form.dataset.msgSaved);
      return;
    }
    if (result.status === 409 && result.data?.field === 'version') {
      showBanner(form, 'error', form.dataset.msgStale, { href: '', text: form.dataset.msgReload ?? '' });
      return;
    }
    report(form, result);
  });
}
