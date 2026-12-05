// /cal/ has no sign-in at all: Cloudflare Access lets every request for
// /cal/* through without checking or logging it, so the server is the only
// guard under that path. The server routes on the raw request target with an
// exact comparison and never normalises it. These tests pin that, and they
// send the target byte for byte over a socket: fetch() and new URL() rewrite
// dot segments and escapes, and the test would then pass for the wrong reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { withApp } from './fixtures/app.mjs';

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
