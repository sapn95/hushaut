// The page that lists the households of one address. It belongs to no
// household, so it is the bare document, in the browser's language, and it
// shows names, never an address.
import { t } from '../../i18n/index.mjs';
import { esc, icon, layout } from './layout.mjs';
import { card } from './parts.mjs';

const CHEVRON_RIGHT = '<path d="m9 5 7 7-7 7"></path>';

/**
 * `memberships` are what `access.memberships(email)` returns, `{ household:
 * { id, name }, role }` each (the shape of 3.1 of the design: household, name
 * and role of the member in it). `founder` adds the way to start another one.
 * `hint` is the household the person looked at last (the hint cookie): it is
 * marked as the current one and offered as the way back. It is ignored when
 * the person is no member of it.
 */
export function switchPage({ language, version, memberships, founder, hint = null }) {
  const text = key => t(language, key);
  const current = memberships.find(m => m.household === hint);
  const rows = memberships.map(m => {
    const notes = [m === current ? text('switch.current') : '', m.role === 'admin' ? text('switch.admin') : ''].filter(Boolean).join(' · ');
    const note = notes ? `<span class="menu-value">${esc(notes)}</span>` : '';
    return `<a class="menu-row" href="/h/${esc(m.household)}/"${m === current ? ' aria-current="true"' : ''}><span class="menu-label">${esc(m.name)}</span>${note}${icon(CHEVRON_RIGHT, 18)}</a>`;
  }).join('\n');
  const list = rows ? card({ title: text('switch.title'), body: `<p>${esc(text('switch.intro'))}</p>\n<nav class="menu" aria-label="${esc(text('switch.title'))}">\n${rows}\n</nav>` }) : '';
  const start = founder ? card({ body: `<a class="menu-row" href="/welcome"><span class="menu-label">${esc(text('switch.new'))}</span>${icon(CHEVRON_RIGHT, 18)}</a>` }) : '';
  const back = current ? `<a class="btn btn-secondary" href="/h/${esc(current.household)}/">${esc(t(language, 'switch.back', { name: current.name }))}</a>` : '';
  const body = `<header class="top brand"><div class="heading"><h1>hushaut</h1></div></header>
<main id="main">
${list}
${start}
${back}
</main>`;
  return layout({ language, title: text('switch.title'), version, body, script: null });
}
