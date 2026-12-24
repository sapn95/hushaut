// Member pictures: the sniffing, the store, the routes against a real server,
// the pages that show a picture instead of the initials, the export and the log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { raw } from './fixtures/raw.mjs';
import { NOW, thrown, withLedger } from './fixtures/ledger.mjs';
import { asBody, jpeg, png, webp } from './fixtures/picture.mjs';
import { PICTURE_MAX, sniffImage } from '../src/store/pictures.mjs';
import { ForbiddenError, NotFoundError, ValidationError } from '../src/store/errors.mjs';

const MARA_JWT = () => token({ email: MARA });
const NORA_JWT = () => token({ email: NORA });
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};

test('sniffImage knows JPEG, PNG and WebP by their first bytes, and nothing else', () => {
  assert.equal(sniffImage(jpeg()), 'image/jpeg');
  assert.equal(sniffImage(png()), 'image/png');
  assert.equal(sniffImage(webp()), 'image/webp');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>');
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(30)]);
  const riffWav = Buffer.concat([Buffer.from('RIFF'), Buffer.from([30, 0, 0, 0]), Buffer.from('WAVE'), Buffer.alloc(26)]);
  const short = webp();
  short.writeUInt32LE(7, 4);
  for (const bad of [svg, gif, riffWav, short, Buffer.alloc(40), Buffer.from([0xff, 0xd8]), 'text', null, new Uint8Array(40)]) assert.equal(sniffImage(bad), null);
});

test('store: a person sets their own picture, the type comes from the bytes, and a replace is a replace', () => withLedger(({ stores, db, ctx }) => {
  const set = stores.pictures.set(1, png(), ctx(1));
  assert.equal(set.type, 'image/png');
  assert.match(set.etag, /^[0-9a-f]{16}$/);
  assert.deepEqual(stores.pictures.get(1).bytes, png());
  assert.equal(stores.members.get(1).picture, set.etag, 'the member carries the digest, for the address of the picture');
  assert.equal(stores.members.get(2).picture, null);
  assert.equal(stores.pictures.set(1, jpeg(), ctx(1)).type, 'image/jpeg');
  assert.deepEqual(db.all("SELECT action FROM op WHERE entity = 'member' AND action LIKE 'picture%' ORDER BY id").map(r => r.action), ['picture_set', 'picture_replace']);
  assert.equal(db.all('SELECT before, after FROM op WHERE action LIKE ?', 'picture%').every(r => r.before === null && r.after === null), true, 'the history never holds a picture');
}));

test('store: nobody sets another person\'s picture, not even an administrator; the checks name the field image', () => withLedger(({ stores, ctx }) => {
  assert.ok(thrown(() => stores.pictures.set(2, png(), ctx(1))) instanceof ForbiddenError);
  assert.ok(thrown(() => stores.pictures.set(1, png(), { by: null, now: NOW })) instanceof ForbiddenError);
  const refused = (bytes, key) => { const e = thrown(() => stores.pictures.set(1, bytes, ctx(1))); assert.ok(e instanceof ValidationError); assert.deepEqual([e.field, e.key], ['image', key]); };
  refused(Buffer.alloc(0), 'error.picture.empty');
  refused('not bytes', 'error.picture.empty');
  refused(Buffer.concat([jpeg(), Buffer.alloc(PICTURE_MAX)]), 'error.picture.size');
  refused(Buffer.from('<svg></svg>'.repeat(5)), 'error.picture.type');
  assert.equal(stores.pictures.get(1), undefined, 'nothing was stored');
  assert.equal(stores.pictures.set(1, Buffer.concat([jpeg(), Buffer.alloc(PICTURE_MAX - jpeg().length)]), ctx(1)).type, 'image/jpeg', 'exactly the limit is fine');
}));

test('store: a person or an administrator removes a picture, a member may not remove another\'s, and no picture means no history row', () => withLedger(({ stores, db, ctx }) => {
  stores.pictures.set(2, png(), ctx(2));
  assert.equal(thrown(() => stores.pictures.remove(2, ctx(2))), undefined);
  stores.pictures.set(2, png(), ctx(2));
  assert.deepEqual(stores.pictures.remove(2, ctx(1)), { removed: true }, 'the administrator removes it');
  assert.deepEqual(stores.pictures.remove(2, ctx(1)), { removed: false });
  assert.equal(db.all("SELECT 1 FROM op WHERE action = 'picture_remove'").length, 2);
  stores.pictures.set(1, png(), ctx(1));
  assert.ok(thrown(() => stores.pictures.remove(1, ctx(2))) instanceof ForbiddenError, 'Mara is no administrator');
  assert.ok(thrown(() => stores.pictures.remove(99, ctx(1))) instanceof NotFoundError);
}));

