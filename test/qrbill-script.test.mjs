// public/qrbill.js in a node:vm context with a fake page: what a copy button puts on the clipboard, what the page says about it, and what it says when the browser refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, run, settle } from './fixtures/dom.mjs';

function billPage({ clipboard }) {
  const status = element({ className: 'sr-only', dataset: { msgCopied: 'Copied: {what}.', msgFailed: 'Could not copy.', msgShort: 'Copied' } });
  const buttons = [['Example_text_1', 'IBAN without spaces'], ['22.90', 'Amount']].map(([text, what]) => element({ textContent: 'Copy', dataset: { copyText: text, copyWhat: what } }));
  const document = { getElementById: id => (id === 'copy-status' ? status : null), querySelectorAll: selector => (selector === '[data-copy-text]' ? buttons : []) };
  const timers = [];
  const cleared = [];
  run(['qrbill.js'], { document, navigator: { clipboard }, setTimeout: fn => timers.push(fn), clearTimeout: id => cleared.push(id) });
  return { status, buttons, timers, cleared };
}

test('a copy button writes its own text to the clipboard, says what it copied, and shows it on the button for a moment', async () => {
  const written = [];
  const page = billPage({ clipboard: { writeText: async text => { written.push(text); } } });
  page.buttons[0].listeners.click();
  await settle();
  assert.deepEqual(written, ['Example_text_1']);
  assert.equal(page.status.textContent, 'Copied: IBAN without spaces.');
  assert.equal(page.buttons[0].textContent, 'Copied');
  assert.equal(page.buttons[1].textContent, 'Copy', 'the other buttons keep their words');
  page.timers[0]();
  assert.equal(page.buttons[0].textContent, 'Copy');
  page.buttons[1].listeners.click();
  await settle();
  assert.deepEqual(written, ['Example_text_1', '22.90']);
  assert.equal(page.status.textContent, 'Copied: Amount.');
});

test('a browser with no clipboard, or one that refuses, gets the failure text and no "Copied" on the button', async () => {
  for (const clipboard of [undefined, { writeText: async () => { throw new Error('denied'); } }]) {
    const page = billPage({ clipboard });
    page.buttons[0].listeners.click();
    await settle();
    assert.equal(page.status.textContent, 'Could not copy.');
    assert.equal(page.buttons[0].textContent, 'Copy');
    assert.deepEqual(page.timers, []);
    assert.doesNotMatch(page.status.className, /sr-only/, 'a person who sees the page sees the failure too');
    assert.match(page.status.className, /banner-error/);
  }
});

test('a copy that works after a failed one hides the status line from the eye again', async () => {
  let fail = true;
  const page = billPage({ clipboard: { writeText: async () => { if (fail) throw new Error('denied'); } } });
  page.buttons[0].listeners.click();
  await settle();
  fail = false;
  page.buttons[0].listeners.click();
  await settle();
  assert.equal(page.status.className, 'sr-only');
});

test('two clicks within the two seconds still end with the original label, and the first timer is cancelled', async () => {
  const page = billPage({ clipboard: { writeText: async () => {} } });
  page.buttons[0].listeners.click();
  await settle();
  page.buttons[0].listeners.click();
  await settle();
  assert.equal(page.buttons[0].textContent, 'Copied');
  assert.equal(page.cleared.length, 2, 'each click clears the timer of the one before');
  for (const timer of page.timers) timer();
  assert.equal(page.buttons[0].textContent, 'Copy');
});
