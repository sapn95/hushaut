// The picture of the sign-in account (SIGNIN_PICTURE, off by default): the
// address checks, the fetch with an injected `fetch` (no test touches the
// network), the store that keeps it next to the own upload, and the app that
// fetches it in the background after a page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { NOW, thrown, withLedger } from './fixtures/ledger.mjs';
import { asBody, jpeg, png, webp } from './fixtures/picture.mjs';
import { loadConfig } from '../src/config.mjs';
import { ForbiddenError, NotFoundError, ValidationError } from '../src/store/errors.mjs';
import { PICTURE_MAX } from '../src/store/pictures.mjs';
import { PICTURE_HOSTS, accessCookie, checkedPictureUrl, createSignInPictures, pictureClaim, pictureUrl } from '../src/web/signin-picture.mjs';

const TEAM = 'team.example.com';
const IDENTITY = `https://${TEAM}/cdn-cgi/access/get-identity`;
const GOOGLE = `https://${PICTURE_HOSTS.google}/a/Example_picture_id`;
const COOKIE = 'CF_Authorization=aaa.bbb.ccc';
// A literal user@host would trip the hygiene check for e-mail addresses.
const AT = '@';
const DAY = 24 * 60 * 60 * 1000;

/** A JSON answer of the identity endpoint, as the identity provider is set up to pass claims. */
const identity = (extra = {}) => new Response(JSON.stringify({ id: 'Example_user', name: 'Luca', idp: { id: 'Example_idp', type: 'oidc' }, ...extra }), { status: 200, headers: { 'content-type': 'application/json' } });
const image = (bytes = png(), status = 200, headers = {}) => new Response(bytes, { status, headers: { 'content-type': 'image/png', ...headers } });

/**
 * A fetch of the test's own: `routes` maps a URL to what it answers (a function of the request's options), anything else is a failure
 * that the test sees in `unexpected`. Every request is recorded.
 */
function fakeFetch(routes) {
  const seen = [];
  const unexpected = [];
  const fetchImpl = async (url, options = {}) => {
    seen.push({ url: String(url), options });
    const route = routes[String(url)];
    if (!route) {
      unexpected.push(String(url));
      throw new TypeError('no route');
    }
    return typeof route === 'function' ? route(options) : route;
  };
  return { fetchImpl, seen, unexpected };
}

/** The fetcher on top of a fake fetch, with the log kept. */
function fetcher(routes, extra = {}) {
  const net = fakeFetch(routes);
  const lines = [];
  return { ...net, lines, sign: createSignInPictures({ teamDomain: TEAM, fetchImpl: net.fetchImpl, log: line => lines.push(line), ...extra }) };
}

// ---- the address checks ----------------------------------------------------------------

test('accessCookie takes the CF_Authorization value out of a Cookie header, and nothing that does not look like a token', () => {
  assert.equal(accessCookie('a=b; CF_Authorization=aaa.bbb.ccc; c=d'), 'aaa.bbb.ccc');
  assert.equal(accessCookie('CF_Authorization=aaa.bbb.ccc=='), 'aaa.bbb.ccc==');
  for (const bad of [undefined, '', 'other=1', 'CF_Authorization=', 'CF_Authorization=a b', 'CF_Authorization=a;b=c\r\nx: y', 'CF_AuthorizationX=aaa', `CF_Authorization=${'a'.repeat(8193)}`]) {
    // 'a;b=c' is cut at the semicolon, which leaves 'a': a plain token, so only the injection with a space or line break is the point.
    if (bad === 'CF_Authorization=a;b=c\r\nx: y') assert.equal(accessCookie(bad), 'a');
    else assert.equal(accessCookie(bad), null, String(bad));
  }
});

test('checkedPictureUrl: https, one of two hosts, a path of the right shape; the size is asked for by each host\'s own rule, and the query is dropped', () => {
  assert.equal(checkedPictureUrl('https://lh3.googleusercontent.com/a/Example_id=s96-c'), 'https://lh3.googleusercontent.com/a/Example_id=s256-c');
  assert.equal(checkedPictureUrl('https://lh3.googleusercontent.com/a/Example_id'), 'https://lh3.googleusercontent.com/a/Example_id=s256-c');
  assert.equal(checkedPictureUrl('https://LH3.googleusercontent.com/a/Example_id=w50-h50?x=1#y'), 'https://lh3.googleusercontent.com/a/Example_id=s256-c');
  assert.equal(checkedPictureUrl('https://avatars.githubusercontent.com/u/583231?v=4'), 'https://avatars.githubusercontent.com/u/583231?s=256');
  const refused = [
    'http://lh3.googleusercontent.com/a/x', 'ftp://lh3.googleusercontent.com/a/x', '//lh3.googleusercontent.com/a/x', '/a/x', 'lh3.googleusercontent.com/a/x',
    `https://user:pw${AT}lh3.googleusercontent.com/a/x`, `https://user${AT}lh3.googleusercontent.com/a/x`, 'https://lh3.googleusercontent.com:8443/a/x',
    'https://lh4.googleusercontent.com/a/x', 'https://googleusercontent.com/a/x', 'https://lh3.googleusercontent.com.example.net/a/x', 'https://example.net/?https://lh3.googleusercontent.com/a/x',
    'https://lh3.googleusercontent.com@example.net/a/x', 'https://lh3.googleusercontent.com\\@example.net/a/x', 'https://127.0.0.1/a/x', 'https://[::1]/a/x', 'https://localhost/a/x', 'https://169.254.169.254/latest/meta-data',
    'https://lh3.googleusercontent.com/', 'https://lh3.googleusercontent.com/a/<script>', `https://lh3.googleusercontent.com/${'a'.repeat(600)}`,
    'https://avatars.githubusercontent.com/in/12345', 'https://avatars.githubusercontent.com/u/abc', 'https://avatars.githubusercontent.com/u/0', 'https://avatars.githubusercontent.com/u/1/../../x',
    'data:image/png;base64,AAAA', 'javascript:alert(1)', 'not a url', '', null, undefined, 42, {},
  ];
  for (const url of refused) assert.equal(checkedPictureUrl(url), null, String(url));
});

