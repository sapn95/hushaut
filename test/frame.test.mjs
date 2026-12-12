// The app frame, the navigation, the parts and the dates, rendered directly
// (no server), and the pages part B puts into the frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAV, navFor } from '../src/web/nav.mjs';
import { appPage, esc, icon, layout, staticBase } from '../src/web/pages/layout.mjs';
import { amount, attrs, banner, bannerSlot, button, card, empty, field, formAttrs, leader, receipt, rule } from '../src/web/pages/parts.mjs';
import { formatDate } from '../src/web/pages/dates.mjs';
import { errorPage, offlinePage } from '../src/web/pages/errors.mjs';
import { morePage } from '../src/web/pages/more.mjs';
import { welcomePage } from '../src/web/pages/welcome.mjs';
import { expenseFormPage, fewMembersPage } from '../src/web/pages/expense-form.mjs';
import { isAnswer, json, page, redirect, download } from '../src/web/answers.mjs';

const MEMBER = { name: 'Luca', short: 'LU' };
const ALL = ['/', '/expenses', '/expenses/new', '/list', '/calendar', '/settle', '/more'];

/** A frame with the navigation for `paths`, the fields not under test left at a plain value. */
const frame = (paths, extra = {}) => appPage({
  member: MEMBER, language: 'de', version: '1.2.3', title: 'hushaut', current: 'overview', exact: true,
  header: { title: 'hushaut', date: 'Samstag, 5. Dezember' }, body: '<p>BODY</p>', nav: navFor(paths), ...extra,
});

/** The `data-nav` keys in the markup, in order. */
const keys = html => [...html.matchAll(/data-nav="([a-z]+)"/g)].map(m => m[1]);

test('the frame holds the skip link first, then the rail with the navigation, then the header and main', () => {
  const html = frame(ALL);
  const at = text => html.indexOf(text);
  assert.ok(at('<a class="skip" href="#main">Zum Inhalt springen</a>') > 0);
  assert.ok(at('class="skip"') < at('<nav class="nav"') && at('<nav class="nav"') < at('<header class="top">') && at('<header class="top">') < at('<main id="main" tabindex="-1">'));
  assert.match(html, /<nav class="nav" aria-label="Hauptnavigation">/);
  assert.match(html, /<main id="main" tabindex="-1">\n<p>BODY<\/p>\n<\/main>/);
  assert.equal(html.match(/<h1>/g).length, 1, 'one h1');
  assert.equal(html.match(/<main/g).length, 1);
  assert.equal(html.match(/<nav/g).length, 1);
  assert.match(html, /<body class="app-body" data-base="">/);
  assert.match(html, /<title>hushaut<\/title>/);
  assert.match(html, /<script type="module" src="\/static\/1\.2\.3\/frame\.js"><\/script>/);
});

