// /cal/ has no sign-in at all: Cloudflare Access lets every request for
// /cal/* through without checking or logging it, so the server is the only
// guard under that path. The server routes on the raw request target with an
// exact comparison and never normalises it. These tests pin that, and they
// send the target byte for byte over a socket: fetch() and new URL() rewrite
// dot segments and escapes, and the test would then pass for the wrong reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { LUCA, withApp, withHome } from './fixtures/app.mjs';
import { token as access } from './fixtures/access.mjs';

/** Sends one request with `target` exactly as given, and returns `{ status, body }`. */
function raw(port, method, target) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const parts = [];
    socket.on('data', c => parts.push(c));
    socket.on('error', reject);
    socket.on('close', () => {
      const text = Buffer.concat(parts).toString('utf8');
      const [head, ...rest] = text.split('\r\n\r\n');
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1]);
      // Past the head, the body may be chunked; the bodies here are short and
      // checked with `includes`.
      resolve({ status, body: rest.join('\r\n\r\n') });
    });
    socket.end(`${method} ${target} HTTP/1.1\r\nHost: hushaut.example.com\r\nConnection: close\r\n\r\n`);
  });
}

const GET = 'GET';

/** [method, target, expected status, note]. No request carries a token. */
const TABLE = [
  [GET, '/cal/test.ics', 200, 'the one file'],
  [GET, '/cal/test.ics?x=1', 200, 'a query string is not part of the path'],
  ['HEAD', '/cal/test.ics', 200, 'the same file without its body'],

  [GET, '/cal/', 404, 'the directory itself'],
  [GET, '/cal/test.ics/', 404, 'trailing slash'],
  [GET, '/cal/test.ics;x', 404, 'path parameter'],
  [GET, '/cal/../healthz', 404, 'dot segments are not resolved'],
  [GET, '/cal/%2e%2e/healthz', 404, 'escaped dot segments are not resolved'],
  [GET, '/cal/..%2fapi/members', 404, 'escaped slash after dots'],
  [GET, '/cal//test.ics', 404, 'double slash'],
  [GET, '/cal/./test.ics', 404, 'a dot segment'],
  [GET, '/cal/TEST.ICS', 404, 'the name is case sensitive'],
  [GET, '/cal/test.ics%00', 404, 'an escaped NUL'],
  ['POST', '/cal/test.ics', 404, 'only GET and HEAD'],
  ['HEAD', '/cal/test.ics/', 404, 'HEAD gets no more paths than GET'],

  [GET, '/CAL/test.ics', 403, 'upper case is another path, so it needs the sign-in'],
  [GET, '/cal', 403, 'no slash: behind the sign-in'],
  [GET, '/calendar', 403, 'another path that starts alike'],
  [GET, '/./cal/test.ics', 403, 'a leading dot segment is not resolved'],
  [GET, '/x/../cal/test.ics', 403, 'a dot segment elsewhere is not resolved'],
  [GET, '/cal%2ftest.ics', 403, 'an escaped slash is not a slash'],

  [GET, '//cal/test.ics', 400, 'a leading double slash reads as a host in some parsers'],
  [GET, '/cal\\test.ics', 400, 'a backslash reads as a slash in some parsers'],
];

test('under /cal/ only /cal/test.ics answers, to GET and HEAD, and the raw path is never normalised', () =>
  withApp(async ({ port, lines }) => {
    // Every row is checked before the test fails, so a broken router shows
    // all the rows it gets wrong and not only the first.
    const wrong = [];
    for (const [method, target, status, note] of TABLE) {
      const res = await raw(port, method, target);
      // A HEAD answer has no body at all, whatever its status.
      const expectedBody = method === 'HEAD' ? '' : { 200: 'BEGIN:VCALENDAR', 403: 'forbidden', 404: 'not found' }[status];
      const bodyOk = method === 'HEAD' ? res.body === '' : !expectedBody || res.body.includes(expectedBody);
      if (res.status !== status || !bodyOk) {
        wrong.push(`${method} ${target} (${note}): wanted ${status}, got ${res.status}`);
      }
    }
    assert.deepEqual(wrong, []);
    // The 404s under /cal/ leave a fixed label and never the target.
    for (const line of lines.filter(l => l.startsWith('cal:'))) assert.match(line, /^cal: (test feed served \((GET|HEAD)\) to|unknown path \((GET|HEAD|POST)\) from) -$/);
  }));