test('pictureClaim tells an identity that names no picture from one whose claim is refused', () => {
  assert.deepEqual(pictureClaim({ picture: 'https://example.org/Example_a.png' }), { named: true, url: null });
  assert.deepEqual(pictureClaim({ oidc_fields: { picture: 'https://lh3.googleusercontent.com/a/Example_x' } }), { named: true, url: 'https://lh3.googleusercontent.com/a/Example_x=s256-c' });
  assert.deepEqual(pictureClaim({ idp: { type: 'github' }, oidc_fields: { id: 7 } }), { named: true, url: 'https://avatars.githubusercontent.com/u/7?s=256' });
  for (const none of [null, {}, { picture: '' }, { email: 'luca@example.com' }, { idp: { type: 'google' } }]) assert.deepEqual(pictureClaim(none), { named: false, url: null }, JSON.stringify(none));
});

test('pictureUrl reads where a generic OIDC provider puts the claims, and the numeric id of a GitHub account, and tolerates every other shape', () => {
  const google = `${GOOGLE}=s96-c`;
  const want = `${GOOGLE}=s256-c`;
  assert.equal(pictureUrl({ oidc_fields: { picture: google } }), want);
  assert.equal(pictureUrl({ custom: { picture: google } }), want);
  assert.equal(pictureUrl({ custom: { oidc_fields: { picture: google } } }), want);
  assert.equal(pictureUrl({ picture: google }), want);
  assert.equal(pictureUrl({ oidc_fields: { picture: [google] } }), want, 'a claim that is a list of one');
  assert.equal(pictureUrl({ oidc_fields: { picture: '' }, custom: { picture: google } }), want, 'an empty claim is skipped');
  assert.equal(pictureUrl({ idp: { type: 'github' }, oidc_fields: { id: 583231 } }), 'https://avatars.githubusercontent.com/u/583231?s=256');
  assert.equal(pictureUrl({ idp: { type: 'github' }, custom: { id: '583231' } }), 'https://avatars.githubusercontent.com/u/583231?s=256');
  assert.equal(pictureUrl({ idp: { type: 'github' }, github: { id: 7 } }), 'https://avatars.githubusercontent.com/u/7?s=256');
  assert.equal(pictureUrl({ idp: { type: 'github' }, id: 'b4e1c3f0-0000-4000-8000-000000000000' }), null, 'the Access user id is no GitHub id');
  assert.equal(pictureUrl({ idp: { type: 'oidc' }, oidc_fields: { id: 583231 } }), null, 'a numeric id means something only for GitHub');
  assert.equal(pictureUrl({ idp: { type: 'github' }, oidc_fields: { id: '12; DROP' } }), null);
  assert.equal(pictureUrl({ oidc_fields: { picture: 'https://example.net/x.png' } }), null, 'another host');
  for (const odd of [null, undefined, 'text', 5, [], {}, { oidc_fields: null }, { oidc_fields: 'x' }, { custom: [] }, { idp: 'github' }, { oidc_fields: { picture: { url: google } } }]) assert.equal(pictureUrl(odd), null, JSON.stringify(odd));
});

// ---- the fetch -------------------------------------------------------------------------

test('a due member: the identity is asked with their own cookie at the team address, the picture without any cookie or credential, and it is stored as the sign-in picture', () => withLedger(async ({ stores }) => {
  const t = fetcher({
    [IDENTITY]: identity({ oidc_fields: { picture: `${GOOGLE}=s96-c` } }),
    [`${GOOGLE}=s256-c`]: image(),
  });
  await t.sign.refresh({ stores, member: 1, cookie: `x=1; ${COOKIE}`, now: NOW });
  assert.deepEqual(t.unexpected, []);
  assert.deepEqual(t.seen.map(r => r.url), [IDENTITY, `${GOOGLE}=s256-c`], 'the identity first, then the picture with the small size asked for');
  assert.equal(t.seen[0].options.headers.cookie, COOKIE, 'the member\'s own cookie, to the team address');
  assert.equal(t.seen[0].options.redirect, 'manual');
  assert.ok(t.seen[0].options.signal instanceof AbortSignal, 'with a timeout');
  const picture = t.seen[1].options;
  assert.deepEqual(Object.keys(picture.headers), ['accept'], 'the picture request carries an accept header and nothing of the member');
  assert.equal(picture.credentials, 'omit');
  assert.equal(picture.redirect, 'manual');
  assert.deepEqual(stores.pictures.get(1).bytes, png());
  assert.equal(stores.pictures.source(1), 'sign_in');
  assert.deepEqual(t.lines, [], 'a success logs nothing');
  assert.equal(stores.members.get(1).picture, stores.pictures.get(1).etag);
}));

test('the cookie goes to nothing but the Access team address, whatever the identity says', () => withLedger(async ({ stores }) => {
  const t = fetcher({
    [IDENTITY]: identity({ oidc_fields: { picture: 'https://evil.example.net/steal.png' }, custom: { picture: 'https://127.0.0.1/x', redirect: 'https://evil.example.net' } }),
  });
  await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
  assert.deepEqual(t.seen.map(r => r.url), [IDENTITY], 'no request to the address in the token');
  const carrying = t.seen.filter(r => JSON.stringify(r.options.headers ?? {}).includes('CF_Authorization'));
  assert.deepEqual(carrying.map(r => r.url), [IDENTITY]);
  assert.equal(stores.pictures.get(1), undefined);
  assert.deepEqual(t.lines, ['sign-in picture: picture address failed'], 'a claim that is refused is a failure, with a fixed label and no address');
  assert.equal(stores.pictures.signInState(1).outcome, 'failed');
}));

test('a picture address that is not on the list is never fetched: another host, http, a port, credentials, a private or loopback address, a lookalike', () => withLedger(async ({ stores }) => {
  for (const url of ['https://evil.example.net/a/x.png', 'http://lh3.googleusercontent.com/a/x', 'https://lh3.googleusercontent.com:444/a/x', `https://u:p${AT}lh3.googleusercontent.com/a/x`, 'https://127.0.0.1/a/x', 'https://[::1]/a/x', 'https://10.0.0.5/a/x', 'https://169.254.169.254/latest/meta-data/', 'https://lh3.googleusercontent.com.evil.example.net/a/x']) {
    const t = fetcher({ [IDENTITY]: identity({ oidc_fields: { picture: url } }) });
    await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
    assert.deepEqual(t.seen.map(r => r.url), [IDENTITY], url);
    await stores.pictures.useSignIn(1, false, { by: 1, now: NOW });
    await stores.pictures.useSignIn(1, true, { by: 1, now: NOW });
  }
}));