test('store: removing a member takes the picture with them, and the export knows of it without holding it', () => withLedger(({ stores, db, ctx }) => {
  stores.pictures.set(2, png(), ctx(2));
  const data = stores.exporter.data();
  assert.deepEqual(data.members.map(m => m.has_picture), [false, true]);
  assert.equal(JSON.stringify(data).includes(png().toString('base64')), false);
  assert.equal(JSON.stringify(data).includes('image/png'), false);
  stores.members.remove(2, ctx(1));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_picture').n, 0);
}));

test('routes: upload, show with the ETag, and answer 304 to the same one; the address with ?v= is cached for good', () => withHome(async ({ call, members }) => {
  people(members);
  const put = await call('/api/picture', { method: 'PUT', body: asBody(png()) });
  assert.equal(put.status, 200);
  const { picture } = JSON.parse(put.body);
  const got = await call('/members/1/picture');
  assert.equal(got.status, 200);
  assert.equal(got.headers['content-type'], 'image/png', 'no charset on an image');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.equal(got.headers.etag, `"${picture}"`);
  assert.equal(got.headers['cache-control'], 'private, no-cache');
  assert.deepEqual(got.raw, png());
  const again = await call('/members/1/picture', { headers: { 'if-none-match': got.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.raw.length, 0);
  assert.equal('content-length' in again.headers, false, 'a 304 has no body and names no length');
  assert.equal(got.headers['content-length'], String(png().length), 'the 200 keeps its length');
  const versioned = await call(`/members/1/picture?v=${picture}`);
  assert.equal(versioned.headers['cache-control'], 'private, max-age=31536000, immutable');
  assert.equal((await call('/members/1/picture?v=other')).headers['cache-control'], 'private, no-cache', 'a version that is not the digest is not cached for good');
  // The other member of the household sees it, and the missing ones are 404.
  assert.equal((await call('/members/1/picture', { jwt: MARA_JWT() })).status, 200);
  assert.equal((await call('/members/2/picture')).status, 404);
  assert.equal((await call('/members/99/picture')).status, 404);
}));

test('routes: the household of a picture is the household of the one asking', () => withHome(async ({ call, bare, members, stores }) => {
  people(members);
  await call('/api/picture', { method: 'PUT', body: asBody(jpeg()) });
  stores.access.createHousehold({ email: NORA, household: 'Other', name: 'Nora', short: 'NO', language: 'de' }, NOW);
  assert.notEqual((await bare('/h/1/members/1/picture', { jwt: NORA_JWT() })).status, 200, 'a stranger gets no picture');
  assert.equal((await bare('/h/2/members/1/picture', { jwt: NORA_JWT() })).status, 404, 'the member of household 1 is nobody in household 2');
  assert.notEqual((await bare('/h/1/members/1/picture', { jwt: null })).status, 200);
}));

test('routes: a wrong type, empty, bad base64, a body that is too big and a write from another site are refused', () => withHome(async ({ call, members, db }) => {
  people(members);
  const text = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  for (const body of [asBody(text), { image: '' }, { image: '***not base64***' }, { image: 5 }, {}]) {
    const res = await call('/api/picture', { method: 'PUT', body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(JSON.parse(res.body).field, 'image');
  }
  const big = await call('/api/picture', { method: 'PUT', body: asBody(Buffer.concat([jpeg(), Buffer.alloc(PICTURE_MAX)])) });
  assert.equal(big.status, 400, 'over the limit of the store, inside the limit of the body');
  assert.equal(JSON.parse(big.body).error.length > 0, true);
  const huge = await call('/api/picture', { method: 'PUT', body: asBody(Buffer.alloc(PICTURE_MAX * 2, 1)) });
  assert.equal(huge.status, 413);
  assert.equal((await call('/api/picture', { method: 'PUT', body: asBody(png()), site: 'cross-site' })).status, 403);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_picture').n, 0);
  // The limit is the picture route's own: the others keep the small one.
  assert.equal((await call('/api/events', { method: 'POST', body: { pad: 'x'.repeat(100_000) } })).status, 413);
}));

test('routes: a person removes their own picture, an administrator anybody\'s, a member not another\'s; an administrator cannot set one', () => withHome(async ({ call, members, db }) => {
  people(members);
  await call('/api/picture', { method: 'PUT', body: asBody(png()), jwt: MARA_JWT() });
  assert.equal((await call('/api/members/2/picture', { method: 'DELETE', jwt: MARA_JWT(), body: {} })).status, 403, 'the route is for administrators; Mara has her own');
  assert.deepEqual(JSON.parse((await call('/api/members/2/picture', { method: 'DELETE', body: {} })).body), { removed: true });
  assert.equal((await call('/members/2/picture')).status, 404);
  await call('/api/picture', { method: 'PUT', body: asBody(jpeg()), jwt: MARA_JWT() });
  assert.deepEqual(JSON.parse((await call('/api/picture', { method: 'DELETE', jwt: MARA_JWT(), body: {} })).body), { removed: true });
  assert.deepEqual(JSON.parse((await call('/api/picture', { method: 'DELETE', jwt: MARA_JWT(), body: {} })).body), { removed: false });
  assert.equal((await call('/api/members/2/picture', { method: 'PUT', body: asBody(png()) })).status, 405, 'there is no route to set it for somebody else');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_picture').n, 0);
}));

test('pages: a picture replaces the initials with an image and an alt text, and the initials stay without one', () => withHome(async ({ call, members }) => {
  people(members);
  await call('/api/picture', { method: 'PUT', body: asBody(png()) });
  const list = (await call('/more/members')).body;
  assert.match(list, /<img class="avatar-img" src="\/h\/1\/members\/1\/picture\?v=[0-9a-f]{16}" alt="Foto von Luca"/);
  assert.equal(/members\/2\/picture/.test(list), false, 'Mara has none');
  assert.match(list, /MA/, 'and Mara keeps her initials');
  const profile = (await call('/more/profile')).body;
  assert.match(profile, /id="picture-file"/);
  assert.match(profile, /<canvas[^>]*id="picture-canvas"[^>]*width="256"[^>]*height="256"/);
  assert.match(profile, /picture\.js/);
  assert.equal(/blob:/.test(profile), false, 'the policy has no blob: source');
  const mara = (await call('/more/profile', { jwt: MARA_JWT(), language: 'en' })).body;
  assert.equal(mara.includes('id="picture-remove"'), false, 'no remove button without a picture');
  const admin = (await call('/more/admin')).body;
  assert.match(admin, /members\/1\/picture/);
  assert.equal(/data-picture/.test(admin), true);
  assert.equal(/id="picture-2"|data-picture="2"/.test(admin), false, 'the administration can remove a picture only where there is one');
}));

test('administration: the dialog that removes somebody\'s picture names the person, in both languages', async () => {
  // The name carries markup: a name may, and the sentence of a dialog has to show it escaped like every other place.
  const sentences = { de: 'Mara &lt;b&gt; kann sp\u00e4ter ein neues Bild w\u00e4hlen.', en: 'Mara &lt;b&gt; can choose a new picture later.' };
  for (const [language, sentence] of Object.entries(sentences)) {
    await withHome(async ({ call, members }) => {
      members.create({ email: LUCA, name: 'Luca', short: 'LU', language });
      members.create({ email: MARA, name: 'Mara <b>', short: 'MA', language: 'en' });
      await call('/api/picture', { method: 'PUT', jwt: MARA_JWT(), body: asBody(png()) });
      const admin = (await call('/more/admin')).body;
      assert.ok(admin.includes('id="picture-2"'), `${language}: the dialog for Mara's picture is on the page`);
      assert.ok(admin.slice(admin.indexOf('id="picture-2"')).includes(sentence), `${language}: the sentence names Mara`);
      assert.equal(admin.includes('Mara <b>'), false, `${language}: the name is nowhere on the page as markup`);
      // No text a person reads is left with a placeholder nobody filled. The templates the scripts fill themselves live in data- attributes.
      assert.equal(/\{[a-z_]+\}/.test(admin.replace(/\sdata-[a-z-]+="[^"]*"/g, '')), false, `${language}: no unfilled placeholder`);
    });
  }
});

test('the log holds no picture, no size, no type', () => withHome(async ({ call, members, lines }) => {
  people(members);
  await call('/api/picture', { method: 'PUT', body: asBody(png()) });
  await call('/members/1/picture');
  await call('/api/picture', { method: 'DELETE', body: {} });
  const all = lines.join('\n');
  assert.equal(all.includes(png().toString('base64').slice(0, 20)), false);
  assert.equal(/image\/png|\bbytes\b/.test(all), false);
}));

test('routes: the picture is sent as a file that can never run as a page', () => withHome(async ({ call, members }) => {
  people(members);
  await call('/api/picture', { method: 'PUT', body: asBody(jpeg()) });
  const got = await call('/members/1/picture');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.equal(got.headers['content-type'], 'image/jpeg', 'the type comes from the bytes');
  assert.match(got.headers['content-disposition'], /^attachment/);
  assert.match(got.headers['content-security-policy'], /^default-src 'none'; sandbox$/);
}));

test('routes: a person of another household can neither set, remove nor read a picture here, and nothing changes', () => withHome(async ({ call, bare, members, stores, db }) => {
  people(members);
  await call('/api/picture', { method: 'PUT', body: asBody(jpeg()) });
  stores.access.createHousehold({ email: NORA, household: 'Other', name: 'Nora', short: 'NO', language: 'de' }, NOW);
  // Nora is the administrator of household 2, which does not help her in household 1.
  const nora = (path, method, body) => bare(path, { method, body, jwt: NORA_JWT() });
  assert.equal((await nora('/h/1/api/picture', 'PUT', asBody(png()))).status, 404);
  assert.equal((await nora('/h/1/api/picture', 'DELETE', {})).status, 404);
  assert.equal((await nora('/h/1/api/members/1/picture', 'DELETE', {})).status, 404);
  assert.equal((await nora('/h/1/members/1/picture', 'GET')).status, 404);
  // Her own household cannot be pointed at a member of household 1 either.
  assert.equal((await nora('/h/2/api/members/1/picture', 'DELETE', {})).status, 404);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_picture').n, 1);
  assert.equal(db.get('SELECT type FROM member_picture').type, 'image/jpeg');
}));

test('routes: a picture upload that grows past its limit without a content-length is stopped at the limit, not buffered', () => withHome(async ({ members, port }) => {
  people(members);
  const headers = { 'cf-access-jwt-assertion': token({ email: LUCA }), 'sec-fetch-site': 'same-origin', origin: 'https://hushaut.example.com', 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json', 'transfer-encoding': 'chunked' };
  const piece = size => `${size.toString(16)}\r\n${'A'.repeat(size)}\r\n`;
  // Forty pieces of 64 KiB: far past the limit of the route, sent as a stream of blanks inside a JSON string.
  const pieces = ['2\r\n{"\r\n', ...Array.from({ length: 40 }, () => piece(65536)), '0\r\n\r\n'];
  const res = await raw(port, { method: 'PUT', target: '/h/1/api/picture', headers, pieces, gap: 0, wait: 3000 });
  assert.equal(res.status, 413);
  assert.equal(res.headers.connection, 'close');
}));

test('routes: the 413 of an upload that keeps coming reaches the client every time, not as a reset that swallows it', () => withHome(async ({ members, port }) => {
  people(members);
  const headers = { 'cf-access-jwt-assertion': token({ email: LUCA }), 'sec-fetch-site': 'same-origin', origin: 'https://hushaut.example.com', 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json', 'transfer-encoding': 'chunked' };
  const piece = size => `${size.toString(16)}\r\n${'A'.repeat(size)}\r\n`;
  const pieces = ['2\r\n{"\r\n', ...Array.from({ length: 40 }, () => piece(65536)), '0\r\n\r\n'];
  // A reset that loses the answer is a race: one run in twenty without the fix, so the test asks many times.
  const statuses = [];
  for (let i = 0; i < 60; i += 1) statuses.push((await raw(port, { method: 'PUT', target: '/h/1/api/picture', headers, pieces, gap: 0, wait: 3000 })).status);
  assert.deepEqual(statuses.filter(status => status !== 413), []);
}));
