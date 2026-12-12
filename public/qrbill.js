// The QR bill page: a button beside each detail copies it to the clipboard,
// for a person whose banking app is on the phone that shows the page. The
// server wrote what is copied (`data-copy-text`) and the words of the status
// line, which a screen reader announces.

const status = document.getElementById('copy-status');
const COPIED_MS = 2000;

/** The status text with `{what}` filled in. */
const said = (template, what) => template.replace('{what}', what);

/** What each button said before the first copy, and the timer that puts it back. */
const labels = new WeakMap();
const timers = new WeakMap();
/** The classes of the status line as the server wrote them: hidden for the eye, there for the ear. */
const quietClass = status ? status.className : '';

async function copy(button) {
  // The label is read once: a second click while the button says "Copied" must not take that for the label.
  if (!labels.has(button)) labels.set(button, button.textContent);
  let done = true;
  try {
    await navigator.clipboard.writeText(button.dataset.copyText);
  } catch {
    // No clipboard here (an insecure page, or the browser refused): the text says so.
    done = false;
  }
  if (status) {
    status.textContent = said(done ? status.dataset.msgCopied : status.dataset.msgFailed, button.dataset.copyWhat);
    // A failure is for everybody to read, so the line leaves its screen-reader-only class; it stays the live region.
    status.className = done ? quietClass : 'banner banner-error';
  }
  if (done && status) {
    // A person who sees the page sees it on the button; the status line is for the one who listens.
    button.textContent = status.dataset.msgShort;
    clearTimeout(timers.get(button));
    timers.set(button, setTimeout(() => { button.textContent = labels.get(button); }, COPIED_MS));
  }
}

for (const button of document.querySelectorAll('[data-copy-text]')) button.addEventListener('click', () => { copy(button); });