test('a member\'s feed answers only on the exact path of its token, and every other shape is the same 404 as an unknown path', () =>
  withHome(async ({ call, members, port, lines }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    const issued = await call('/api/calendar/feed', { method: 'POST', jwt: access({ email: LUCA }), body: {} });
    const { token } = JSON.parse(issued.body);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    const wrongToken = 'B'.repeat(43);
    const unknown = await raw(port, GET, '/cal/nothing.ics');
    assert.equal(unknown.status, 404);

    const ok = [
      [GET, `/cal/${token}.ics`, 'the feed'],
      ['HEAD', `/cal/${token}.ics`, 'the same without a body'],
      [GET, `/cal/${token}.ics?x=1`, 'a query string is not part of the path'],
    ];
    const gone = [
      [GET, `/cal/${token}.ics/`, 'trailing slash'],
      [GET, `/cal/${token}.ICS`, 'the extension is case sensitive'],
      [GET, `/cal/${token}.ics;x`, 'path parameter'],
      [GET, `/cal//${token}.ics`, 'double slash'],
      [GET, `/cal/./${token}.ics`, 'a dot segment'],
      [GET, `/cal/%2e/${token}.ics`, 'an escaped dot segment'],
      [GET, `/cal/%2f${token}.ics`, 'an escaped slash'],
      [GET, `/cal/${token.slice(0, 10)}%2f${token.slice(11)}.ics`, 'an escaped slash inside the token'],
      [GET, `/cal/${token.slice(0, 10)}%00${token.slice(13)}.ics`, 'an escaped NUL inside the token'],
      [GET, `/cal/${token.slice(0, 42)}.ics`, 'a token of 42 characters'],
      [GET, `/cal/${token}A.ics`, 'a token of 44 characters'],
      [GET, `/cal/${token.slice(0, 42)}=.ics`, 'an equals sign in the token'],
      [GET, `/cal/${token.slice(0, 42)}+.ics`, 'a plus sign in the token'],
      [GET, `/cal/${token}`, 'no extension'],
      ['POST', `/cal/${token}.ics`, 'only GET and HEAD'],
      [GET, `/cal/${wrongToken}.ics`, 'a well-formed token nobody has'],
    ];
    const wrong = [];
    for (const [method, target, note] of ok) {
      const res = await raw(port, method, target);
      if (res.status !== 200 || (method === GET && !res.body.includes('BEGIN:VCALENDAR')) || (method === 'HEAD' && res.body !== '')) wrong.push(`${method} ${note}: got ${res.status}`);
    }
    for (const [method, target, note] of gone) {
      const res = await raw(port, method, target);
      if (res.status !== 404 || (method === GET && res.body !== unknown.body)) wrong.push(`${method} ${note}: wanted the plain 404, got ${res.status}`);
    }
    assert.deepEqual(wrong, []);
    // The upper-case and escaped forms of the prefix are not under /cal/ at all.
    assert.equal((await raw(port, GET, `/CAL/${token}.ics`)).status, 403);
    assert.equal((await raw(port, GET, `/cal%2f${token}.ics`)).status, 403);
    assert.equal((await raw(port, GET, `//cal/${token}.ics`)).status, 400);

    // A rotated token is dead, the new one lives; a turned-off one is dead.
    const jwt = access({ email: LUCA });
    const second = JSON.parse((await call('/api/calendar/feed', { method: 'POST', jwt, body: {} })).body).token;
    assert.equal((await raw(port, GET, `/cal/${token}.ics`)).status, 404);
    assert.equal((await raw(port, GET, `/cal/${second}.ics`)).status, 200);
    await call('/api/calendar/feed/remove', { method: 'POST', jwt, body: {} });
    assert.equal((await raw(port, GET, `/cal/${second}.ics`)).status, 404);
    for (const line of lines.filter(l => l.startsWith('cal:'))) assert.match(line, /^cal: (feed served \((GET|HEAD)\) to|unknown path \((GET|HEAD|POST)\) from) -$/);
  }));
