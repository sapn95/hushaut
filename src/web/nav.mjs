// The navigation of the app frame. One list holds every item the app will
// ever have; the frame shows an item only when the route table has a page
// for its path, so nothing links to a page that does not exist yet and the
// builder of a page does not touch this file.
//
// `label` is an i18n key, `icon` the inside of a 24 by 24 SVG (stroked, no
// fill). The order is the order of the markup: the round "new expense"
// button comes first, so that on a phone the tab order starts with it, and
// the stylesheet moves it to the middle of the bar.
//
// A phone has room for five places and the round button, so the bar shows
// overview, expenses, the button, list, calendar and more. The statement
// (`settle`) is in the markup for the rail and is hidden on a phone by the
// stylesheet; a phone reaches it from the balance card on the overview and
// from the top of the More page. `short` is the word the phone bar writes
// under the icon when the full name would be cut: the full name stays the
// accessible name.

export const NAV = Object.freeze([
  { key: 'new', href: '/expenses/new', label: 'nav.new', icon: '<path d="M12 5v14M5 12h14"></path>', primary: true },
  { key: 'overview', href: '/', label: 'nav.overview', icon: '<path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4v-5H9v5H5a1 1 0 0 1-1-1z"></path>', primary: false },
  { key: 'expenses', href: '/expenses', label: 'nav.expenses', icon: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"></path><path d="M9 8h6M9 12h6"></path>', primary: false },
  { key: 'list', href: '/list', label: 'nav.list', short: 'nav.list_short', icon: '<path d="M10 6h10M10 12h10M10 18h10"></path><path d="m3.5 6 1.2 1.2L7 4.8M3.5 12l1.2 1.2L7 10.8M3.5 18l1.2 1.2L7 16.8"></path>', primary: false },
  { key: 'calendar', href: '/calendar', label: 'nav.calendar', icon: '<rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4"></path>', primary: false },
  { key: 'settle', href: '/settle', label: 'nav.settle', icon: '<path d="M7 8h11l-3-3M17 16H6l3 3"></path>', primary: false },
  { key: 'more', href: '/more', label: 'nav.more', icon: '<circle cx="6" cy="12" r="1"></circle><circle cx="12" cy="12" r="1"></circle><circle cx="18" cy="12" r="1"></circle>', primary: false },
].map(Object.freeze));

/** The page the avatar links to, when the app has one. */
export const PROFILE = '/more/profile';

/**
 * What the frame may show: the items whose path is a GET route, and whether
 * the profile page exists. `paths` are the patterns of the GET routes.
 */
export function navFor(paths) {
  const have = new Set(paths);
  return Object.freeze({ items: NAV.filter(item => have.has(item.href)), profile: have.has(PROFILE) });
}
