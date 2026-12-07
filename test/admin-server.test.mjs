// The administration against a real server and real stores: who may open the
// page, who may call the API, and that an address is on the administration
// page for an active administrator of that household and nowhere else. Two
// households, one person (Mara) in both, with a different role in each.
//
// Luca is the administrator of the first household and Mara a member in it.
// Mara is the administrator of a second household, which holds an address
// ("other") that must never show in the first. Nora signs in with a valid
// token and belongs nowhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withApp } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';

const NORA = 'nora@example.com';
const OTHER = 'other@example.com';
const SECOND = 'second.sign-in@example.com';
const ADDRESSES = [LUCA, MARA, NORA, OTHER, SECOND];
const NOW = new Date('2026-12-05T14:05:09Z');

const as = email => ({ jwt: token({ email }) });
const body = res => JSON.parse(res.body);

/** Everything a response could carry an address in. */
const wholeAnswer = res => `${res.body}\n${JSON.stringify(res.headers)}`;
const addressesIn = text => ADDRESSES.filter(address => text.includes(address));

/** Two households. Returns the ids and the member ids. */
function seed(stores) {
  const home = stores.access.createHousehold({ email: LUCA, household: 'Example_Home', name: 'Luca', short: 'LU', language: 'en' }, NOW);
  const first = stores.forHousehold(home.household);
  const mara = first.members.invite({ email: MARA, name: 'Mara', short: 'MA', language: 'en', role: 'member' }, { by: home.member, now: NOW });
  const noah = first.members.add({ name: 'Noah', short: 'NO', language: 'de' }, { by: home.member, now: NOW });
  const flat = stores.access.createHousehold({ email: MARA, household: 'Example_Flat', name: 'Mara', short: 'MA', language: 'en' }, NOW);
  const second = stores.forHousehold(flat.household);
  second.members.invite({ email: OTHER, name: 'Olga', short: 'OL', language: 'de', role: 'member' }, { by: flat.member, now: NOW });
  return { a: home.household, b: flat.household, luca: home.member, mara: mara.id, noah: noah.id, maraInFlat: flat.member, first, second };
}

const adminOf = (stores, id, by) => stores.forHousehold(id).members.adminList({ by, now: NOW });

test('an administrator sees the addresses of this household on the page, and none of another household', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const res = await call(`/h/${s.a}/more/admin`, as(LUCA));
    assert.equal(res.status, 200);
    assert.match(res.body, /<title>Administration · hushaut<\/title>/);
    assert.deepEqual(addressesIn(res.body), [LUCA, MARA], 'this household\'s two addresses');
    assert.match(res.body, /Example_Home/);
    // Mara is administrator of the other household: there she sees her own and its address.
    const flat = await call(`/h/${s.b}/more/admin`, as(MARA));
    assert.equal(flat.status, 200);
    assert.deepEqual(addressesIn(flat.body), [MARA, OTHER]);
    assert.doesNotMatch(flat.body, /Example_Home/);
  }));

test('a member who is no administrator gets 403 and the answer holds no address, not even her own', () =>
  withApp(async ({ call, stores, lines }) => {
    const s = seed(stores);
    // Mara is a member here, and an administrator of the other household: that does not carry over.
    const res = await call(`/h/${s.a}/more/admin`, as(MARA));
    assert.equal(res.status, 403);
    assert.deepEqual(addressesIn(wholeAnswer(res)), []);
    // The household's name may show: she is a member of it, and the page is in its frame.
    assert.doesNotMatch(res.body, /signin-address|data-signin/);
    assert.match(res.body, /data-error="admin_only"/, 'the answer says why, in the frame, and does not talk about the sign-in');
    assert.doesNotMatch(res.body, /with another address|mit einer anderen Adresse/);
    assert.deepEqual(addressesIn(lines.join('\n')), [], 'and the log names none');
  }));