test('a redirect of the picture host is followed to the same host only, twice at most, and never to http, another host or a port', () => withLedger(async ({ stores }) => {
  const start = `${GOOGLE}=s256-c`;
  const redirect = to => new Response(null, { status: 302, headers: { location: to } });
  const attempt = async routes => {
    const t = fetcher({ [IDENTITY]: identity({ oidc_fields: { picture: GOOGLE } }), ...routes });
    await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
    await stores.pictures.useSignIn(1, false, { by: 1, now: NOW });
    await stores.pictures.useSignIn(1, true, { by: 1, now: NOW });
    return t;
  };
  const ok = await attempt({ [start]: redirect('/a/Other=s256-c'), [`https://${PICTURE_HOSTS.google}/a/Other=s256-c`]: image() });
  assert.deepEqual(ok.lines, [], 'a relative redirect on the same host');
  assert.equal(ok.seen.length, 3);
  const twice = await attempt({ [start]: redirect('/a/B'), [`https://${PICTURE_HOSTS.google}/a/B`]: redirect('/a/C'), [`https://${PICTURE_HOSTS.google}/a/C`]: image() });
  assert.deepEqual(twice.lines, [], 'two hops are fine');
  const third = await attempt({ [start]: redirect('/a/B'), [`https://${PICTURE_HOSTS.google}/a/B`]: redirect('/a/C'), [`https://${PICTURE_HOSTS.google}/a/C`]: redirect('/a/D'), [`https://${PICTURE_HOSTS.google}/a/D`]: image() });
  assert.deepEqual(third.lines, ['sign-in picture: picture redirect failed'], 'a third hop is one too many');
  for (const to of ['https://evil.example.net/x.png', 'http://lh3.googleusercontent.com/a/x', `https://${PICTURE_HOSTS.github}/u/1`, 'https://lh3.googleusercontent.com:8443/a/x', `https://u:p${AT}lh3.googleusercontent.com/a/x`, 'https://127.0.0.1/', '//evil.example.net/x']) {
    const t = await attempt({ [start]: redirect(to) });
    assert.deepEqual(t.lines, ['sign-in picture: picture redirect failed'], to);
    assert.deepEqual(t.seen.map(r => r.url), [IDENTITY, start], `${to} is not requested`);
  }
  const none = await attempt({ [start]: new Response(null, { status: 302 }) });
  assert.deepEqual(none.lines, ['sign-in picture: picture redirect failed'], 'a redirect without a Location');
  assert.equal(stores.pictures.get(1), undefined, 'nothing of all this was stored');
}));

test('the size limit is applied while reading: an endless answer and a lying content-length stop, and so does a picture over 100 KiB', () => withLedger(async ({ stores }) => {
  const start = `${GOOGLE}=s256-c`;
  const attempt = async answer => {
    const t = fetcher({ [IDENTITY]: identity({ oidc_fields: { picture: GOOGLE } }), [start]: answer });
    await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
    await stores.pictures.useSignIn(1, false, { by: 1, now: NOW });
    await stores.pictures.useSignIn(1, true, { by: 1, now: NOW });
    return t.lines;
  };
  let pulled = 0;
  const endless = new Response(new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(16 * 1024).fill(1)); } }), { status: 200 });
  assert.deepEqual(await attempt(endless), ['sign-in picture: picture size failed']);
  assert.ok(pulled < 20, `the reading stopped after ${pulled} pieces`);
  assert.deepEqual(await attempt(image(Buffer.alloc(10), 200, { 'content-length': String(PICTURE_MAX + 1) })), ['sign-in picture: picture size failed'], 'a promised size over the limit is refused before the body is read');
  const big = Buffer.concat([jpeg(), Buffer.alloc(PICTURE_MAX)]);
  assert.deepEqual(await attempt(image(big)), ['sign-in picture: picture size failed'], 'the server does not decode: a bigger picture is refused');
  assert.equal(stores.pictures.get(1), undefined);
  const exact = Buffer.concat([jpeg(), Buffer.alloc(PICTURE_MAX - jpeg().length)]);
  const fine = fetcher({ [IDENTITY]: identity({ oidc_fields: { picture: GOOGLE } }), [start]: image(exact) });
  await fine.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
  assert.deepEqual(fine.lines, [], 'exactly 100 KiB is fine');
  assert.equal(stores.pictures.get(1).bytes.length, PICTURE_MAX);
}));

test('the identity answer is read with a limit too, and a wrong status or a body that is no JSON is a quiet failure', () => withLedger(async ({ stores }) => {
  const attempt = async answer => {
    const t = fetcher({ [IDENTITY]: answer });
    await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
    await stores.pictures.useSignIn(1, false, { by: 1, now: NOW });
    await stores.pictures.useSignIn(1, true, { by: 1, now: NOW });
    return t;
  };
  assert.deepEqual((await attempt(new Response(Buffer.alloc(70 * 1024, 32), { status: 200 }))).lines, ['sign-in picture: identity size failed']);
  assert.deepEqual((await attempt(new Response('not json', { status: 200 }))).lines, ['sign-in picture: identity parse failed']);
  assert.deepEqual((await attempt(new Response('{}', { status: 403 }))).lines, ['sign-in picture: identity answer failed']);
  assert.deepEqual((await attempt(new Response(null, { status: 302, headers: { location: 'https://evil.example.net/' } }))).lines, ['sign-in picture: identity answer failed'], 'a redirect of the identity endpoint is not followed');
  assert.deepEqual((await attempt(new Response('null', { status: 200 }))).lines, [], 'JSON that holds no picture is no failure');
}));

