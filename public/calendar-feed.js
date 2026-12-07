// The subscription page: makes, renews and turns off the member's link. The
// link is in the answer to the call that makes it and nowhere else. It is
// built here from the page's own origin and written with `.value`, and the
// server keeps only its hash. The one-tap addresses for the calendar apps are
// built from it the same way and set on the buttons: they are in this page's
// document for the member and nowhere else.
import { go } from './lib/api.js';
import { report, send } from './lib/form.js';
import { subscribeLinks } from './lib/subscribe.js';

const box = document.getElementById('feed-box');
const byId = id => document.getElementById(id);

/** What the confirm dialog will do when the person says yes, or null. */
let pending = null;

/** Shows the link from `token`, with the buttons of the state "on". */
function showLink(token) {
  const url = `${location.origin}/cal/${token}.ics`;
  byId('feed_url').value = url;
  const links = subscribeLinks(url, box.dataset.calendarName);
  byId('sub-google').setAttribute('href', links.google);
  byId('sub-apple').setAttribute('href', links.apple);
  byId('sub-outlook-live').setAttribute('href', links.outlookLive);
  byId('sub-outlook-work').setAttribute('href', links.outlookWork);
  byId('feed-lost').hidden = true;
  byId('feed-result').hidden = false;
  byId('feed-copied').hidden = true;
  byId('feed-create').hidden = true;
  byId('feed-rotate').hidden = false;
  byId('feed-off').hidden = false;
  byId('feed-state').textContent = '';
  byId('feed_url').focus();
  byId('feed_url').select();
}

async function create() {
  const result = await send(box, 'POST', '/api/calendar/feed', {});
  if (result.busy) return;
  if (result.status === 200 || result.status === 201) {
    showLink(result.data.token);
    return;
  }
  report(box, result);
}

async function turnOff() {
  const result = await send(box, 'POST', '/api/calendar/feed/remove', {});
  if (result.busy) return;
  if (result.status === 200) {
    // Reloading shows state A from the server and drops any link still on screen.
    go('/calendar/feed');
    return;
  }
  report(box, result);
}

/** Copies the link: the Clipboard API where there is one, else the selection and the old command. */
async function copy() {
  const input = byId('feed_url');
  let done = false;
  try {
    await navigator.clipboard.writeText(input.value);
    done = true;
  } catch {
    input.select();
    try {
      done = document.execCommand('copy');
    } catch {
      // Refused: the link stays selected for the person to copy by hand.
    }
  }
  const note = byId('feed-copied');
  note.textContent = done ? box.dataset.msgCopied : '';
  note.hidden = !done;
}

/** Opens the dialog that asks before the link stops working. */
function ask(trigger, message, action) {
  pending = action;
  byId('confirm-text').textContent = message;
  byId('confirm-yes').textContent = trigger.textContent;
  byId('confirm-dialog').showModal();
}

if (box) {
  byId('feed-create').addEventListener('click', () => { void create(); });
  byId('feed-rotate').addEventListener('click', event => ask(event.currentTarget, box.dataset.msgConfirmRotate, create));
  byId('feed-off').addEventListener('click', event => ask(event.currentTarget, box.dataset.msgConfirmOff, turnOff));
  byId('feed-copy').addEventListener('click', () => { void copy(); });
  byId('confirm-cancel').addEventListener('click', () => {
    pending = null;
    byId('confirm-dialog').close();
  });
  // The Escape key closes the dialog without the cancel button: the question is dropped as well.
  byId('confirm-dialog').addEventListener('close', () => { pending = null; });
  byId('confirm-yes').addEventListener('click', () => {
    byId('confirm-dialog').close();
    const action = pending;
    pending = null;
    if (action) void action();
  });
}