test('a valid token with no membership gets the same 404 as for a household that does not exist', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const stranger = await call(`/h/${s.a}/more/admin`, as(NORA));
    const nowhere = await call('/h/999/more/admin', as(NORA));
    assert.equal(stranger.status, 404);
    assert.equal(stranger.body, nowhere.body, 'the same body: an id tells nothing');
    assert.deepEqual(addressesIn(wholeAnswer(stranger)), []);
    // An invited address that was deactivated is a stranger as well.
    s.first.members.setActive(s.mara, { active: false, version: s.first.members.get(s.mara).version }, { by: s.luca, now: NOW });
    const gone = await call(`/h/${s.a}/more/admin`, as(MARA));
    assert.equal(gone.status, 404);
    assert.deepEqual(addressesIn(wholeAnswer(gone)), []);
  }));

test('every administration call is refused for a member, and nothing changes', () =>
  withApp(async ({ call, stores, db }) => {
    const s = seed(stores);
    const before = JSON.stringify([adminOf(stores, s.a, s.luca), s.first.household.get()]);
    const writes = db.get('SELECT total_changes() AS n').n;
    const at = path => `/h/${s.a}${path}`;
    const attempts = [
      ['PUT', '/api/household', { name: 'Example_Taken' }],
      ['POST', '/api/members/invite', { email: NORA, name: 'Nora', short: 'NR', language: 'en', role: 'admin' }],
      ['PUT', `/api/members/${s.noah}`, { name: 'Noah', short: 'NH', language: 'de', version: 1 }],
      ['POST', `/api/members/${s.noah}/attach`, { email: NORA }],
      ['POST', `/api/members/${s.mara}/role`, { role: 'admin', version: 1 }],
      ['POST', `/api/members/${s.luca}/role`, { role: 'member', version: 1 }],
      ['POST', `/api/members/${s.noah}/active`, { active: false, version: 1 }],
      ['POST', `/api/members/${s.noah}/remove`, {}],
      ['POST', '/api/members/add', { name: 'Nora', short: 'NR', language: 'en' }],
      ['POST', '/api/signins/1/remove', {}],
    ];
    for (const [method, path, sent] of attempts) {
      const res = await call(at(path), { method, ...as(MARA), body: sent });
      assert.equal(res.status, 403, `${method} ${path}`);
      assert.deepEqual(addressesIn(wholeAnswer(res)), [], `${method} ${path}`);
    }
    assert.equal(db.get('SELECT total_changes() AS n').n, writes, 'no row was written');
    assert.equal(JSON.stringify([adminOf(stores, s.a, s.luca), s.first.household.get()]), before);
  }));

test('the administration calls of a stranger are 404 and change nothing', () =>
  withApp(async ({ call, stores, db }) => {
    const s = seed(stores);
    const writes = db.get('SELECT total_changes() AS n').n;
    for (const [method, path, sent] of [
      ['POST', '/api/members/invite', { email: NORA, name: 'Nora', short: 'NR', language: 'en', role: 'admin' }],
      ['PUT', '/api/household', { name: 'Example_Taken' }],
    ]) {
      const res = await call(`/h/${s.a}${path}`, { method, ...as(NORA), body: sent });
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    assert.equal(db.get('SELECT total_changes() AS n').n, writes);
  }));

test('an administrator adds a person with a stay and the answer returns it', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const res = await call(`/h/${s.a}/api/members/add`, { method: 'POST', ...as(LUCA), body: { name: 'Olga', short: 'OL', language: 'de', moved_in: '2026-01-05', moved_out: '2026-06-30' } });
    assert.equal(res.status, 201);
    const added = body(res);
    assert.deepEqual([added.moved_in, added.moved_out], ['2026-01-05', '2026-06-30']);
    const stored = s.first.members.get(added.id);
    assert.deepEqual([stored.moved_in, stored.moved_out], ['2026-01-05', '2026-06-30']);
    const plain = body(await call(`/h/${s.a}/api/members/add`, { method: 'POST', ...as(LUCA), body: { name: 'Pia', short: 'PI', language: 'de' } }));
    assert.deepEqual([plain.moved_in, plain.moved_out], [null, null], 'no stay stays unset');
  }));

