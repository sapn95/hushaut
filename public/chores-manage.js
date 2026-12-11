// The page that manages chores and waste collection days. Every form and every
// button sends its call with the version the server wrote on the element, and
// reloads the page on success so that it shows what is stored. A refusal shows
// under the field it names, or in the form's banner. Moving a person in the
// rotation list is a DOM move that keeps the focus on the button pressed.
import { call, go } from './lib/api.js';
import { report, send } from './lib/form.js';

const status = document.getElementById('manage-status');

/** The people of a chore form that are ticked, in the order of the list. */
function rotationOf(form) {
  return Array.from(form.querySelectorAll('.rotation-item'))
    .filter(item => item.querySelector('input[type="checkbox"]').checked)
    .map(item => Number(item.dataset.member));
}

const field = (form, name) => form.querySelector(`[name="${name}"]`).value;

/** `''` is "not given" for the optional fields. */
const optional = value => (value === '' ? null : value);

/** The body of a form, by what the form is for. */
function bodyOf(form) {
  if (form.dataset.kind === 'chore') {
    const body = { name: field(form, 'name'), note: field(form, 'note'), members: rotationOf(form) };
    if (form.dataset.id) body.version = Number(form.dataset.version);
    else body.start_week = field(form, 'start_week');
    return body;
  }
  const every = optional(field(form, 'every_weeks'));
  const body = {
    kind: field(form, 'kind'), label: field(form, 'label'), day: field(form, 'day'),
    every_weeks: every === null ? null : Number(every), until_day: optional(field(form, 'until_day')),
  };
  if (form.dataset.id) body.version = Number(form.dataset.version);
  return body;
}

async function submit(form) {
  const base = form.dataset.kind === 'chore' ? '/api/chores' : '/api/waste';
  const result = await send(form, form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `${base}/${form.dataset.id}` : base, bodyOf(form));
  if (result.busy) return;
  if (result.status >= 200 && result.status < 300) {
    go('/chores/manage');
    return;
  }
  report(form, result);
}

/** A button of a list item: pause, resume, delete or restore, quoting the item's version. */
async function press(button) {
  const item = button.closest('[data-version]');
  const act = button.dataset.act;
  const waste = act.startsWith('waste-');
  const id = waste ? item.dataset.waste : item.dataset.chore;
  const path = `/api/${waste ? 'waste' : 'chores'}/${id}/${waste ? act.slice(6) : act}`;
  button.disabled = true;
  const { status: code, data } = await call('POST', path, { version: Number(item.dataset.version) });
  if (code >= 200 && code < 300) {
    go('/chores/manage');
    return;
  }
  button.disabled = false;
  const root = document.getElementById('manage-root');
  const slot = root.querySelector('[data-banner]');
  slot.className = 'banner banner-error';
  slot.textContent = code === 0 ? root.dataset.msgNetwork : data?.error ?? root.dataset.msgServer;
  slot.hidden = false;
}

/** Moves a person up or down in a rotation list, and says so for a screen reader. */
function move(button) {
  const item = button.closest('.rotation-item');
  const up = button.dataset.move === 'up';
  const other = up ? item.previousElementSibling : item.nextElementSibling;
  if (!other) return;
  if (up) item.parentNode.insertBefore(item, other);
  else item.parentNode.insertBefore(other, item);
  const place = Array.from(item.parentNode.children).indexOf(item) + 1;
  status.textContent = `${item.querySelector('label span').textContent}: ${place}`;
  button.focus();
}

for (const form of document.querySelectorAll('form[data-kind]')) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    submit(form);
  });
  // The label field belongs to the kind "other" only.
  const kind = form.querySelector('[name="kind"]');
  const label = form.querySelector('.waste-label');
  if (kind && label) kind.addEventListener('change', () => { label.hidden = kind.value !== 'other'; });
}

document.addEventListener('click', event => {
  const button = event.target.closest?.('button');
  if (!button) return;
  if (button.dataset.move) move(button);
  else if (button.dataset.act) press(button);
});