test('the navigation lists all seven items in the order new, overview, expenses, list, calendar, settle, more', () => {
  const html = frame(ALL);
  assert.deepEqual(keys(html), ['new', 'overview', 'expenses', 'list', 'calendar', 'settle', 'more']);
  assert.deepEqual(NAV.map(i => i.key), ['new', 'overview', 'expenses', 'list', 'calendar', 'settle', 'more']);
  assert.deepEqual(NAV.map(i => i.href), ['/expenses/new', '/', '/expenses', '/list', '/calendar', '/settle', '/more']);
  assert.deepEqual([...html.matchAll(/data-nav="[a-z]+" href="([^"]+)"/g)].map(m => m[1]), ALL.toSorted((a, b) => ['/expenses/new', '/', '/expenses', '/list', '/calendar', '/settle', '/more'].indexOf(a) - ['/expenses/new', '/', '/expenses', '/list', '/calendar', '/settle', '/more'].indexOf(b)));
  assert.match(html, /class="nav-item nav-new" data-nav="new"/, 'the round button is the first and the only primary');
  assert.equal(html.match(/nav-new/g).length, 1);
  for (const label of ['Neue Ausgabe', 'Übersicht', 'Ausgaben', 'Einkaufsliste', 'Kalender', 'Abrechnung', 'Mehr']) assert.match(html, new RegExp(`<span class="nav-label">${label}</span>`), label);
});

test('an item whose page is not in the route table is not rendered, and a POST route is not a page', () => {
  assert.deepEqual(keys(frame(['/', '/more'])), ['overview', 'more']);
  assert.deepEqual(keys(frame([])), []);
  assert.deepEqual(keys(frame(['/expenses', '/nope', '/expenses/:id'])), ['expenses']);
  assert.deepEqual(navFor(['/', '/more']).items.map(i => i.key), ['overview', 'more']);
  assert.equal(navFor(['/']).profile, false);
  assert.equal(navFor(['/', '/more/profile']).profile, true);
  assert.throws(() => appPage({ member: MEMBER, language: 'de', version: '1', title: 'x', header: { title: 'x' }, body: '' }), /needs the nav/);
});

test('aria-current is page on the item of the page itself, true on a page below it, and nowhere else', () => {
  const own = frame(ALL, { current: 'more', exact: true });
  assert.equal(own.match(/aria-current/g).length, 1);
  assert.match(own, /data-nav="more" href="\/more" aria-current="page"/);
  const below = frame(ALL, { current: 'expenses', exact: false });
  assert.match(below, /data-nav="expenses" href="\/expenses" aria-current="true"/);
  assert.equal(below.match(/aria-current/g).length, 1);
  assert.equal(frame(ALL, { current: undefined }).match(/aria-current/g), null, 'a page that belongs to no item marks none');
  assert.doesNotMatch(frame(['/more'], { current: 'overview', exact: true }), /aria-current/, 'the current item is missing from the table: nothing to mark');
});

test('the header of a section has the title, the date and the avatar; a page below one has a back link and no avatar', () => {
  const section = frame(ALL);
  assert.match(section, /<header class="top">\s*<div class="heading">\s*<h1>hushaut<\/h1>\s*<span class="date">Samstag, 5\. Dezember<\/span>\s*<\/div>/);
  assert.match(section, /<span class="avatar top-avatar" role="img" aria-label="Luca, Kürzel LU">LU<\/span>/);
  const below = frame(ALL, { header: { title: 'Neue Ausgabe', back: '/expenses' } });
  assert.match(below, /<header class="top top-below">\s*<a class="back" href="\/expenses" aria-label="Zurück">/);
  assert.match(below, /<h1>Neue Ausgabe<\/h1>/);
  assert.doesNotMatch(below, /top-avatar/);
  assert.doesNotMatch(frame(ALL, { header: { title: 'T' } }), /class="date"/);
});

test('the avatar links to /more/profile only when that page exists, in the header and on the rail', () => {
  const without = frame(ALL);
  assert.doesNotMatch(without, /href="\/more\/profile"/);
  assert.match(without, /<div class="rail-user"><span class="avatar" role="img"/);
  const withProfile = frame([...ALL, '/more/profile']);
  assert.equal(withProfile.match(/href="\/more\/profile"/g).length, 2);
  assert.match(withProfile, /<a class="avatar top-avatar" href="\/more\/profile" aria-label="Luca, Kürzel LU: Profil öffnen">LU<\/a>/);
  assert.match(withProfile, /<a class="rail-user" href="\/more\/profile"/);
});

test('what a person typed is escaped in the frame; the page body is passed as built', () => {
  const html = frame(ALL, { member: { name: '<b>"Lu"</b>', short: '<i>' }, header: { title: '<script>x</script>', date: '"><img src=x>' }, title: '<t>' });
  assert.ok(!html.includes('<b>"Lu"'));
  assert.ok(!html.includes('<img src=x>'));
  assert.ok(!html.includes('<script>x'));
  assert.match(html, /<title>&lt;t&gt; · hushaut<\/title>/);
  assert.match(html, /&lt;i&gt;/);
});

test('layout: the bare document names the language, the version path and one script per file, and carries no inline script or style', () => {
  const html = layout({ language: 'en', title: 'T', version: 'a+b', body: '<p>x</p>', script: ['a.js', 'b.js'] });
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<link rel="stylesheet" href="\/static\/a%2Bb\/app\.css">/);
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials">/);
  assert.equal(html.match(/<script/g).length, 2);
  assert.match(html, /<body class="bare" data-base="">/);
  assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=/);
  assert.equal(staticBase('1.0.0'), '/static/1.0.0/');
  assert.equal(esc(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.equal(esc(null), '');
  assert.match(icon('<path d="M1 1"></path>', 30), /aria-hidden="true" focusable="false" width="30" height="30"/);
});

test('the more page: install hints, the reset button with its script, the version and the licence', () => {
  const html = morePage({ member: MEMBER, language: 'de', version: '9.9.9', nav: navFor(ALL) });
  assert.match(html, /<button class="btn btn-secondary" type="button" id="reset">/);
  assert.match(html, /<span class="mono">v9\.9\.9<\/span>/);
  assert.match(html, /<script type="module" src="\/static\/9\.9\.9\/more\.js"><\/script>/);
  assert.match(html, /data-nav="more" href="\/more" aria-current="page"/);
  assert.match(html, /<h1>Mehr<\/h1>/);
});

test('the welcome page stays a bare page with the form, and offline and error pages carry nothing personal', () => {
  const welcome = welcomePage({ language: 'de', version: '1.0.0' });
  assert.match(welcome, /<body class="bare" data-base="">/);
  assert.match(welcome, /<form id="welcome"/);
  // A household is started with its name and the person's own details.
  for (const name of ['household', 'name', 'short', 'language']) assert.match(welcome, new RegExp(`name="${name}"`), name);
  assert.doesNotMatch(welcome, /data-pick|id="claim"|data-confirm/, 'no pick-a-person step any more');
  assert.match(welcome, /data-msg-network=/);
  assert.match(welcome, /welcome\.js/);
  assert.doesNotMatch(welcome, /<nav/);
  for (const kind of ['forbidden', 'not_found', 'method', 'bad_request', 'server']) {
    for (const language of ['de', 'en']) {
      const html = errorPage({ language, version: '1.0.0', kind });
      assert.match(html, new RegExp(`<main id="main" data-error="${kind}">`));
      assert.doesNotMatch(html, /<nav|@|<script/);
      assert.equal(/href="\/">/.test(html), kind !== 'forbidden', `${kind}: a way back unless there is no access`);
    }
  }
  const offline = offlinePage('1.0.0', 'en');
  assert.match(offline, /No connection/);
  assert.doesNotMatch(offline, /@/);
  // The one script reads the worker's cache for the lists kept on the device and writes links; nothing personal is in the page.
  assert.deepEqual([...offline.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]), ['/static/1.0.0/offline.js']);
  assert.match(offline, /<ul class="offline-lists" id="offline-lists" hidden data-label="Open the shopping list/);
});

test('parts: escape what a person typed, and refuse what could carry a script or a style', () => {
  assert.equal(attrs({ a: true, b: false, c: null, d: undefined, 'data-x': '"<' }), ' a data-x="&quot;&lt;"');
  for (const bad of ['style', 'onclick', 'on-x', 'Bad', '1a', 'a b', 'a"b']) assert.throws(() => attrs({ [bad]: 'x' }), /not allowed/, bad);
  assert.throws(() => field({ id: 'Bad Id', label: 'x' }), /not allowed/);
  assert.throws(() => banner({ kind: 'loud', text: 'x' }), /not known/);
  assert.throws(() => button({ label: 'x', kind: 'huge' }), /not known/);
  assert.throws(() => button({ label: 'x', id: '"><x' }), /not allowed/);
  assert.match(card({ title: '<x>', body: '<p>ok</p>' }), /<h2 class="card-title">&lt;x&gt;<\/h2>\n<p>ok<\/p>/);
  assert.match(card({ title: 'T', level: 3, body: '' }), /<h3 /);
  assert.doesNotMatch(card({ body: 'b' }), /<h[23]/);
  assert.match(card({ body: 'b', className: 'a"b' }), /class="card a&quot;b"/);
  assert.match(receipt({ label: 'L<', meta: 'M', body: '<p>b</p>' }), /<span>L&lt;<\/span><span>M<\/span>[\s\S]*<p>b<\/p>[\s\S]*class="edge"/);
  assert.equal(rule(), '<div class="rule" aria-hidden="true"></div>');
  assert.match(empty({ title: 'T', text: 'x<', action: '<a>a</a>' }), /<h2 class="empty-title">T<\/h2>\n<p>x&lt;<\/p>\n<a>a<\/a>/);
  assert.match(bannerSlot(), /data-banner role="alert" hidden/);
});

test('parts: a field has a label, a control that points at its hint and error, and an error slot that is always there', () => {
  const plain = field({ id: 'name', label: 'Name', value: 'a"b' });
  assert.match(plain, /<label for="name">Name<\/label>/);
  assert.match(plain, /<input id="name" name="name" aria-describedby="name-error" type="text" value="a&quot;b">/);
  assert.match(plain, /<p class="field-error" id="name-error" aria-live="polite" hidden><\/p>/);
  const full = field({ id: 'amount', name: 'cents', label: 'A', type: 'text', hint: 'H', error: 'E<', extra: { inputmode: 'decimal', required: true } });
  assert.match(full, /name="cents" aria-describedby="amount-hint amount-error" aria-invalid="true" inputmode="decimal" required type="text"/);
  assert.match(full, /<p class="hint" id="amount-hint">H<\/p>/);
  assert.match(full, /<p class="field-error" id="amount-error" aria-live="polite">E&lt;<\/p>/);
  const select = field({ id: 'lang', label: 'L', options: [{ value: 'de', label: 'Deutsch', selected: true }, { value: 'en', label: 'English' }] });
  assert.match(select, /<select id="lang"[^>]*><option value="de" selected>Deutsch<\/option><option value="en">English<\/option><\/select>/);
});

test('parts: buttons, banners, leaders and amounts', () => {
  assert.match(button({ label: 'Go', type: 'submit', block: true }), /<button class="btn btn-primary btn-block" type="submit">Go<\/button>/);
  assert.match(button({ label: 'Go', type: 'weird' }), /type="button"/);
  assert.match(button({ label: 'Go', href: '/x', kind: 'quiet', id: 'g', extra: { 'aria-label': 'x' } }), /<a class="btn btn-quiet" href="\/x" id="g" aria-label="x">Go<\/a>/);
  assert.match(banner({ kind: 'error', text: 't', action: { href: '/a', label: 'A' } }), /role="alert"><p class="banner-text">t<\/p><a class="banner-action" href="\/a">A<\/a>/);
  assert.match(banner({ text: 't', action: { label: 'Undo', id: 'undo' } }), /role="status">.*<button type="button" class="banner-action" id="undo">Undo<\/button>/);
  assert.doesNotMatch(banner({ kind: 'undo', text: 't' }), /banner-action/);
  assert.match(leader({ label: 'L', note: 'n', value: 'v', strong: true }), /leader leader-strong"><span class="leader-label">L<\/span><span class="leader-note">n<\/span><span class="dots" aria-hidden="true"><\/span><span class="mono">v<\/span>/);
  assert.match(leader({ label: 'L', valueHtml: '<b>x</b>' }), /<b>x<\/b><\/div>$/);
  assert.equal(amount({ text: '12.50' }), '<span class="amount">12.50</span>');
  assert.equal(amount({ text: '12.50', sign: 1, signed: false }), '<span class="amount pos">12.50</span>');
  assert.match(amount({ text: '12.50', sign: 1 }), /aria-hidden="true">\+12\.50<\/span><span class="sr-only">plus 12\.50<\/span>|aria-hidden="true">\+12\.50<\/span><span class="sr-only">[^<]*12\.50<\/span>/);
  assert.match(amount({ text: '3.00', sign: -1, language: 'en' }), /class="amount neg"><span aria-hidden="true">−3\.00<\/span><span class="sr-only">minus 3\.00<\/span>/);
  assert.match(formAttrs('en'), /^ data-msg-network="[^"]+" data-msg-timeout="[^"]+" data-msg-server="[^"]+" data-msg-expired="[^"]+" data-msg-reload="[^"]+"$/);
});

test('dates: every form in both languages, in the household time zone', () => {
  const at = (form, language) => formatDate(new Date('2026-12-04T17:45:00Z'), language, 'Europe/Zurich', form);
  assert.equal(at('row', 'de'), 'Fr 4.12.');
  assert.equal(at('row', 'en'), 'Fri 4 Dec');
  assert.equal(at('full', 'de'), 'Fr 4.12.2026');
  assert.equal(at('full', 'en'), 'Fri 4 Dec 2026');
  assert.equal(at('rowTime', 'de'), 'Fr 4.12., 18:45');
  assert.equal(at('rowTime', 'en'), 'Fri 4 Dec, 18:45');
  assert.equal(at('header', 'de'), 'Freitag, 4. Dezember');
  assert.equal(at('header', 'en'), 'Friday, 4 December');
  assert.equal(at('month', 'de'), 'Dezember 2026');
  assert.equal(at('month', 'en'), 'December 2026');
  assert.match(at('monthShort', 'de'), /^Dez\.? 2026$/);
  assert.equal(at('monthShort', 'en'), 'Dec 2026');
  assert.equal(at(undefined, 'de'), 'Fr 4.12.');
  assert.throws(() => at('nope', 'de'), /unknown date form/);
  // Just after midnight in Zurich is still the day before in UTC.
  assert.equal(formatDate(new Date('2026-12-04T23:30:00Z'), 'de', 'Europe/Zurich', 'row'), 'Sa 5.12.');
  assert.equal(formatDate(new Date('2026-12-04T23:30:00Z'), 'fr', 'UTC', 'row'), 'Fr 4.12.', 'a language the app does not have is German');
});

test('answers: only what the constructors made is an answer, and a redirect only leads to a path of this site', () => {
  for (const made of [page('<p>x</p>'), json(200, {}), redirect('/x'), download('text/csv', 'a.csv', 'x')]) assert.ok(isAnswer(made));
  for (const other of [null, undefined, 'x', {}, { kind: 'page', status: 200, html: 'x' }, 1]) assert.equal(isAnswer(other), false);
  assert.ok(Object.isFrozen(page('x')));
  assert.equal(page('x', 404).status, 404);
  assert.equal(redirect('/a').status, 303);
  assert.equal(redirect('/a', 302).status, 302);
  for (const bad of ['//evil.example.com', '/\\evil', 'https://evil.example.com', 'x', '', '/a\r\nset-cookie: x', '/a\u0000', '/a\u007f', null, 1]) assert.throws(() => redirect(bad), TypeError, JSON.stringify(bad));
  for (const bad of [['text', 'a.csv'], ['text/csv', 'a b.csv'], ['text/csv', '../a.csv'], ['text/csv', ''], ['TEXT/csv', 'a.csv'], ['text/csv', 'a"x.csv']]) assert.throws(() => download(bad[0], bad[1], 'x'), TypeError, bad.join());
});

test('a member who meets an error gets the page inside the app frame, anybody else and every 403 the bare page', () => {
  const nav = navFor(ALL);
  const framed = errorPage({ language: 'de', version: '1.0.0', kind: 'not_found', member: MEMBER, nav });
  assert.match(framed, /<body class="app-body" data-base="">/);
  assert.match(framed, /<nav class="nav" aria-label="Hauptnavigation">/);
  assert.equal(framed.match(/<h1>/g).length, 1);
  assert.match(framed, /<h1>Seite nicht gefunden<\/h1>/);
  assert.match(framed, /<p data-error="not_found">Diese Seite gibt es nicht/);
  assert.match(framed, /<a class="btn btn-secondary" href="\/">Zur Übersicht<\/a>/);
  assert.doesNotMatch(framed, /aria-current/, 'no item of the navigation claims the page');
  // No member known, or a 403: the bare page, with nothing personal.
  assert.match(errorPage({ language: 'de', version: '1.0.0', kind: 'not_found' }), /<body class="bare" data-base="">/);
  assert.match(errorPage({ language: 'de', version: '1.0.0', kind: 'not_found', member: MEMBER }), /<body class="bare" data-base="">/, 'the frame needs the navigation too');
  const forbidden = errorPage({ language: 'de', version: '1.0.0', kind: 'forbidden', member: MEMBER, nav });
  assert.match(forbidden, /<body class="bare" data-base="">/);
  assert.doesNotMatch(forbidden, /<nav|Luca/);
});

test('a banner can ask for its action to stand under the text on a phone', () => {
  assert.match(banner({ text: 't', stack: true, action: { href: '/a', label: 'A' } }), /<div class="banner banner-info banner-stack" role="status">/);
  assert.doesNotMatch(banner({ text: 't', action: { href: '/a', label: 'A' } }), /banner-stack/);
});

test('the expense form carries the texts for every required field, a hint with the amount format, and buttons with Save as the only primary', () => {
  const members = [{ id: 1, name: 'Luca', short: 'LU', active: 1 }, { id: 2, name: 'Mara', short: 'MA', active: 1 }];
  const args = { member: members[0], version: '1.0.0', nav: navFor(ALL), timeZone: 'Europe/Zurich', now: new Date('2026-12-06T10:00:00Z'), members, openMonth: '2026-10' };
  for (const language of ['de', 'en']) {
    const html = expenseFormPage({ ...args, language });
    for (const name of ['amount', 'purpose', 'paid-by', 'day', 'category']) assert.match(html, new RegExp(` data-msg-${name}="[^"]+"`), `${language}: ${name}`);
    assert.match(html, /<p class="hint" id="amount-hint">[^<]*18\.40\.[^<]*0,50[^<]*<\/p>/, `${language}: the hint names an example with a point and one with a comma`);
    const actions = /<div class="form-actions">\n(.*)\n(.*)\n<\/div>/.exec(html);
    assert.match(actions[1], /^<a class="btn btn-quiet" href="\/expenses">/, 'Cancel first, as a quiet link');
    assert.match(actions[2], /^<button class="btn btn-primary" type="submit">/, 'Save last, the one primary button');
    assert.equal(html.match(/btn-primary/g).length, 1);
  }
  const few = fewMembersPage({ ...args, language: 'de' });
  assert.match(few, /<div class="banner banner-info banner-stack" role="status">/);
});

test('inside a household every path the frame writes carries the prefix, and the body names it for the scripts', () => {
  const household = { id: 2, name: 'Example_Flat' };
  const html = appPage({
    member: MEMBER, language: 'de', version: '1.2.3', title: 'x', current: 'more',
    header: { title: 'x', back: '/more' }, body: '<p>BODY</p>',
    nav: { ...navFor([...ALL, '/more/profile']), base: '/h/2', household, memberships: [{ household: 1, name: 'Example_Home', member: 1, role: 'member' }, { household: 2, name: 'Example_Flat', member: 4, role: 'admin' }] },
  });
  assert.match(html, /<body class="app-body" data-base="\/h\/2">/);
  assert.deepEqual([...html.matchAll(/data-nav="[a-z]+" href="([^"]+)"/g)].map(m => m[1]), ['/h/2/expenses/new', '/h/2/', '/h/2/expenses', '/h/2/list', '/h/2/calendar', '/h/2/settle', '/h/2/more']);
  assert.match(html, /class="back" href="\/h\/2\/more"/);
  assert.match(html, /class="rail-user" href="\/h\/2\/more\/profile"/);
  // The name of the household under the person, as the way to the others: only for somebody who has several.
  assert.match(html, /<a class="rail-user" href="\/switch"[^>]*><span class="rail-name">Example_Flat<\/span><\/a>/);
  assert.doesNotMatch(html, /href="\/(expenses|settle|more)/, 'no link without the prefix');
  const alone = appPage({ member: MEMBER, language: 'de', version: '1.2.3', title: 'x', header: { title: 'x' }, body: '', nav: { ...navFor(ALL), base: '/h/2', household, memberships: [{ household: 2, name: 'Example_Flat', member: 4, role: 'admin' }] } });
  assert.doesNotMatch(alone, /href="\/switch"/, 'one household has nothing to switch to');
});

test('the bare layout writes the prefix it is given, escaped, and none by default', () => {
  assert.match(layout({ language: 'de', title: 'T', version: '1', body: '', prefix: '/h/2' }), /data-base="\/h\/2"/);
  assert.match(layout({ language: 'de', title: 'T', version: '1', body: '', prefix: '"><x' }), /data-base="&quot;&gt;&lt;x"/);
  assert.match(layout({ language: 'de', title: 'T', version: '1', body: '' }), /data-base=""/);
});

test('an error page in a household leads back to that household, and the bare one to the root', () => {
  const nav = { ...navFor(ALL), base: '/h/2', household: { id: 2, name: 'Example_Flat' }, memberships: [] };
  assert.match(errorPage({ language: 'de', version: '1', kind: 'not_found', member: MEMBER, nav }), /href="\/h\/2\/" class="btn btn-secondary"|class="btn btn-secondary" href="\/h\/2\/"/);
  assert.match(errorPage({ language: 'de', version: '1', kind: 'not_found' }), /class="btn btn-secondary" href="\/"/);
});