test('a request that fails or hangs is one log line with a fixed label: no address, no query, no name', () => withLedger(async ({ stores }) => {
  const start = `${GOOGLE}=s256-c`;
  // A fetch that never answers on its own and fails when its timeout fires.
  // The timer keeps the worker alive and fails the test when the production abort signal never arrives.
  const hang = options => new Promise((_, reject) => {
    const watchdog = setTimeout(() => reject(new Error('the abort signal never arrived')), 5000);
    options.signal.addEventListener('abort', () => { clearTimeout(watchdog); reject(options.signal.reason); });
  });
  const t = fetcher({ [IDENTITY]: hang }, { timeoutMs: 20 });
  await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
  assert.deepEqual(t.lines, ['sign-in picture: identity request failed']);
  await stores.pictures.useSignIn(1, false, { by: 1, now: NOW });
  await stores.pictures.useSignIn(1, true, { by: 1, now: NOW });
  const slow = fetcher({ [IDENTITY]: identity({ oidc_fields: { picture: `${GOOGLE}?secret=query-value` } }), [start]: hang }, { timeoutMs: 20 });
  await slow.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
  assert.deepEqual(slow.lines, ['sign-in picture: picture request failed']);
  await stores.pictures.useSignIn(1, false, { by: 1, now: NOW });
  await stores.pictures.useSignIn(1, true, { by: 1, now: NOW });
  const types = fetcher({ [IDENTITY]: identity({ oidc_fields: { picture: GOOGLE } }), [start]: image(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'.repeat(2))) });
  await types.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
  assert.deepEqual(types.lines, ['sign-in picture: not stored failed'], 'the store refuses what is no JPEG, PNG or WebP');
  for (const line of [...t.lines, ...slow.lines, ...types.lines]) {
    assert.doesNotMatch(line, /https?:|googleusercontent|secret|query-value|Luca|luca|aaa\.bbb|CF_Authorization|team\.example/, line);
  }
  assert.equal(stores.pictures.get(1), undefined);
  const bad = await stores.pictures.signInState(1);
  assert.equal(bad.enabled, true);
}));

test('a due member is asked once a day: not again within it, not after a restart, again the next day; a failed try counts as the try', () => withLedger(async ({ stores }) => {
  const routes = { [IDENTITY]: () => identity({ oidc_fields: { picture: GOOGLE } }), [`${GOOGLE}=s256-c`]: () => image() };
  const t = fetcher(routes);
  const at = ms => new Date(NOW.getTime() + ms);
  await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: at(0) });
  assert.equal(t.seen.length, 2);
  await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: at(DAY - 1000) });
  assert.equal(t.seen.length, 2, 'within the day: nothing');
  const restarted = fetcher(routes);
  await restarted.sign.refresh({ stores, member: 1, cookie: COOKIE, now: at(DAY - 1000) });
  assert.equal(restarted.seen.length, 0, 'a restart does not ask again: the database remembers');
  await restarted.sign.refresh({ stores, member: 1, cookie: COOKIE, now: at(DAY + 1000) });
  assert.equal(restarted.seen.length, 2, 'the next day it is asked again');
  // A failing identity endpoint is the try of the day too.
  const failing = fetcher({ [IDENTITY]: new Response('{}', { status: 500 }) });
  await failing.sign.refresh({ stores, member: 2, cookie: COOKIE, now: NOW });
  await failing.sign.refresh({ stores, member: 2, cookie: COOKIE, now: at(1000) });
  assert.equal(failing.seen.length, 1);
  assert.equal(failing.lines.length, 1);
  assert.equal(stores.pictures.signInState(2).checkedAt, NOW.toISOString());
}));

test('switching off and on again fetches at the next page, not after the day', () => withLedger(async ({ stores, ctx }) => {
  const t = fetcher({ [IDENTITY]: () => identity({ oidc_fields: { picture: GOOGLE } }), [`${GOOGLE}=s256-c`]: () => image() });
  await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
  assert.equal(t.seen.length, 2);
  stores.pictures.useSignIn(1, false, ctx(1));
  stores.pictures.useSignIn(1, true, ctx(1));
  await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: new Date(NOW.getTime() + 60 * 60 * 1000) });
  assert.equal(t.seen.length, 4, 'the switch asked for a fetch, and an hour later it is made');
}));

test('a fetch that is still running when the member switches off stores nothing', () => withLedger(async ({ stores, db, ctx }) => {
  const t = fetcher({
    [IDENTITY]: () => identity({ oidc_fields: { picture: GOOGLE } }),
    [`${GOOGLE}=s256-c`]: () => {
      stores.pictures.useSignIn(1, false, ctx(1));
      return image();
    },
  });
  await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_signin_picture').n, 0, 'no bytes and no row are kept');
  assert.equal(db.get("SELECT COUNT(*) AS n FROM op WHERE action = 'picture_signin_set'").n, 0, 'no history row');
  assert.equal(stores.pictures.setSignIn(1, png(), ctx(1)).changed, false);
}));

test('nothing is fetched without the cookie, for a member who switched the picture off, or for an unknown member; and refresh never throws', () => withLedger(async ({ stores }) => {
  const t = fetcher({ [IDENTITY]: identity({ oidc_fields: { picture: GOOGLE } }), [`${GOOGLE}=s256-c`]: image() });
  await t.sign.refresh({ stores, member: 1, cookie: undefined, now: NOW });
  await t.sign.refresh({ stores, member: 1, cookie: 'CF_Authorization=has space', now: NOW });
  assert.equal(t.seen.length, 0);
  assert.equal(stores.pictures.signInState(1).checkedAt, null, 'no cookie is no try');
  stores.pictures.useSignIn(2, false, { by: 2, now: NOW });
  await t.sign.refresh({ stores, member: 2, cookie: COOKIE, now: NOW });
  assert.equal(t.seen.length, 0);
  await t.sign.refresh({ stores, member: 99, cookie: COOKIE, now: NOW });
  assert.deepEqual(t.lines, ['sign-in picture: not stored failed'], 'a member who is not there is one line and no exception');
  assert.throws(() => createSignInPictures({}), /team domain/);
}));

// ---- the store -------------------------------------------------------------------------

