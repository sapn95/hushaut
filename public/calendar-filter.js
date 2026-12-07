// The filter row of the month view and the agenda. Each chip is a link to the
// same page with that choice switched, so the page works without this file.
// With it, a click fetches that address and swaps the page's calendar part in
// place: no page load, the scroll and the focus stay. Any failure (the
// network, a session that ended, an answer that is not the page) falls back
// to what the link does. The markup comes from our own server, which escapes
// every value, and goes in as nodes of a parsed document, never as text that
// is parsed twice.

const live = () => document.getElementById('cal-live');

/** Goes to `href` the way the link would have. */
const follow = href => location.assign(href);

// Two quick clicks start two requests. Only the answer to the last click may
// change the page or navigate, or an older answer would undo the newer choice.
let latest = 0;

async function show(href, key) {
  const mine = ++latest;
  try {
    const res = await fetch(href, { credentials: 'same-origin', headers: { 'x-requested-with': 'XMLHttpRequest' } });
    if (!res.ok) throw new Error('not ok');
    const next = new DOMParser().parseFromString(await res.text(), 'text/html').getElementById('cal-live');
    if (!next) throw new Error('not the calendar');
    if (mine !== latest) return;
    live().replaceChildren(...[...next.childNodes].map(node => document.importNode(node, true)));
    history.replaceState(null, '', href);
    live().querySelector(`[data-filter="${key}"]`)?.focus();
  } catch {
    if (mine === latest) follow(href);
  }
}

/** The chip link an event came from, or null. */
const chipOf = event => event.target?.closest?.('a[data-filter]') ?? null;

const box = live();
if (box) {
  box.addEventListener('click', event => {
    const chip = chipOf(event);
    // A click with a modifier is somebody opening the link in a tab.
    if (!chip || event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void show(chip.getAttribute('href'), chip.dataset.filter);
  });
  // A link with role="button" is also used with the space bar.
  box.addEventListener('keydown', event => {
    const chip = chipOf(event);
    if (!chip || event.key !== ' ') return;
    event.preventDefault();
    void show(chip.getAttribute('href'), chip.dataset.filter);
  });
}
