// Just enough of a browser to run the page scripts of public/ in a node:vm
// context: elements with the few members the scripts touch, and a way to
// load a script and the helpers it imports as one piece of code. No browser
// is involved, so what the tests check is the script's own logic: what it
// sends, and what it does with the answer.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const PUBLIC = join(import.meta.dirname, '..', '..', 'public');

/** The source of a file of public/, without its import lines and with `export` dropped, so that several can run as one script. */
export const source = name => readFileSync(join(PUBLIC, name), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '');

/**
 * Runs the files `names` of public/ in one new context, in order, with
 * `globals` visible. `registerServiceWorker` is a spy unless the caller
 * brings it. Returns what the spy saw.
 */
export function run(names, globals = {}) {
  const calls = { registered: 0 };
  // The object becomes the context's global, so a function the script declares can be read from it.
  const context = {
    registerServiceWorker: () => { calls.registered += 1; },
    AbortController: globalThis.AbortController, setTimeout, clearTimeout,
    ...globals,
  };
  runInNewContext(names.map(source).join('\n'), context);
  calls.context = context;
  return calls;
}

/** Objects made inside the vm have another realm's prototypes; deepEqual compares plain copies. */
export const plain = value => JSON.parse(JSON.stringify(value));

/** A tick for the promises a script has not awaited itself. */
export const settle = () => new Promise(resolve => setImmediate(resolve));

/** An element with the members the scripts touch. */
export function element(extra = {}) {
  const listeners = {};
  const attributes = {};
  let text = '';
  return {
    listeners,
    attributes,
    // As in a browser, setting the text takes the children away.
    get textContent() { return text; },
    set textContent(value) { text = value; this.children.length = 0; },
    className: '',
    hidden: false,
    disabled: false,
    children: [],
    dataset: {},
    addEventListener: (type, fn) => { listeners[type] = fn; },
    setAttribute: (name, value) => { attributes[name] = String(value); },
    removeAttribute: name => { delete attributes[name]; },
    getAttribute: name => attributes[name] ?? null,
    append(...nodes) { this.children.push(...nodes); },
    focus() { this.focused = true; },
    ...extra,
  };
}

/**
 * A form as the server writes it: named fields, each with an error slot
 * `<id>-error`, a banner slot and a submit button. `values` are what the
 * fields hold. Returns the form, the document that finds the slots by id, and
 * the pieces to look at.
 */
export function fakeForm({ names = ['name', 'short'], values = {}, dataset = {}, banner = true } = {}) {
  const fields = Object.fromEntries(names.map(name => [name, element({ id: name, value: values[name] ?? '' })]));
  const slots = Object.fromEntries(names.map(name => [`${name}-error`, element({ hidden: true })]));
  const bannerSlot = banner ? element({ hidden: true }) : null;
  const submit = element();
  const form = element({
    dataset: { msgNetwork: 'No connection.', msgTimeout: 'No answer.', msgServer: 'Server error.', msgExpired: 'Session expired.', msgReload: 'Reload', ...dataset },
    querySelector: selector => {
      const named = /^\[name="([a-z_]+)"\]$/.exec(selector);
      if (named) return fields[named[1]] ?? null;
      return selector === '[data-banner]' ? bannerSlot : null;
    },
    querySelectorAll: selector => {
      if (selector === 'button[type="submit"]') return [submit];
      if (selector === '[aria-invalid="true"]') return Object.values(fields).filter(f => f.attributes['aria-invalid'] === 'true');
      if (selector === '.field-error') return Object.values(slots);
      if (selector === '[data-banner]') return bannerSlot ? [bannerSlot] : [];
      return [];
    },
  });
  const document = {
    getElementById: id => slots[id] ?? (id === 'welcome' ? form : null),
    createElement: tag => element({ tag, href: '', textContent: '' }),
  };
  return { form, document, fields, slots, banner: bannerSlot, submit };
}