test('store: the own upload wins, removing it falls back to the sign-in picture, and the sign-in picture is kept apart', () => withLedger(({ stores, db, ctx }) => {
  const signIn = stores.pictures.setSignIn(1, webp(), ctx(1));
  assert.deepEqual([signIn.type, signIn.changed], ['image/webp', true]);
  assert.equal(stores.pictures.source(1), 'sign_in');
  assert.equal(stores.members.get(1).picture, signIn.etag);
  const own = stores.pictures.set(1, png(), ctx(1));
  assert.equal(stores.pictures.source(1), 'own');
  assert.equal(stores.members.get(1).picture, own.etag, 'the own upload wins');
  assert.deepEqual(stores.pictures.get(1).bytes, png());
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_signin_picture WHERE bytes IS NOT NULL').n, 1, 'the sign-in picture is still there');
  assert.deepEqual(stores.pictures.remove(1, ctx(1)), { removed: true });
  assert.equal(stores.pictures.source(1), 'sign_in');
  assert.equal(stores.members.get(1).picture, signIn.etag, 'removing the own upload falls back');
  assert.deepEqual(stores.pictures.get(1).bytes, webp());
  assert.deepEqual(stores.pictures.remove(1, ctx(1)), { removed: false }, 'there is no own upload left to remove');
  assert.equal(stores.pictures.source(2), null);
}));

test('store: a member switches the sign-in picture off for themselves, which also deletes it, and on again', () => withLedger(({ stores, db, ctx }) => {
  stores.pictures.setSignIn(1, png(), ctx(1));
  assert.deepEqual(stores.pictures.useSignIn(1, false, ctx(1)), { enabled: false });
  assert.equal(stores.pictures.source(1), null);
  assert.equal(stores.pictures.get(1), undefined);
  assert.equal(stores.members.get(1).picture, null);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_signin_picture').n, 0, 'nothing of it is kept');
  assert.equal(stores.pictures.signInState(1).enabled, false);
  stores.pictures.useSignIn(1, true, ctx(1));
  assert.deepEqual([stores.pictures.signInState(1).enabled, stores.pictures.signInState(1).checkedAt], [true, null], 'on again: due at the next page');
  // The own upload is not touched by the switch.
  stores.pictures.set(1, png(), ctx(1));
  stores.pictures.useSignIn(1, false, ctx(1));
  assert.equal(stores.pictures.source(1), 'own');
  // Another member's switch is theirs alone.
  assert.ok(thrown(() => stores.pictures.useSignIn(2, false, ctx(1))) instanceof ForbiddenError, 'not even an administrator');
  assert.ok(thrown(() => stores.pictures.useSignIn(1, true, { by: null, now: NOW })) instanceof ForbiddenError);
  for (const bad of ['true', 1, null, undefined]) {
    const err = thrown(() => stores.pictures.useSignIn(1, bad, ctx(1)));
    assert.ok(err instanceof ValidationError, String(bad));
    assert.deepEqual([err.field, err.key], ['enabled', 'error.picture.switch']);
  }
}));

test('store: the sign-in picture meets the checks of an upload and is set by the person it belongs to only', () => withLedger(({ stores, ctx }) => {
  const refused = (bytes, key) => { const e = thrown(() => stores.pictures.setSignIn(1, bytes, ctx(1))); assert.ok(e instanceof ValidationError); assert.deepEqual([e.field, e.key], ['image', key]); };
  refused(Buffer.alloc(0), 'error.picture.empty');
  refused('text', 'error.picture.empty');
  refused(Buffer.concat([jpeg(), Buffer.alloc(PICTURE_MAX)]), 'error.picture.size');
  refused(Buffer.from('<svg></svg>'.repeat(5)), 'error.picture.type');
  assert.ok(thrown(() => stores.pictures.setSignIn(2, png(), ctx(1))) instanceof ForbiddenError);
  assert.ok(thrown(() => stores.pictures.setSignIn(1, png(), { by: null, now: NOW })) instanceof ForbiddenError);
  assert.ok(thrown(() => stores.pictures.markChecked(2, ctx(1))) instanceof ForbiddenError);
  assert.ok(thrown(() => stores.pictures.signInState(99)) instanceof NotFoundError);
  assert.equal(stores.pictures.get(1), undefined);
}));

test('store: the history says that a sign-in picture was set (only when it is a new one), switched off or on, and holds no picture', () => withLedger(({ stores, db, ctx }) => {
  stores.pictures.setSignIn(1, png(), ctx(1));
  assert.equal(stores.pictures.setSignIn(1, png(), ctx(1)).changed, false, 'the same picture again');
  stores.pictures.setSignIn(1, jpeg(), ctx(1));
  stores.pictures.useSignIn(1, false, ctx(1));
  stores.pictures.useSignIn(1, false, ctx(1));
  stores.pictures.useSignIn(1, true, ctx(1));
  const rows = db.all("SELECT action, before, after FROM op WHERE action LIKE 'picture_signin%' ORDER BY id");
  assert.deepEqual(rows.map(r => r.action), ['picture_signin_set', 'picture_signin_set', 'picture_signin_off', 'picture_signin_on']);
  assert.ok(rows.every(r => r.before === null && r.after === null));
}));

test('store: the export says a member has a picture of either kind, never the picture; removing a member takes both with them', () => withLedger(({ stores, db, ctx }) => {
  assert.deepEqual(stores.exporter.data().members.map(m => m.has_picture), [false, false]);
  stores.pictures.setSignIn(2, png(), ctx(2));
  assert.deepEqual(stores.exporter.data().members.map(m => m.has_picture), [false, true]);
  stores.pictures.set(1, png(), ctx(1));
  assert.deepEqual(stores.exporter.data().members.map(m => m.has_picture), [true, true]);
  assert.equal(JSON.stringify(stores.exporter.data()).includes(png().toString('base64')), false);
  stores.pictures.useSignIn(2, false, ctx(2));
  assert.deepEqual(stores.exporter.data().members.map(m => m.has_picture), [true, false], 'switched off: nothing is shown');
  stores.pictures.useSignIn(2, true, ctx(2));
  stores.pictures.setSignIn(2, png(), ctx(2));
  stores.members.remove(2, ctx(1));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_signin_picture').n, 0);
}));

