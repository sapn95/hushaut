// Part B on the server: the share target in the manifest, the route behind it,
// the markers the new-expense page reads, the camera permission, and the
// hand-over helpers the page script uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, ORIGIN, withApp, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { raw } from './fixtures/raw.mjs';
import { manifest } from '../src/web/manifest.mjs';
import { HANDOVER_CACHE, HANDOVER_FILE, HANDOVER_MAX_AGE_MS, HANDOVER_META, sweepHandover, takeHandover } from '../public/lib/handover.js';

const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};

test('the manifest names a share target: a POST of a multipart form to /share with title, text, url and pictures or PDFs', () => {
  const { share_target: target, start_url: start, scope } = manifest('1.2.3');
  assert.equal(target.action, '/share');
  assert.ok(target.action.startsWith(scope), 'inside the scope');
  assert.equal(target.method, 'POST');
  assert.equal(target.enctype, 'multipart/form-data');
  assert.deepEqual(target.params, { title: 'title', text: 'text', url: 'url', files: [{ name: 'files', accept: ['image/*', 'application/pdf'] }] });
  assert.equal(start, '/', 'start_url has no household either: /share picks one the same way');
  assert.ok(!/\/h\//.test(JSON.stringify(target)), 'the manifest is one per installation, so no household in it');
});

test('the manifest the server sends carries it', () => withApp(async ({ call }) => {
  const sent = JSON.parse((await call('/manifest.webmanifest')).body);
  assert.equal(sent.share_target.action, '/share');
}));

test('/share sends a member with one household to its form for a new expense, with the marker the worker set or none', () => withHome(async ({ call, bare, members }) => {
  people(members);
  const jwt = token({ email: LUCA });
  const marked = await bare('/share?shared=1', { jwt });
  assert.equal(marked.status, 303);
  assert.equal(marked.headers.location, '/h/1/expenses/new?shared=1');
  for (const query of ['', '?shared=0', '?shared=1%00', '?shared=none', '?shared=<script>', '?other=1', '?shared=11']) {
    const res = await bare(`/share${query}`, { jwt });
    assert.equal(res.headers.location, '/h/1/expenses/new?shared=none', query);
  }
  assert.equal((await call('/share', { jwt, headers: {} })).status, 303);
}));

test('/share needs the sign-in like everything else, and a person with no household goes where the root sends them', () => withHome(async ({ bare, members }) => {
  people(members);
  assert.equal((await bare('/share?shared=1', { jwt: null })).status, 403);
  // A founder with no household is sent to start one; a stranger without the right gets the 403 page.
  const stranger = await bare('/share?shared=1', { jwt: token({ email: NORA }) });
  assert.equal(stranger.status, 403);
}));

test('/share with several households follows the hint cookie and else the choice page', () => withHome(async ({ bare, members, call }) => {
  people(members);
  const created = await call('/api/households', { method: 'POST', jwt: token({ email: LUCA }), body: { household: 'Example_Second', name: 'Luca', short: 'LU', start_month: '2026-12', language: 'de' } });
  assert.equal(created.status, 201, created.body);
  const jwt = token({ email: LUCA });
  assert.equal((await bare('/share?shared=1', { jwt })).headers.location, '/switch');
  assert.equal((await bare('/share?shared=1', { jwt, headers: { cookie: 'hushaut_h=2' } })).headers.location, '/h/2/expenses/new?shared=1');
  assert.equal((await bare('/share?shared=1', { jwt, headers: { cookie: 'hushaut_h=99' } })).headers.location, '/switch', 'a hint for a household that is not theirs is ignored');
}, { founders: [LUCA] }));

test('a POST to /share with no worker is answered with a redirect, whatever it carries, and its body is never read', () => withHome(async ({ port, members, db }) => {
  people(members);
  const headers = { 'cf-access-jwt-assertion': token({ email: LUCA }), 'content-type': 'multipart/form-data; boundary=x', 'transfer-encoding': 'chunked' };
  const before = db.get('SELECT total_changes() AS n').n;
  // Forty pieces of 64 KiB: the body limit of the other writes is 16 KiB, and nothing reads this one at all.
  const piece = `10000\r\n${'A'.repeat(65536)}\r\n`;
  const res = await raw(port, { method: 'POST', target: '/share', headers, pieces: Array.from({ length: 40 }, () => piece), gap: 5, wait: 3000 });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/h/1/expenses/new?shared=none');
  assert.equal(res.headers.connection, 'close', 'the unread body is not left on a connection that is kept');
  assert.equal(db.get('SELECT total_changes() AS n').n, before, 'nothing was written');
  // An announced length is not read either.
  const announced = await raw(port, { method: 'POST', target: '/share', headers: { 'cf-access-jwt-assertion': headers['cf-access-jwt-assertion'], 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(50 * 1024 * 1024) }, pieces: [], wait: 1500 });
  assert.equal(announced.status, 303);
  // Without the sign-in it is the 403 of every other path.
  const anonymous = await raw(port, { method: 'POST', target: '/share', headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': '5' }, pieces: ['hello'], wait: 1000 });
  assert.equal(anonymous.status, 403);
  assert.equal(anonymous.headers.connection, 'close', 'a refusal leaves the unread body on no kept connection either');
}));

test('only /share has this exception: another write without the custom header is still refused, and so is a POST to /share under a household', () => withHome(async ({ call, members }) => {
  people(members);
  assert.equal((await call('/api/expenses', { method: 'POST', body: {}, xhr: false })).status, 403);
  assert.equal((await call('/h/1/share', { method: 'POST', body: {}, xhr: false })).status, 403);
  assert.equal((await call('/shares', { method: 'POST', body: {}, xhr: false })).status, 403);
  const withHeader = await call('/share', { method: 'POST', body: {}, xhr: false, headers: { 'content-type': 'multipart/form-data; boundary=x' } });
  assert.equal(withHeader.status, 303);
}));

test('the new-expense page: the scan buttons come with the page, the marker is passed on, and the edit page has none', () => withHome(async ({ call, members }) => {
  people(members);
  const plain = (await call('/expenses/new')).body;
  for (const id of ['scan-camera', 'scan-photo', 'scan-file', 'scan-video', 'scan-close', 'scan-box', 'scan-creditor', 'scan-iban', 'scan-reference']) assert.match(plain, new RegExp(`id="${id}"`), id);
  assert.match(plain, /accept="image\/\*"/);
  assert.doesNotMatch(plain, /id="scan-file"[^>]*capture=|id="scan-photo"[^>]*capture=/, 'no capture attribute on the scanner, so the person may take a photo or choose one');
  // The receipt photo has the one capture hint of the page, on an input of its own that a button opens on a touch screen: the plain field still lets a person choose a file.
  assert.equal((plain.match(/capture=/g) ?? []).length, 1);
  assert.match(plain, /id="receipt-camera-file"[^>]*capture="environment"/);
  assert.doesNotMatch(plain, /id="receipt-file"[^>]*capture=/);
  assert.match(plain, /<script type="module" src="\/static\/0\.0\.0-test\/scan\.js">/);
  assert.match(plain, /Rechnung scannen/);
  assert.match(plain, /Foto wählen/);
  assert.doesNotMatch(plain, /data-shared/);
  assert.ok(plain.indexOf('id="scan"') < plain.indexOf('id="expense-form"') && plain.indexOf('id="expense-form"') < plain.indexOf('id="scan-box"'), 'buttons above the form, box under it');
  const shared = (await call('/expenses/new?shared=1')).body;
  assert.match(shared, /<div id="scan" class="scan" data-shared="1"/);
  const none = (await call('/expenses/new?shared=none')).body;
  assert.doesNotMatch(none, /data-shared/);
  assert.match(none, /nur in der installierten App auf Android/);
  const other = (await call('/expenses/new?shared=%3Cscript%3E')).body;
  assert.doesNotMatch(other, /data-shared|installierten App auf Android|<script>/);
  const english = (await call('/expenses/new', { jwt: token({ email: MARA }) })).body;
  assert.match(english, /Scan bill/);
  assert.match(english, /Choose photo/);
  // Nothing of a payload is in the markup: the page is the same for every visit and holds no bill.
  assert.doesNotMatch(plain, /SPC|CH44/);
  // An edit and a repeating entry have no scanner.
  await call('/api/expenses', { method: 'POST', body: { amount: 1000, purpose: 'Example_Coop', category: 'groceries', paid_by: 1, day: '2026-12-04', split: { mode: 'equal', members: [1, 2] }, client_id: 'c1' } });
  const edit = (await call('/expenses/1/edit')).body;
  assert.doesNotMatch(edit, /id="scan"|scan\.js/);
  assert.doesNotMatch((await call('/repeating/new')).body, /id="scan"/);
}));

test('the camera is allowed for this site and nothing else of the kind is, on every answer; the content security policy is unchanged', () => withHome(async ({ call, members }) => {
  people(members);
  for (const path of ['/expenses/new', '/api/members', '/static/0.0.0-test/scan.js', '/manifest.webmanifest', '/sw.js', '/nowhere']) {
    const res = await call(path);
    assert.equal(res.headers['permissions-policy'], 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()', path);
    assert.match(res.headers['content-security-policy'], /^default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'/);
    assert.doesNotMatch(res.headers['content-security-policy'], /blob:|unsafe|media-src/);
  }
  assert.ok(ORIGIN);
}));

// ---------------------------------------------------------------------------
// The helpers the page uses to collect a hand-over.

const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);

/** A cache storage with one entry set: `meta` (an object or raw text) and optionally a file. */
function storage({ meta, file, refuse = [] } = {}) {
  const state = { held: meta !== undefined || file !== undefined, deleted: 0 };
  const guard = op => { if (refuse.includes(op)) throw new Error(`refused ${op}`); };
  const answers = { [HANDOVER_META]: () => (meta === undefined ? undefined : new Response(typeof meta === 'string' ? meta : JSON.stringify(meta))), [HANDOVER_FILE]: () => (file ? new Response(file) : undefined) };
  return Object.assign(state, {
    has: async name => { guard('has'); return state.held && name === HANDOVER_CACHE; },
    open: async () => { guard('open'); return { match: async key => { guard('match'); return answers[key](); } }; },
    delete: async () => { guard('delete'); state.held = false; state.deleted += 1; return true; },
  });
}

test('takeHandover returns what was shared and deletes it before anything else is done with it', async () => {
  const blob = new Blob(['pdf'], { type: 'application/pdf' });
  const held = storage({ meta: { at: T0 - 1000, title: 'Example_Shop', text: 'CHF 4.50', file: { name: 'bill.pdf', type: 'application/pdf', size: 3 } }, file: blob });
  const item = await takeHandover(held, T0);
  assert.equal(item.title, 'Example_Shop');
  assert.equal(item.text, 'CHF 4.50');
  assert.deepEqual({ name: item.file.name, type: item.file.type, size: item.file.blob.size }, { name: 'bill.pdf', type: 'application/pdf', size: 3 });
  assert.equal(held.held, false);
  assert.equal(await takeHandover(held, T0), null, 'a second look finds nothing');
  const words = await takeHandover(storage({ meta: { at: T0, title: 7, text: null, file: null } }), T0);
  assert.deepEqual(words, { title: '7', text: '', file: null });
});

test('takeHandover gives nothing, and still deletes, for a stale, a future-dated, a broken or an incomplete entry, and survives a refusing browser', async () => {
  for (const meta of [{ at: T0 - HANDOVER_MAX_AGE_MS - 1 }, { at: T0 + 5000 }, { at: 'now' }, {}, 'not json', null]) {
    const held = storage({ meta });
    assert.equal(await takeHandover(held, T0), null, JSON.stringify(meta));
    assert.equal(held.held, false);
  }
  assert.equal((await takeHandover(storage({ meta: { at: T0 - HANDOVER_MAX_AGE_MS } }), T0))?.title, '', 'exactly ten minutes is still fresh');
  assert.equal(await takeHandover(storage(), T0), null);
  const noFile = await takeHandover(storage({ meta: { at: T0, file: { name: 'a.png', type: 'image/png' } } }), T0);
  assert.equal(noFile.file, null, 'a description of a file that is not there');
  for (const refuse of [['has'], ['open'], ['match']]) assert.equal(await takeHandover(storage({ meta: { at: T0 }, refuse }), T0), null, refuse.join());
  const stubborn = storage({ meta: { at: T0 }, refuse: ['open', 'delete'] });
  assert.equal(await takeHandover(stubborn, T0), null, 'even a delete that fails ends quietly');
});

test('sweepHandover deletes an old or unreadable hand-over and keeps a fresh one', async () => {
  const old = storage({ meta: { at: T0 - HANDOVER_MAX_AGE_MS - 1 } });
  await sweepHandover(old, T0);
  assert.equal(old.held, false);
  const young = storage({ meta: { at: T0 - 1000 } });
  await sweepHandover(young, T0);
  assert.equal(young.held, true);
  const broken = storage({ meta: 'x' });
  await sweepHandover(broken, T0);
  assert.equal(broken.held, false);
  const none = storage();
  await sweepHandover(none, T0);
  assert.equal(none.deleted, 0);
  await sweepHandover(storage({ meta: { at: T0 }, refuse: ['open', 'delete'] }), T0);
});
