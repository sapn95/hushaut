// The administration page and its texts, built from plain data: what it
// shows, that every value goes through esc(), that an address is only ever
// the text of its row, and that both languages have every key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminPage } from '../src/web/pages/admin.mjs';
import { navFor } from '../src/web/nav.mjs';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';

const nav = navFor(['/', '/expenses', '/expenses/new', '/settle', '/more', '/more/profile']);
const SENTINEL = 'mara@example.com';

const luca = { id: 1, name: 'Luca', short: 'LU', language: 'de', active: 1, role: 'admin', version: 3, signIns: [{ id: 11, address: 'luca@example.com' }] };
const mara = { id: 2, name: 'Mara', short: 'MA', language: 'en', active: 1, role: 'member', version: 1, signIns: [{ id: 12, address: SENTINEL }, { id: 14, address: 'mara.second@example.com' }] };
const noah = { id: 3, name: 'Noah', short: 'NO', language: 'de', active: 1, role: 'member', version: 2, signIns: [] };
const lea = { id: 4, name: 'Lea', short: 'LE', language: 'de', active: 0, role: 'member', version: 5, signIns: [{ id: 13, address: 'lea@example.com' }] };

const render = (overrides = {}) => adminPage({
  member: luca, language: 'en', version: '0.0.0-test', nav, base: '/h/2',
  household: { id: 2, name: 'Example_Home' }, people: [luca, mara, noah, lea], used: new Set([1, 2]), ...overrides,
});

/** The visible text of a page with the markup taken out. */
const textOf = html => html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');

test('the page shows every address as text, each in its own row', () => {
  const html = render();
  for (const address of ['luca@example.com', SENTINEL, 'mara.second@example.com', 'lea@example.com']) {
    assert.equal(html.split(address).length - 1, 1, `${address} appears once`);
  }
  assert.match(html, /<span class="signin-address">mara@example\.com<\/span>/);
  assert.match(html, /<title>Administration · hushaut<\/title>/);
});

test('an address is in no attribute: not a data attribute, an id, a label or a link', () => {
  const html = render();
  const attributes = [...html.matchAll(/\s([a-z-]+)="([^"]*)"/g)];
  assert.ok(attributes.length > 50, 'the page has attributes to look at');
  for (const [, name, value] of attributes) assert.doesNotMatch(value, /@/, `${name}="${value}" holds an address`);
  // Nor in a dialog: a dialog names the person and never the address.
  for (const dialog of html.match(/<dialog[\s\S]*?<\/dialog>/g)) assert.doesNotMatch(dialog, /example\.com/);
});

test('a name, an address and a household name that carry markup are escaped', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const html = render({
    household: { id: 2, name: `${evil}"` },
    people: [{ ...luca, name: evil, signIns: [{ id: 11, address: `${evil}@example.com` }] }, mara],
  });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /value="&lt;img src=x onerror=alert\(1\)&gt;&quot;"/, 'the household name in its field');
});

test('every link and form of the page stays under the household base', () => {
  const html = render({ base: '/h/7' });
  assert.match(html, /class="back" href="\/h\/7\/more"/);
  // The frame (navigation, avatar) is the frame's to prefix; what this page writes is looked at here.
  const main = html.match(/<main[\s\S]*<\/main>/)[0];
  assert.doesNotMatch(main, /href="\//, 'no link inside the page at all');
  // The forms post through a script, which prefixes by itself: none has an action of its own.
  assert.doesNotMatch(html, /<form[^>]* action=/);
  assert.match(html, /<script type="module" src="\/static\/[^"]+\/admin\.js">/);
});

test('active people come first, a deactivated one says so and offers Reactivate and no new address', () => {
  const html = render();
  const order = ['Luca', 'Mara', 'Noah', 'Lea'].map(name => html.indexOf(`<span class="person-name">${name}`));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'by id, deactivated last');
  const row = html.split('<li class="person admin-person">').find(part => part.includes('>Lea<'));
  assert.match(row, /Deactivated/);
  assert.match(row, /data-active="true"/);
  assert.doesNotMatch(row, /data-attach/, 'an address cannot be added to a deactivated person');
  assert.doesNotMatch(row, /data-open="deactivate-4"/);
});

test('the buttons follow the state: no deactivate and no remove for oneself, role flips, remove only for somebody nowhere to be found', () => {
  const html = render();
  assert.doesNotMatch(html, /id="deactivate-1"|id="remove-1"/, 'not for the one who is looking');
  assert.match(html, /id="deactivate-2"/);
  const own = html.match(/<form class="person-actions" data-person="1"[\s\S]*?<\/form>/)[0];
  assert.doesNotMatch(own, /data-role=/, 'no role button on the own row: one click would take the own access away');
  assert.match(html, /data-person="2"[^>]*>[\s\S]*?data-role="admin"/, 'a member is offered Make administrator');
  assert.match(html, /id="remove-3"/, 'Noah has no sign-in and no booking');
  assert.doesNotMatch(html, /id="remove-2"/, 'Mara has sign-ins');
  const used = render({ used: new Set([1, 2, 3]) });
  assert.doesNotMatch(used, /id="remove-3"/, 'Noah is in a booking');
});

test('each person has the id and version the script needs, and nobody else\'s', () => {
  const html = render();
  assert.match(html, /<form class="person-actions" data-person="2" data-version="1"/);
  assert.match(html, /<form id="edit-2-form" data-edit="2" data-version="1"/);
  assert.match(html, /<form id="signin-12-form" data-signin="12"/);
  assert.match(html, /<form id="signin-14-form" data-signin="14"/);
  assert.match(html, /<form class="signin-add" data-attach="3"/);
  assert.match(html, /id="household"[\s\S]*?value="Example_Home"/);
});

test('the invite form lists the short codes in use, offers both roles, and says the app sends no mail', () => {
  const html = render();
  assert.match(html, /data-taken="LU,MA,NO,LE"/);
  assert.match(html, /<select id="invite-role" name="role"[^>]*><option value="member" selected>Member<\/option><option value="admin">Administrator<\/option>/);
  assert.match(html, /hushaut sends no mail/);
  const german = render({ language: 'de' });
  assert.match(german, /hushaut verschickt keine Mail/);
  assert.match(german, /<html lang="de">/);
});

test('the notice after a change shows only when asked for, and no text key shows as itself', () => {
  assert.doesNotMatch(render(), /Saved\./);
  assert.match(render({ saved: true }), /Saved\./);
  for (const language of ['en', 'de']) {
    assert.doesNotMatch(textOf(render({ language, saved: true })), /\b(?:admin|more|switch|error)\.[a-z_.]+\b/, language);
  }
});

test('a household with one person and nobody else still renders', () => {
  const html = render({ people: [luca], used: new Set() });
  assert.match(html, /Luca/);
  assert.doesNotMatch(html, /id="remove-/);
});

test('admin.* and switch.* exist in both languages with the same placeholders, German with du and ss', () => {
  const keys = table => Object.keys(table).filter(key => /^(admin|switch)\./.test(key)).sort();
  assert.deepEqual(keys(de), keys(en));
  assert.ok(keys(en).length >= 40);
  const holes = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  for (const key of keys(en)) {
    assert.deepEqual(holes(de[key]), holes(en[key]), key);
    assert.doesNotMatch(de[key], /ß/, `${key} writes ss`);
  }
  // The sentences the design fixes word for word.
  assert.equal(en['admin.intro'], 'Only administrators see this page. It shows the sign-in addresses of this household.');
  assert.equal(de['admin.intro'], 'Nur Administratoren sehen diese Seite. Die Seite zeigt die Anmeldeadressen dieses Haushalts.');
});