test('SQL: the sign-in picture table is a household table with the same limits as the upload table', () => withLedger(({ db }) => {
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Example_Other', '2026-12', '2026-12', 'now')");
  db.run("INSERT INTO member (id, household_id, name, short, language, role, created_at) VALUES (9, 2, 'Noah', 'NO', 'de', 'admin', 'now')");
  const insert = (household, member, type = 'image/png', bytes = Buffer.alloc(20, 1), etag = '0123456789abcdef') => db.run(
    'INSERT INTO member_signin_picture (household_id, member_id, type, bytes, etag, checked_at) VALUES (?, ?, ?, ?, ?, ?)', household, member, type, bytes, etag, 'now',
  );
  assert.match(thrown(() => insert(1, 9)).message, /another household/);
  assert.match(thrown(() => insert(2, 1)).message, /another household/);
  assert.equal(thrown(() => insert(2, 9)), undefined);
  assert.match(thrown(() => insert(2, 9)).message, /UNIQUE/);
  assert.match(thrown(() => insert(1, 2, 'image/svg+xml')).message, /CHECK/);
  assert.match(thrown(() => insert(1, 2, 'image/png', Buffer.alloc(102401))).message, /CHECK/);
  assert.match(thrown(() => insert(1, 2, 'image/png', Buffer.alloc(5))).message, /CHECK/);
  assert.match(thrown(() => insert(1, 2, 'image/png', Buffer.alloc(20), 'short')).message, /CHECK/);
  assert.match(thrown(() => insert(1, 2, null)).message, /CHECK/, 'type and bytes are both there or both missing');
  assert.equal(thrown(() => db.run("INSERT INTO member_signin_picture (household_id, member_id, checked_at) VALUES (1, 2, 'now')")), undefined, 'a try without a picture');
  assert.match(thrown(() => db.run('UPDATE member_signin_picture SET household_id = 2 WHERE member_id = 2')).message, /another household/);
  assert.match(thrown(() => db.run('UPDATE member SET signin_picture = 2 WHERE id = 1')).message, /CHECK/);
}));

// ---- the app ---------------------------------------------------------------------------

