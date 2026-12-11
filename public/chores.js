// The chores page: a tap on Done, Hand over, Skip or one of their undo
// buttons goes to the API with the version of the week the row showed, and the
// page is reloaded, so that it shows what is stored. A 409 (somebody else
// changed the chore first) reloads with a line that says so. Any other refusal
// stays on the page in the banner, in the server's words.
import { call, go } from './lib/api.js';

const root = document.getElementById('chores-root');
const list = document.getElementById('chores-list');
const status = document.getElementById('chores-status');

/** Shows `text` in the page's banner (an alert region). */
function say(text) {
  const slot = root.querySelector('[data-banner]');
  if (!slot) return;
  slot.className = 'banner banner-error';
  slot.textContent = text;
  slot.hidden = false;
}

async function act(button) {
  const row = button.closest('[data-chore]');
  if (!row || button.disabled) return;
  const action = button.dataset.act;
  const body = { week: row.dataset.week, action, version: Number(row.dataset.version) };
  if (action === 'handover') body.to = Number(row.querySelector('select').value);
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const { status: code, data } = await call('POST', `/api/chores/${row.dataset.chore}/week`, body);
  if (code === 200) {
    status.textContent = root.dataset.msgSaved ?? '';
    go('/chores');
    return;
  }
  if (code === 409 && data?.field === 'version') {
    go('/chores?stale=1');
    return;
  }
  button.disabled = false;
  button.removeAttribute('aria-busy');
  if (code === 0) say(root.dataset.msgNetwork);
  else if (code === 401) say(root.dataset.msgExpired);
  else say(data?.error ?? root.dataset.msgServer);
}

if (root && list) {
  list.addEventListener('click', event => {
    const button = event.target.closest?.('button[data-act]');
    if (button) act(button);
  });
}
