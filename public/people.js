// What the scripts of the people pages share: the proposal of a short code,
// and the buttons that open and close a dialog. The functions take their
// elements as arguments and use the page's `document` only to find a dialog.

/**
 * A short code for `name`: its first letter and another one of its letters,
 * upper case, that no `taken` code has yet. Only Latin letters count, because
 * the server takes no others. Two letters are tried first, in
 * the order of the name, and three when every pair is taken. Returns an empty
 * text when the name has fewer than two letters or nothing is free, so the
 * person types one.
 */
export function proposeShort(name, taken = []) {
  const letters = [...String(name).normalize('NFC').toUpperCase()].filter(c => /^\p{L}$/u.test(c) && /^\p{Script=Latin}$/u.test(c));
  if (letters.length < 2) return '';
  const used = new Set(taken.map(code => code.toUpperCase()));
  const [first, ...rest] = letters;
  const candidates = rest.map(c => first + c);
  for (let i = 0; i < rest.length; i += 1) {
    for (let j = i + 1; j < rest.length; j += 1) candidates.push(first + rest[i] + rest[j]);
  }
  return candidates.find(code => !used.has(code)) ?? '';
}

/**
 * Fills `shortInput` from `nameInput` while the person has not typed in it
 * themselves. The codes in use are in the short field's `data-taken`,
 * separated by commas. Emptying the field gives the proposal back.
 */
export function autoShort(nameInput, shortInput) {
  const taken = (shortInput.dataset.taken ?? '').split(',').filter(Boolean);
  nameInput.addEventListener('input', () => {
    if (!shortInput.dataset.edited) shortInput.value = proposeShort(nameInput.value, taken);
  });
  shortInput.addEventListener('input', () => {
    if (shortInput.value) shortInput.dataset.edited = '1';
    else delete shortInput.dataset.edited;
  });
}

/** Opens a dialog. A browser without `<dialog>` support shows it through its `open` attribute. */
function showDialog(dialog) {
  if (!dialog) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function hideDialog(dialog) {
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

/** Makes every `data-open="<id>"` button open the dialog with that id, and every `data-close="<id>"` button close it. */
export function wireDialogs() {
  for (const button of document.querySelectorAll('[data-open]')) {
    button.addEventListener('click', () => showDialog(document.getElementById(button.dataset.open)));
  }
  for (const button of document.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => hideDialog(document.getElementById(button.dataset.close)));
  }
}
