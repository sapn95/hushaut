// The filter of the calendar: which categories and which people the month
// view and the agenda show. The choice is in the address (`cat=` and `who=`,
// comma separated), never in a cookie, so a link keeps it and the page works
// without a script. Nothing chosen means everything is shown. A value that is
// not a category or a member is ignored: the page is a read, and a stale link
// should still open.
import { CATEGORIES } from '../../cal/categories.mjs';
import { t } from '../../i18n/index.mjs';
import { categoryIcon, categoryName } from './calendar-categories.mjs';
import { esc } from './layout.mjs';

/** `{ cats, who }` from the query: the categories and the member ids chosen, each a `Set`. */
export function parseFilter(query, members) {
  const list = name => (query.get(name) ?? '').split(',').filter(Boolean);
  const known = new Set(members.map(m => m.id));
  return {
    cats: new Set(list('cat').filter(c => CATEGORIES.includes(c))),
    who: new Set(list('who').map(Number).filter(id => known.has(id))),
  };
}

/** Whether the filter narrows anything. */
export const isFiltered = filter => filter.cats.size > 0 || filter.who.size > 0;

/**
 * The occurrences that pass the filter: of a chosen category, and concerning
 * a chosen person. An event that names nobody concerns everybody, so it passes
 * any choice of people.
 */
export function applyFilter(occurrences, filter) {
  return occurrences.filter(o => (filter.cats.size === 0 || filter.cats.has(o.category))
    && (filter.who.size === 0 || o.members.length === 0 || o.members.some(id => filter.who.has(id))));
}

/** The query text of a filter, ready to be appended after `?` or `&`, or an empty text. */
export function filterQuery(filter) {
  return [
    filter.cats.size ? `cat=${CATEGORIES.filter(c => filter.cats.has(c)).join(',')}` : '',
    filter.who.size ? `who=${[...filter.who].sort((a, b) => a - b).join(',')}` : '',
  ].filter(Boolean).join('&amp;');
}

/** `path` (which may hold a query already) with the filter added. */
export function withFilter(path, filter) {
  const query = filterQuery(filter);
  if (!query) return path;
  return `${path}${path.includes('?') ? '&amp;' : '?'}${query}`;
}

/** The filter with `name:value` switched, as the next page of a click would have it. */
function toggled(filter, kind, value) {
  const next = { cats: new Set(filter.cats), who: new Set(filter.who) };
  const set = kind === 'cat' ? next.cats : next.who;
  if (set.has(value)) set.delete(value);
  else set.add(value);
  return next;
}

/**
 * The filter row above the month grid and the agenda: one chip for each
 * category that occurs in the days shown (and for any that is chosen, so that
 * it can be switched off again), and one for each person, then a link that
 * shows everything again while a filter is on. Each chip is a link to the same
 * page with that choice switched, so it works without a script; the script
 * (calendar-filter.js) fetches the link instead of loading it. `path` is the
 * page with its own query, without the filter. `occurrences` are the
 * unfiltered ones. Takes the place of the legend: the colour of each chip is
 * named by its words and its icon.
 */
export function filterRow({ path, filter, occurrences, members, hues, language }) {
  const present = new Set(occurrences.filter(o => !o.skipped).map(o => o.category));
  const cats = CATEGORIES.filter(c => present.has(c) || filter.cats.has(c));
  const shown = new Set(occurrences.flatMap(o => o.members));
  const people = members.filter(m => m.active || shown.has(m.id) || filter.who.has(m.id));
  const chip = ({ pressed, href, classes, inner, key }) => `<li><a class="cal-fchip ${classes}" role="button" aria-pressed="${pressed}" data-filter="${esc(key)}" href="${href}">${inner}</a></li>`;
  const catChips = cats.map(c => chip({
    key: `cat:${c}`, pressed: filter.cats.has(c), classes: `cal-cat-${c}`,
    href: withFilter(path, toggled(filter, 'cat', c)), inner: `${categoryIcon(c, 14)}<span>${esc(categoryName(c, language))}</span>`,
  }));
  const personChips = people.map(m => chip({
    key: `who:${m.id}`, pressed: filter.who.has(m.id), classes: `cal-hue-${hues.get(m.id)}`,
    href: withFilter(path, toggled(filter, 'who', m.id)), inner: `<span class="cal-badge" aria-hidden="true">${esc(m.short)}</span><span>${esc(m.name)}</span>`,
  }));
  const reset = isFiltered(filter) ? `<a class="cal-freset" href="${path}">${esc(t(language, 'cal.filter_reset'))}</a>` : '';
  return `<div class="cal-filter" role="group" aria-label="${esc(t(language, 'cal.legend'))}">
<ul class="cal-fgroup" aria-label="${esc(t(language, 'cal.filter_kinds'))}">${catChips.join('')}</ul>
<ul class="cal-fgroup" aria-label="${esc(t(language, 'cal.filter_people'))}">${personChips.join('')}</ul>
${reset}
</div>`;
}
