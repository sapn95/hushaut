// The QR bill page: a button beside each detail copies it to the clipboard,
// for a person whose banking app is on the phone that shows the page. The
// server wrote what is copied (`data-copy-text`) and the words of the status
// line, which a screen reader announces.

const status = document.getElementById('copy-status');
const COPIED_MS = 2000;

/** The status text with `{what}` filled in. */
const said = (template, what) => template.replace('{what}', what);

async function copy(button) {
  const label = button.textContent;
  let done = true;
  try {
    await navigator.clipboard.writeText(button.dataset.copyText);
  } catch {
    // No clipboard here (an insecure page, or the browser refused): the text says so.
    done = false;
  }
  if (status) status.textContent = said(done ? status.dataset.msgCopied : status.dataset.msgFailed, button.dataset.copyWhat);
  if (done && status) {
    // A person who sees the page sees it on the button; the status line is for the one who listens.
    button.textContent = status.dataset.msgShort;
    setTimeout(() => { button.textContent = label; }, COPIED_MS);
  }
}

for (const button of document.querySelectorAll('[data-copy-text]')) button.addEventListener('click', () => { copy(button); });
