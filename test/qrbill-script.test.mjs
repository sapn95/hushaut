// public/qrbill.js in a node:vm context with a fake page: what a copy button puts on the clipboard, what the page says about it, and what it says when the browser refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, run, settle } from './fixtures/dom.mjs';

function billPage({ clipboard }) {
  const status = element({ dataset: { msgCopied: 'Copied: {what}.', msgFailed: 'Could not copy.', msgShort: 'Copied' } });
  const buttons = [['Example_text_1', 'IBAN without spaces'], ['22.90', 'Amount']].map(([text, what]) => element({ textContent: 'Copy', dataset: { copyText: text, copyWhat: what } }));
  const document = { getElementById: id => (id === 'copy-status' ? status : null), querySelectorAll: selector => (selector === '[data-copy-text]' ? buttons : []) };
  const timers = [];
  run(['qrbill.js'], { document, navigator: { clipboard }, setTimeout: fn => timers.push(fn) });
  return { status, buttons, timers };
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
  }
});