test('an administrator invites, adds a second address, promotes, edits, deactivates, reactivates and renames: no answer holds an address', () =>
  withApp(async ({ call, stores, lines }) => {
    const s = seed(stores);
    const at = path => `/h/${s.a}${path}`;
    const send = (method, path, sent) => call(at(path), { method, ...as(LUCA), body: sent });
    const seen = [];
    const note = res => { seen.push(wholeAnswer(res)); return res; };

    const invited = note(await send('POST', '/api/members/invite', { email: NORA, name: 'Nora', short: 'NR', language: 'en', role: 'member' }));
    assert.equal(invited.status, 201);
    const nora = body(invited);
    assert.deepEqual(Object.keys(nora).sort(), ['id', 'language', 'name', 'role', 'short']);
    assert.equal(nora.role, 'member');

    // Nora signs in now: an invitation is a membership, no other step.
    assert.equal((await call(at('/'), as(NORA))).status, 200);

    const attached = note(await send('POST', `/api/members/${nora.id}/attach`, { email: SECOND }));
    assert.equal(attached.status, 200);
    assert.deepEqual(body(attached), { id: nora.id });
    const page = await call(at('/more/admin'), as(LUCA));
    assert.deepEqual(addressesIn(page.body), [LUCA, MARA, NORA, SECOND]);

    const row = () => adminOf(stores, s.a, s.luca).find(m => m.id === nora.id);
    const role = note(await send('POST', `/api/members/${nora.id}/role`, { role: 'admin', version: row().version }));
    assert.equal(role.status, 200);
    assert.equal(body(role).role, 'admin');
    assert.equal(body(role).version, row().version, 'the answer carries the stored version');

    const edited = note(await send('PUT', `/api/members/${nora.id}`, { name: 'Nora K', short: 'NK', language: 'de', version: row().version }));
    assert.equal(edited.status, 200);
    assert.deepEqual(Object.keys(body(edited)).sort(), ['language', 'moved_in', 'moved_out', 'name', 'short', 'version']);

    const stale = note(await send('POST', `/api/members/${nora.id}/active`, { active: false, version: 1 }));
    assert.equal(stale.status, 409);
    assert.equal(body(stale).field, 'version');
    const off = note(await send('POST', `/api/members/${nora.id}/active`, { active: false, version: row().version }));
    assert.equal(off.status, 200);
    assert.equal(body(off).active, false);
    assert.equal((await call(at('/'), as(NORA))).status, 404, 'deactivated: the household does not exist for her');
    const on = note(await send('POST', `/api/members/${nora.id}/active`, { active: true, version: row().version }));
    assert.equal(body(on).active, true);
    assert.equal((await call(at('/'), as(NORA))).status, 200, 'reactivating restores the sign-in');

    const signIn = row().signIns.find(entry => entry.address === SECOND);
    const removed = note(await send('POST', `/api/signins/${signIn.id}/remove`, {}));
    assert.equal(removed.status, 200);
    assert.deepEqual(body(removed), { id: signIn.id });
    assert.deepEqual(row().signIns.map(entry => entry.address), [NORA]);

    const renamed = note(await send('PUT', '/api/household', { name: 'Example_Renamed' }));
    assert.equal(renamed.status, 200);
    assert.deepEqual(body(renamed), { name: 'Example_Renamed' });
    assert.match((await call(at('/more/admin'), as(LUCA))).body, /value="Example_Renamed"/);

    // Noah has no sign-in and no booking: an administrator removes him.
    const gone = note(await send('POST', `/api/members/${s.noah}/remove`, {}));
    assert.equal(gone.status, 200);

    assert.deepEqual(addressesIn(seen.join('\n')), [], 'none of the answers, headers included, holds an address');
    assert.deepEqual(addressesIn(lines.join('\n')), [], 'nor the log');
  }));

