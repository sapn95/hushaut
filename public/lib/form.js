// What a form needs around a call: errors on the field they belong to, a
// banner for the ones that belong to no field, a submit button that cannot be
// pressed twice, and a client id that a retry reuses. The texts come from the
// form's data attributes (the server writes them in the person's language):
// data-msg-network, -timeout, -server, -expired and -reload.
import { call } from './api.js';

/**
 * The client id of a form: made once with crypto.randomUUID() and kept on the
 * form, so that a second try after a lost answer sends the same id and the
 * server books once. Call `resetClientId` after a success, so that the next
 * entry gets a new one.
 */
export function clientId(form) {
  if (!form.dataset.clientId) form.dataset.clientId = crypto.randomUUID();
  return form.dataset.clientId;
}

export function resetClientId(form) {
  delete form.dataset.clientId;
}

/** Marks the submit buttons busy, or not. A disabled button also stops a second press and the Enter key. */
export function setBusy(form, busy) {
  for (const button of form.querySelectorAll('button[type="submit"]')) {
    button.disabled = busy;
    if (busy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }
}

/** Takes away every error the form shows: the field marks, the field texts and the banner. */
export function clearErrors(form) {
  for (const input of form.querySelectorAll('[aria-invalid="true"]')) input.removeAttribute('aria-invalid');
  for (const slot of form.querySelectorAll('.field-error')) {
    slot.textContent = '';
    slot.hidden = true;
  }
  for (const slot of form.querySelectorAll('[data-banner]')) {
    slot.textContent = '';
    slot.hidden = true;
  }
}

/** Puts `text` under the field called `name` and marks it invalid. Returns false when the form has no such field. */
export function fieldError(form, name, text) {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) return false;
  const input = form.querySelector(`[name="${name}"]`);
  if (!input) return false;
  input.setAttribute('aria-invalid', 'true');
  const slot = document.getElementById(`${input.id}-error`);
  if (slot) {
    slot.textContent = text;
    slot.hidden = false;
  }
  return true;
}

/**
 * Shows `text` in the form's banner (kind: error or info). After it come the
 * links: `link` is one or a list of `{ href, text }` (a link to a page) or
 * `{ onClick, text }` (a button that runs a function of the page, such as
 * "save anyway" after a stale version).
 */
export function showBanner(form, kind, text, link) {
  const slot = form.querySelector('[data-banner]');
  if (!slot) return false;
  slot.className = `banner banner-${kind}`;
  slot.textContent = text;
  for (const item of [link].flat().filter(Boolean)) {
    const el = document.createElement(item.onClick ? 'button' : 'a');
    if (item.onClick) {
      el.type = 'button';
      el.className = 'banner-action';
      el.addEventListener('click', item.onClick);
    } else {
      el.href = item.href;
    }
    el.textContent = item.text;
    slot.append(' ', el);
  }
  slot.hidden = false;
  return true;
}

/**
 * Moves the keyboard focus to the first field the form marks invalid, so that
 * a person who pressed Save lands on what has to change, and a screen reader
 * reads its label and error. A group (the split is a fieldset) cannot take
 * focus itself: its first control does. Returns false when nothing is marked.
 */
export function focusFirstInvalid(form) {
  const [first] = form.querySelectorAll('[aria-invalid="true"]');
  if (!first) return false;
  const target = first.tagName === 'FIELDSET' ? first.querySelector('input:not([disabled]):not([hidden]), button, select') ?? first : first;
  if (typeof target.focus !== 'function') return false;
  target.focus();
  return true;
}

/** The values of the named fields of a form, by name. */
export function values(form, names) {
  return Object.fromEntries(names.map(name => [name, form.querySelector(`[name="${name}"]`).value]));
}

/**
 * Makes a call for a form: clears the old errors, keeps the submit buttons
 * busy until the answer is in, and resolves with the result of `call`. While
 * a call is in flight a second one is not made: the result then is
 * `{ busy: true, status: 0, data: null }` and nothing should be shown for it.
 */
export async function send(form, method, path, body) {
  if (form.dataset.busy) return { busy: true, status: 0, data: null };
  clearErrors(form);
  form.dataset.busy = '1';
  // A disabled button drops the focus to the page, so a person who pressed it
  // would start again from the top of the document. It gets the focus back.
  const pressed = document.activeElement;
  setBusy(form, true);
  try {
    return await call(method, path, body);
  } finally {
    delete form.dataset.busy;
    setBusy(form, false);
    if (pressed?.type === 'submit' && typeof pressed.focus === 'function') pressed.focus();
  }
}

/**
 * Shows what went wrong for a result of `send`, and returns true; for a 2xx
 * it shows nothing and returns false. A 400 or 409 that names a field of the
 * form goes under that field, and the focus goes to it. A 401 is the ended session: the notice with a
 * link that reloads the page, which sends the person to the sign-in. Status 0
 * and the 5xx are the form's own network, timeout and server texts. Any
 * other answer shows the server's text in the banner.
 */
export function report(form, result) {
  const { status, data } = result;
  if (status >= 200 && status < 300) return false;
  const text = form.dataset;
  if (result.timeout) showBanner(form, 'error', text.msgTimeout);
  else if (status === 0) showBanner(form, 'error', text.msgNetwork);
  else if (status === 401) showBanner(form, 'error', text.msgExpired, { href: '', text: text.msgReload });
  else if (status >= 500) showBanner(form, 'error', text.msgServer);
  else if (data?.field && data.error && fieldError(form, data.field, data.error)) focusFirstInvalid(form);
  else showBanner(form, 'error', data?.error ?? text.msgServer);
  return true;
}