const MARA_JWT = () => token({ email: MARA });
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};
/** Waits until `ready()` holds: the fetch runs in the background after the page was answered. */
async function until(ready) {
  for (let i = 0; i < 200 && !ready(); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(ready(), 'the background fetch did not finish');
}

test('app: a page of a member starts the fetch in the background, the picture is then served and shown, and a second page asks nothing more', () => {
  const net = fakeFetch({ [IDENTITY]: () => identity({ oidc_fields: { picture: `${GOOGLE}=s96-c` } }), [`${GOOGLE}=s256-c`]: () => image() });
  const options = { signInPictures: ({ log }) => createSignInPictures({ teamDomain: TEAM, fetchImpl: net.fetchImpl, log }) };
  return withHome(async ({ call, members, stores }) => {
    people(members);
    const jwt = token();
    const first = await call('/', { headers: { cookie: `CF_Authorization=${jwt}` } });
    assert.equal(first.status, 200);
    await until(() => stores.pictures.get(1) !== undefined);
    assert.deepEqual(net.seen.map(r => r.url), [IDENTITY, `${GOOGLE}=s256-c`]);
    assert.equal(net.seen[0].options.headers.cookie, `CF_Authorization=${jwt}`);
    const shown = await call('/more/profile', { headers: { cookie: `CF_Authorization=${jwt}` } });
    assert.match(shown.body, /Bild vom Konto/);
    assert.match(shown.body, /Im Moment siehst du das Bild von deinem Konto\./);
    assert.match(shown.body, /<img class="avatar-img" src="\/h\/1\/members\/1\/picture\?v=[0-9a-f]{16}"/);
    const served = await call(`/members/1/picture?v=${stores.pictures.get(1).etag}`);
    assert.deepEqual([served.status, served.headers['content-type']], [200, 'image/png']);
    assert.deepEqual(served.raw, png());
    assert.equal(net.seen.length, 2, 'the profile page asked nothing: it is the same day');
    // Mara has no cookie: nothing is asked for her. A write and an API call start nothing either.
    await call('/', { jwt: MARA_JWT() });
    // Mara is due (switched on, never asked), so only the rule that a write starts nothing keeps this PUT from a fetch. Luca's day guard could not show that.
    await stores.pictures.useSignIn(2, true, { by: 2, now: NOW });
    const due = { cookie: `CF_Authorization=${MARA_JWT()}` };
    assert.equal(stores.pictures.signInState(2).checkedAt, null);
    const put = await call('/api/picture/signin', { method: 'PUT', body: { enabled: true }, jwt: MARA_JWT(), headers: due });
    assert.equal(put.status, 200);
    assert.equal(net.seen.length, 2);
    assert.equal(stores.pictures.signInState(2).checkedAt, null);
    assert.equal(stores.pictures.get(2), undefined);
  }, options);
});

test('app: the option off is the default: no fetch, no card on the profile page', () => withHome(async ({ call, members, stores, lines }) => {
  people(members);
  await call('/', { headers: { cookie: `CF_Authorization=${token()}` } });
  const profile = await call('/more/profile');
  assert.doesNotMatch(profile.body, /Bild vom Konto|signin-picture/);
  assert.equal(stores.pictures.signInState(1).checkedAt, null);
  assert.deepEqual(lines.filter(l => l.includes('sign-in')), []);
}));

test('app: a failed fetch is silent for the person and one line in the log', () => {
  const net = fakeFetch({ [IDENTITY]: () => new Response('{}', { status: 500 }) });
  return withHome(async ({ call, members, lines, stores }) => {
    people(members);
    const res = await call('/', { headers: { cookie: `CF_Authorization=${token()}` } });
    assert.equal(res.status, 200);
    await until(() => lines.some(l => l.startsWith('sign-in picture')));
    assert.deepEqual(lines.filter(l => l.startsWith('sign-in picture')), ['sign-in picture: identity answer failed']);
    assert.equal(stores.pictures.get(1), undefined);
    assert.equal(lines.some(l => /luca|cookie|CF_Authorization|team\.example/i.test(l)), false);
    assert.doesNotMatch(res.body, /sign-in picture|identity answer/);
  }, { signInPictures: ({ log }) => createSignInPictures({ teamDomain: TEAM, fetchImpl: net.fetchImpl, log }) });
});

test('app: the switch is the person\'s own, off by the profile page, and the profile page says where the picture comes from', () => {
  const net = fakeFetch({ [IDENTITY]: () => identity({ oidc_fields: { picture: GOOGLE } }), [`${GOOGLE}=s256-c`]: () => image() });
  return withHome(async ({ call, members, stores }) => {
    people(members);
    const cookie = { cookie: `CF_Authorization=${token()}` };
    await call('/', { headers: cookie });
    await until(() => stores.pictures.get(1) !== undefined);
    // An own upload wins, and the page says the account picture waits.
    assert.equal((await call('/api/picture', { method: 'PUT', body: asBody(jpeg()) })).status, 200);
    const own = (await call('/more/profile', { headers: cookie })).body;
    assert.match(own, /Dein eigenes Bild ist aktiv\. Entfernst du es, siehst du wieder das Bild von deinem Konto\./);
    assert.match(own, /id="picture-remove"/, 'the own upload can be removed');
    assert.match(own, /<input type="checkbox" id="signin-picture" name="enabled" checked>/);
    assert.match(own, /<p class="field-error" id="signin-picture-error"/);
    assert.equal(stores.pictures.get(1).type, 'image/jpeg');
    assert.equal((await call('/api/picture', { method: 'DELETE', body: {} })).status, 200);
    assert.equal(stores.pictures.get(1).type, 'image/png', 'removed: the account picture is back');
    const fallback = (await call('/more/profile', { headers: cookie })).body;
    assert.doesNotMatch(fallback, /id="picture-remove"/, 'the account picture has no remove button: it is switched off in its own card');
    // Off.
    const off = await call('/api/picture/signin', { method: 'PUT', body: { enabled: false } });
    assert.deepEqual([off.status, JSON.parse(off.body)], [200, { enabled: false }]);
    assert.equal(stores.pictures.get(1), undefined);
    assert.equal((await call('/members/1/picture')).status, 404);
    assert.doesNotMatch((await call('/more/profile', { headers: cookie })).body, /id="signin-picture" name="enabled" checked/);
    const calls = net.seen.length;
    await call('/', { headers: cookie });
    assert.equal(net.seen.length, calls, 'switched off: no more fetches');
    // Bad bodies and another person's picture.
    const bad = await call('/api/picture/signin', { method: 'PUT', body: { enabled: 'yes' } });
    assert.equal(bad.status, 400);
    assert.equal(JSON.parse(bad.body).field, 'enabled');
    assert.equal((await call('/api/picture/signin', { method: 'PUT', body: { enabled: true }, jwt: MARA_JWT() })).status, 200);
    assert.equal(stores.pictures.signInState(1).enabled, false, 'Mara\'s switch is Mara\'s');
  }, { signInPictures: ({ log }) => createSignInPictures({ teamDomain: TEAM, fetchImpl: net.fetchImpl, log }) });
});

test('app: the sign-in picture is shown to the members of the household only, like every picture', () => {
  const net = fakeFetch({ [IDENTITY]: () => identity({ oidc_fields: { picture: GOOGLE } }), [`${GOOGLE}=s256-c`]: () => image() });
  return withHome(async ({ call, members, stores, bare }) => {
    people(members);
    await call('/', { headers: { cookie: `CF_Authorization=${token()}` } });
    await until(() => stores.pictures.get(1) !== undefined);
    assert.equal((await call('/members/1/picture', { jwt: MARA_JWT() })).status, 200);
    assert.equal((await bare('/h/1/members/1/picture', { jwt: token({ email: 'nora@example.com' }) })).status, 404);
    assert.equal((await bare('/h/1/members/1/picture', { jwt: null })).status, 403);
  }, { signInPictures: ({ log }) => createSignInPictures({ teamDomain: TEAM, fetchImpl: net.fetchImpl, log }) });
});

// ---- the configuration -----------------------------------------------------------------

const ACCESS = { PUBLIC_ORIGIN: 'https://hushaut.example.com', CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: 'aud-tag', ALLOWED_EMAILS: 'luca@example.com' };

test('config: SIGNIN_PICTURE is off by default and on only with 1 and Access', () => {
  assert.equal(loadConfig(ACCESS).signInPicture, false);
  assert.equal(loadConfig({ ...ACCESS, SIGNIN_PICTURE: '' }).signInPicture, false);
  assert.equal(loadConfig({ ...ACCESS, SIGNIN_PICTURE: '0' }).signInPicture, false);
  assert.equal(loadConfig({ ...ACCESS, SIGNIN_PICTURE: '1' }).signInPicture, true);
  for (const bad of ['true', 'yes', 'on', '2']) assert.throws(() => loadConfig({ ...ACCESS, SIGNIN_PICTURE: bad }), /SIGNIN_PICTURE must be 1/, bad);
  assert.throws(() => loadConfig({ AUTH_MODE: 'none', SIGNIN_PICTURE: '1' }), /needs AUTH_MODE=access/);
  assert.equal(loadConfig({ AUTH_MODE: 'none' }).signInPicture, false);
});

// ---- how the last try ended ------------------------------------------------------------

/** The identity of a Google sign-in behind Access as measured on the live instance: these keys, and no picture, no oidc_fields, no custom. */
const googleIdentity = () => new Response(JSON.stringify({
  account_id: 'Example_account', auth_status: 'NONE', common_name: '', devicePosture: {}, email: `luca${AT}example.com`, geo: { country: 'CH' }, iat: 1, id: 'Example_id',
  idp: { id: 'Example_idp', type: 'google' }, ip: '192.0.2.1', is_gateway: false, is_warp: false, name: 'Luca', service_token_status: false, user_uuid: 'Example_uuid', version: 2,
}), { status: 200, headers: { 'content-type': 'application/json' } });

test('outcome: an identity with no picture ends in "none", writes no log line and no address, and the profile page says so with the upload as the next step', () => {
  const net = fakeFetch({ [IDENTITY]: () => googleIdentity() });
  return withHome(async ({ call, members, stores, lines }) => {
    people(members);
    const cookie = { cookie: `CF_Authorization=${token()}` };
    await call('/', { headers: cookie });
    await until(() => stores.pictures.signInState(1).outcome === 'none');
    assert.deepEqual(net.seen.map(r => r.url), [IDENTITY], 'no request to any other host');
    assert.deepEqual(lines.filter(l => l.includes('sign-in picture')), [], 'a try without a picture is no failure');
    assert.equal(stores.pictures.source(1), null);
    const html = (await call('/more/profile', { headers: cookie })).body;
    assert.match(html, /<p class="hint" id="signin-picture-status">Dein Anmeldekonto hat kein Bild mitgegeben\. Lade hier eines hoch\.<\/p>/);
    assert.match(html, /<a class="btn btn-secondary" href="#picture-file" id="signin-upload">Bild hochladen<\/a>/, 'the way out is a link styled as a button, quieter than the two save buttons around it');
    assert.match(html, /<input type="checkbox" id="signin-picture" name="enabled" checked>/);
    assert.match(html, /id="picture-file"/, 'the field the button points at is on the page');
    const english = (await call('/more/profile', { headers: { cookie: `CF_Authorization=${MARA_JWT()}` }, jwt: MARA_JWT() })).body;
    assert.doesNotMatch(english, /id="signin-upload"/, 'Mara has not been asked yet: no claim about her and no push to upload');
    assert.match(english, /Nothing has been fetched yet/);
  }, { signInPictures: ({ log }) => createSignInPictures({ teamDomain: TEAM, fetchImpl: net.fetchImpl, log }) });
});

test('outcome: a picture claim that is refused (a host not on the list) ends in "failed", one fixed line, and never the address', () => {
  const claim = 'https://example.org/Example_avatar.png';
  const net = fakeFetch({ [IDENTITY]: () => new Response(JSON.stringify({ email: `luca${AT}example.com`, picture: claim }), { status: 200, headers: { 'content-type': 'application/json' } }) });
  return withHome(async ({ call, members, stores, lines }) => {
    people(members);
    await call('/', { headers: { cookie: `CF_Authorization=${token()}` } });
    await until(() => stores.pictures.signInState(1).outcome === 'failed');
    assert.deepEqual(net.seen.map(r => r.url), [IDENTITY], 'the refused address is never asked');
    assert.deepEqual(lines.filter(l => l.includes('sign-in picture')), ['sign-in picture: picture address failed']);
    assert.ok(!lines.join('\n').includes('example.org'), 'no address in the log');
  }, { signInPictures: ({ log }) => createSignInPictures({ teamDomain: TEAM, fetchImpl: net.fetchImpl, log }) });
});

test('outcome: a failure ends in "failed", still one fixed line, and the page says it went wrong and offers the upload', () => {
  const net = fakeFetch({ [IDENTITY]: () => new Response('{}', { status: 500 }) });
  return withHome(async ({ call, members, stores, lines }) => {
    people(members);
    const cookie = { cookie: `CF_Authorization=${token()}` };
    await call('/', { headers: cookie });
    await until(() => stores.pictures.signInState(1).outcome === 'failed');
    assert.deepEqual(lines.filter(l => l.startsWith('sign-in picture')), ['sign-in picture: identity answer failed']);
    const html = (await call('/more/profile', { headers: cookie })).body;
    assert.match(html, /Das Bild von deinem Anmeldekonto konnte nicht geholt werden/);
    assert.match(html, /id="signin-upload"/);
  }, { signInPictures: ({ log }) => createSignInPictures({ teamDomain: TEAM, fetchImpl: net.fetchImpl, log }) });
});

test('outcome: a picture ends in "stored" and the page does not offer the upload; an own upload hides the explanation of the account', () => withLedger(async ({ stores }) => {
  const t = fetcher({ [IDENTITY]: identity({ oidc_fields: { picture: GOOGLE } }), [`${GOOGLE}=s256-c`]: image() });
  await t.sign.refresh({ stores, member: 1, cookie: COOKIE, now: NOW });
  assert.equal(stores.pictures.signInState(1).outcome, 'stored');
  // A later day on which the sign-in names no picture keeps the stored one and says what happened.
  const later = new Date(NOW.getTime() + 2 * DAY);
  const none = fetcher({ [IDENTITY]: googleIdentity() });
  await none.sign.refresh({ stores, member: 1, cookie: COOKIE, now: later });
  assert.equal(stores.pictures.signInState(1).outcome, 'none');
  assert.equal(stores.pictures.source(1), 'sign_in', 'the picture kept earlier is still shown');
}));

test('outcome: only the person writes it, only the two words, and a switch off and on starts again with none', () => withLedger(({ stores, db }) => {
  const ctx = by => ({ by, now: NOW });
  stores.pictures.markChecked(1, ctx(1));
  assert.throws(() => stores.pictures.noteOutcome(1, 'none', ctx(2)), ForbiddenError);
  assert.throws(() => stores.pictures.noteOutcome(1, 'stored', ctx(1)), TypeError, 'stored is written together with the picture');
  assert.throws(() => stores.pictures.noteOutcome(1, 'https://lh3.googleusercontent.com/x', ctx(1)), TypeError, 'an address is no outcome');
  stores.pictures.noteOutcome(1, 'failed', ctx(1));
  assert.equal(stores.pictures.signInState(1).outcome, 'failed');
  stores.pictures.useSignIn(1, false, ctx(1));
  stores.pictures.useSignIn(1, true, ctx(1));
  assert.equal(stores.pictures.signInState(1).outcome, null, 'the row is gone with the switch, and so is what it said');
  assert.equal(thrown(() => stores.pictures.noteOutcome(1, 'none', ctx(1))), undefined, 'no row: nothing to write, nothing refused');
  assert.equal(stores.pictures.signInState(1).outcome, null);
  assert.match(thrown(() => db.run("INSERT INTO member_signin_picture (household_id, member_id, checked_at, outcome) VALUES (1, 2, 'now', 'https://example.com/x')")).message, /CHECK/, 'SQL keeps the set small too');
}));