test('the last administrator with a sign-in cannot be demoted, unsigned or deactivated, and the refusal is in words', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const at = path => `/h/${s.a}${path}`;
    const luca = () => adminOf(stores, s.a, s.luca).find(m => m.id === s.luca);
    const demote = await call(at(`/api/members/${s.luca}/role`), { method: 'POST', ...as(LUCA), body: { role: 'member', version: luca().version } });
    assert.equal(demote.status, 409);
    assert.equal(body(demote).field, 'member');
    assert.doesNotMatch(body(demote).error, /^error\./, 'a text, not a key');
    assert.deepEqual(addressesIn(wholeAnswer(demote)), []);
    const unsign = await call(at(`/api/signins/${luca().signIns[0].id}/remove`), { method: 'POST', ...as(LUCA), body: {} });
    assert.equal(unsign.status, 409);
    const self = await call(at(`/api/members/${s.luca}/active`), { method: 'POST', ...as(LUCA), body: { active: false, version: luca().version } });
    assert.equal(self.status, 409);
    assert.equal(luca().role, 'admin');
    assert.equal(luca().active, 1);
  }));

test('an invited address that is taken in this household is refused without saying who has it, and is fine in another household', () =>
  withApp(async ({ call, stores }) => {
    const s = seed(stores);
    const taken = await call(`/h/${s.a}/api/members/invite`, { method: 'POST', ...as(LUCA), body: { email: MARA, name: 'Mara Two', short: 'MT', language: 'en' } });
    assert.equal(taken.status, 409);
    assert.equal(body(taken).field, 'email');
    assert.deepEqual(addressesIn(wholeAnswer(taken)), []);
    // OTHER is a member of the second household only; the first may invite the same address.
    const fine = await call(`/h/${s.a}/api/members/invite`, { method: 'POST', ...as(LUCA), body: { email: OTHER, name: 'Olga', short: 'OL', language: 'de' } });
    assert.equal(fine.status, 201);
    assert.equal(body(fine).role, 'member', 'the role defaults to member');
    assert.deepEqual(addressesIn((await call(`/h/${s.b}/more/admin`, as(MARA))).body), [MARA, OTHER]);
  }));

test('a GET of the administration page changes nothing', () =>
  withApp(async ({ call, stores, db }) => {
    const s = seed(stores);
    const writes = db.get('SELECT total_changes() AS n').n;
    for (const path of [`/h/${s.a}/more/admin`, `/h/${s.a}/more/admin?saved=1`]) {
      assert.equal((await call(path, as(LUCA))).status, 200);
    }
    assert.equal(db.get('SELECT total_changes() AS n').n, writes);
  }));

test('the sentinel walk: an address is on the administration page and on no other page, for the administrator and for the member', () =>
  withApp(async ({ call, stores, lines }) => {
    const s = seed(stores);
    const pages = ['/', '/expenses', '/expenses/new', '/settle', '/more', '/more/profile', '/more/members', '/more/start', '/more/privacy', '/more/export'];
    for (const who of [LUCA, MARA]) {
      for (const path of pages) {
        const res = await call(`/h/${s.a}${path}`, as(who));
        // A page the app does not have yet is a 404; one it has must be free of addresses.
        assert.ok([200, 404].includes(res.status), `${who} ${path}: ${res.status}`);
        assert.deepEqual(addressesIn(wholeAnswer(res)), [], `${who} ${path}`);
      }
    }
    // The administrator's own copy of the page is the one place.
    assert.deepEqual(addressesIn((await call(`/h/${s.a}/more/admin`, as(LUCA))).body), [LUCA, MARA]);
    assert.deepEqual(addressesIn(lines.join('\n')), []);
  }));
