// More of a browser for the scripts of the people pages (see dom.mjs for the
// base): a document that finds elements by id and by the few selectors the
// scripts use, elements that can be clicked and focused, and a dialog.
import { element, fakeForm } from './dom.mjs';

/** An element that records its focus and can be clicked: the listener of its `click` runs. */
export function control(extra = {}) {
  const el = element({
    focused: 0,
    focus() { this.focused += 1; },
    click() { return this.listeners.click?.(); },
    ...extra,
  });
  return el;
}

/** A dialog the way the browser has one: `showModal` and `close` set `open`. */
export function dialog() {
  return control({
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; },
  });
}

/**
 * Lets a fake form answer more selectors. `extra` maps a selector to one
 * element, or to a list for `querySelectorAll`. Any other selector goes to
 * what the form did before.
 */
export function withSelectors(form, extra) {
  const one = form.querySelector;
  const all = form.querySelectorAll;
  form.querySelector = selector => (Object.hasOwn(extra, selector) ? [extra[selector]].flat()[0] ?? null : one(selector));
  form.querySelectorAll = selector => (Object.hasOwn(extra, selector) ? [extra[selector]].flat() : all(selector));
  return form;
}

/** A document of its own: elements by id, lists by selector, and `createElement` as in `fakeForm`. */
export function fakeDocument({ ids = {}, lists = {} } = {}) {
  return {
    getElementById: id => ids[id] ?? null,
    querySelectorAll: selector => lists[selector] ?? [],
    createElement: tag => element({ tag, href: '', textContent: '' }),
  };
}

export { element, fakeForm };
