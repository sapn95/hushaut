// What the pages draw for a category: its name and its small icon. The colour
// is the class `cal-cat-<name>` in app.css. Colour is never the only sign, so
// every place that shows a colour also shows this icon or the name.
import { NAME_KEYS } from '../../cal/categories.mjs';
import { t } from '../../i18n/index.mjs';
import { icon } from './layout.mjs';

/** The inside of a 24 by 24 stroked icon for each category, drawn for this app like the navigation icons. */
const ICONS = Object.freeze({
  // A clock: something with a time.
  appointment: '<circle cx="12" cy="12" r="8"></circle><path d="M12 8v4l3 2"></path>',
  // A star: an evening out.
  outing: '<path d="m12 4 2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.7-5 2.7 1.1-5.5L4 9.7 9.6 9z"></path>',
  // A bin: collection and cleaning.
  household: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5"></path>',
  // Two buildings: the town.
  city: '<path d="M4 20V10l6-3v13M10 20V5l10 4v11M3 20h18M13 12h4M13 16h4"></path>',
  // A sun: a day off.
  holiday: '<circle cx="12" cy="12" r="4"></circle><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"></path>',
  // A tag: none of the above.
  other: '<path d="M6 4h12v16l-6-4-6 4z"></path>',
});

/** The icon of a category, in `size` pixels, decorative. */
export const categoryIcon = (category, size = 16) => icon(ICONS[category] ?? ICONS.other, size);

/** The name of a category in the person's language. */
export const categoryName = (category, language) => t(language, NAME_KEYS[category] ?? NAME_KEYS.other);

/** The icon that says a day is left out: a circle with a slash. */
export const skipIcon = (size = 12) => icon('<circle cx="12" cy="12" r="8"></circle><path d="m6.5 17.5 11-11"></path>', size);
