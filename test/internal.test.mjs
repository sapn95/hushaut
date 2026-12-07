import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { createAccess } from '../src/store/access.mjs';
import { Writable } from 'node:stream';
import { createInternalApp, startInternalServer } from '../src/web/internal.mjs';

/** What the server under test asks for at /dump. Made up, and long enough for the configuration to take it. */
const TOKEN = 'test-dump-token-'.repeat(3);
const BEARER = { authorization: `Bearer ${TOKEN}` };

/**
 * The internal server on a port of its own, with a database and a temp
 * directory it may write dumps to. `dumpToken: null` starts it the way it
 * runs without DUMP_TOKEN. `call` and `open` send the token unless they are
 * given other headers.
 */
async function withInternal(body, { db: dbOverride, remove, dumpToken = TOKEN } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hushaut-internal-'));
  const db = openDatabase(join(root, 'data'));
  const lines = [];
  const tmp = join(root, 'tmp');
  mkdirSync(tmp);
  const server = await startInternalServer({
    db: dbOverride ? dbOverride(db) : db,
    version: '9.9.9',
    commit: 'abc1234',
    dumpToken,
    log: line => lines.push(line),
    tmpDir: tmp,
    now: () => new Date('2026-12-05T14:05:09Z'),
    ...(remove ? { remove } : {}),
  }, { port: 0, host: '127.0.0.1' });
  const { port } = server.address();
  /** Starts a request; resolves with the response object once its headers are in. */
  const open = (path, method = 'GET', headers = BEARER) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, resolve);
    req.on('error', reject);
    req.end();
  });
  /** A whole response. */
  const call = async (path, method, headers) => {
    const res = await open(path, method, headers);
    const parts = [];
    for await (const chunk of res) parts.push(chunk);
    return { status: res.statusCode, headers: res.headers, raw: Buffer.concat(parts), body: Buffer.concat(parts).toString('utf8') };
  };
  try {
    await body({ call, open, db, lines, tmp, root });
  } finally {
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    try { db.close(); } catch { /* closed by the test */ }
    rmSync(root, { recursive: true, force: true });
  }
}

test('/version names the version and the commit, and asks for no token', () => withInternal(async ({ call, lines }) => {
  const res = await call('/version', 'GET', {});
  assert.equal(res.status, 200);
  assert.equal(res.body, 'hushaut v9.9.9 (commit abc1234)');
  assert.equal((await call('/version?x=1', 'GET', {})).status, 200);
  assert.deepEqual(lines, []);
}));

test('/dump without the token is 401, says so in the log without the guess, and writes no copy', () => withInternal(async ({ call, lines, tmp }) => {
  const guesses = [
    {},
    { authorization: '' },
    { authorization: 'Bearer' },
    { authorization: 'Bearer ' },
    { authorization: TOKEN },
    { authorization: `Basic ${TOKEN}` },
    { authorization: `Bearer ${TOKEN.slice(0, -1)}` },
    { authorization: `Bearer ${TOKEN}x` },
    { authorization: `Bearer ${TOKEN.slice(0, -1)}X` },
    { authorization: `Bearer ${TOKEN} ${TOKEN}` },
    { authorization: `Bearer x ${TOKEN}` },
    { authorization: `Token ${TOKEN}` },
    { authorization: `NotBearer ${TOKEN}` },
    { authorization: `Bearer\t${TOKEN}` },
    { 'x-dump-token': TOKEN },
  ];
  for (const headers of guesses) {
    const res = await call('/dump', 'GET', headers);
    assert.equal(res.status, 401, JSON.stringify(headers));
    assert.equal(res.body, 'unauthorized');
    assert.equal(res.headers['www-authenticate'], 'Bearer');
    assert.equal(res.headers['cache-control'], 'no-store');
  }
  assert.deepEqual(lines, guesses.map(() => 'dump refused: no valid token'), 'one line per refusal, and no guess in it');
  assert.deepEqual(readdirSync(tmp), [], 'nothing was copied for a caller without the token');
  // The token in the query is not the token in the header.
  assert.equal((await call(`/dump?token=${TOKEN}`, 'GET', {})).status, 401);
}));

test('/dump takes the token whatever the case of the word Bearer', () => withInternal(async ({ call, tmp }) => {
  for (const scheme of ['Bearer', 'bearer', 'BEARER']) {
    assert.equal((await call('/dump', 'GET', { authorization: `${scheme} ${TOKEN}` })).status, 200, scheme);
    // The server opens the gate when it has removed its copy, a moment after
    // the last byte. A request sent before that is a second dump, and gets 409.
    await emptied(tmp);
  }
  assert.equal((await call('/dump', 'GET', { authorization: `Bearer   ${TOKEN}` })).status, 200, 'more than one space');
  await emptied(tmp);
}));

test('a refused caller does not hold up or free the gate: a running dump stays the only one', () => withInternal(async ({ call, open, db, tmp }) => {
  db.exec('CREATE TABLE filler (data BLOB)');
  db.run('INSERT INTO filler VALUES (zeroblob(?))', 24_000_000);
  const first = await open('/dump');
  first.pause();
  assert.equal((await call('/dump', 'GET', {})).status, 401, 'no token: refused before the gate is looked at');
  assert.equal((await call('/dump')).status, 409, 'with the token: the gate');
  first.resume();
  await new Promise(resolve => first.on('end', resolve));
  await emptied(tmp);
}));

test('without a token in the configuration there is no /dump: 404 for everybody, and nothing in the log', () => withInternal(async ({ call, lines, tmp }) => {
  for (const headers of [{}, BEARER, { authorization: 'Bearer ' }]) {
    const res = await call('/dump', 'GET', headers);
    assert.equal(res.status, 404, JSON.stringify(headers));
    assert.equal(res.body, 'not found');
    assert.equal(res.headers['www-authenticate'], undefined);
  }
  assert.deepEqual(lines, []);
  assert.deepEqual(readdirSync(tmp), []);
  assert.equal((await call('/version', 'GET', {})).status, 200, '/version is there all the same');
}, { dumpToken: null }));

test('everything else is 404, including other methods on the two routes', () => withInternal(async ({ call }) => {
  for (const [path, method] of [['/', 'GET'], ['/healthz', 'GET'], ['/dump/', 'GET'], ['/dump', 'POST'], ['/version', 'POST'], ['/DUMP', 'GET'], ['/static/app.css', 'GET'], ['/cal/test.ics', 'GET']]) {
    const res = await call(path, method);
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.body, 'not found');
  }
}));

test('/dump streams a valid SQLite file with the rows in it, named by UTC time, and leaves no copy behind', () => withInternal(async ({ call, db, tmp, root }) => {
  createAccess(db, { timeZone: 'Europe/Zurich' }).createHousehold({ email: 'luca@example.com', household: 'Home', name: 'Luca', short: 'LU', language: 'de' }, new Date('2026-12-05T10:00:00Z'));
  const res = await call('/dump');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/vnd.sqlite3');
  assert.equal(res.headers['content-disposition'], 'attachment; filename="hushaut-20261205T140509Z.db"');
  assert.equal(Number(res.headers['content-length']), res.raw.length);
  assert.equal(res.headers['x-content-type-options'], 'nosniff', 'a database must not be sniffed into something a browser runs');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.raw.subarray(0, 15).toString('latin1'), 'SQLite format 3');
  await emptied(tmp);
  // The bytes are a working database holding the same rows.
  const restoreDir = join(root, 'restore');
  mkdirSync(restoreDir);
  writeFileSync(join(restoreDir, 'hushaut.db'), res.raw);
  const restored = openDatabase(restoreDir);
  try {
    assert.deepEqual(restored.all('SELECT name, short FROM member'), [{ name: 'Luca', short: 'LU' }]);
  } finally {
    restored.close();
  }
}));

test('a second dump while one is still being sent gets 409, and one after it is served again', () => withInternal(async ({ call, open, db, tmp, lines }) => {
  // Big enough that the socket buffers cannot swallow it: the first response stays open while its reader waits.
  db.exec('CREATE TABLE filler (data BLOB)');
  db.run('INSERT INTO filler VALUES (zeroblob(?))', 24_000_000);
  const first = await open('/dump');
  first.pause();
  assert.equal(first.statusCode, 200);
  assert.equal(existsSyncOne(tmp), true, 'the copy exists while it is sent');
  const second = await call('/dump');
  assert.equal(second.status, 409);
  assert.equal(second.body, 'a dump is already running');
  let size = 0;
  first.on('data', chunk => { size += chunk.length; });
  first.resume();
  await new Promise(resolve => first.on('end', resolve));
  assert.equal(size, Number(first.headers['content-length']));
  await emptied(tmp);
  assert.equal((await call('/dump')).status, 200);
  assert.ok(lines.some(l => /^dump: sent \d+ bytes/.test(l)));
}));

test('a reader that goes away mid-dump costs nothing: the copy is removed and the next dump works', () => withInternal(async ({ call, open, db, tmp, lines }) => {
  db.exec('CREATE TABLE filler (data BLOB)');
  db.run('INSERT INTO filler VALUES (zeroblob(?))', 24_000_000);
  const first = await open('/dump');
  first.pause();
  first.destroy();
  for (let i = 0; i < 250 && !lines.some(l => l.startsWith('dump failed')); i += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(lines.some(l => l.startsWith('dump failed')), 'the reason is in the log');
  await emptied(tmp);
  assert.equal((await call('/dump')).status, 200);
}));

test('a failed dump is 500 with the reason in the log only, and the next one is served', () => {
  let fail = true;
  return withInternal(async ({ call, lines, tmp }) => {
    const res = await call('/dump');
    assert.equal(res.status, 500);
    assert.equal(res.body, 'dump failed; see the log');
    assert.deepEqual(lines, ['dump failed: disk full']);
    assert.deepEqual(readdirSync(tmp), [], 'no leftover directory');
    fail = false;
    assert.equal((await call('/dump')).status, 200);
  }, {
    db: db => ({ ...db, vacuumInto(file) { if (fail) throw new Error('disk full'); db.vacuumInto(file); } }),
  });
});

test('a copy that cannot be removed is named in the log, and the next dump is served all the same', () => {
  let stuck = true;
  return withInternal(async ({ call, lines, tmp }) => {
    assert.equal((await call('/dump')).status, 200, 'the dump itself went out');
    // The server tidies up just after the last byte, so the line may come a moment later.
    const left = () => lines.find(l => l.startsWith('dump: the copy in '));
    for (let i = 0; i < 250 && !left(); i += 1) await new Promise(resolve => setTimeout(resolve, 20));
    const [copy] = readdirSync(tmp);
    assert.equal(left(), `dump: the copy in ${join(tmp, copy)} could not be removed: device busy`);
    stuck = false;
    assert.equal((await call('/dump')).status, 200, 'the gate is open again');
    for (let i = 0; i < 250 && readdirSync(tmp).length > 1; i += 1) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(readdirSync(tmp), [copy], 'the second copy is gone, the first is where the log said');
  }, {
    remove: dir => { if (stuck) throw new Error('device busy'); rmSync(dir, { recursive: true, force: true }); },
  });
});

test('a temporary directory that cannot be made is 500 as well', () => {
  return withInternal(async ({ call, lines, tmp }) => {
    rmSync(tmp, { recursive: true });
    const res = await call('/dump');
    assert.equal(res.status, 500);
    assert.match(lines[0], /^dump failed: /);
  });
});

/** Waits, for five seconds at most, until the server has removed its temporary copy, which it does just after the last byte is sent. */
async function emptied(dir) {
  for (let i = 0; i < 500 && readdirSync(dir).length; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(readdirSync(dir), [], 'the temporary copy is deleted');
}

/** Whether the directory holds exactly one dump directory with the copy in it. */
function existsSyncOne(dir) {
  return existsSync(dir) && readdirSync(dir).length === 1 && readdirSync(join(dir, readdirSync(dir)[0])).length === 1 && readFileSync(join(dir, readdirSync(dir)[0], 'dump.db')).length > 0;
}

/**
 * An answer whose reader hangs up while the last chunk is being written, so
 * the stream closes before it is finished. `kept` is how many bytes the
 * socket says it took, as a share of what was written.
 */
function hangingUp(kept = 1) {
  let expected = Infinity;
  let seen = 0;
  const res = new Writable({
    write(chunk, _encoding, done) {
      seen += chunk.length;
      res.socket.bytesWritten += Math.floor(chunk.length * kept);
      // The last chunk is never acknowledged: the close comes first.
      if (seen >= expected) setImmediate(() => res.destroy());
      else done();
    },
  });
  res.socket = { bytesWritten: 0 };
  res.headersSent = false;
  res.writeHead = (_status, headers) => {
    res.headersSent = true;
    expected = headers['content-length'];
  };
  return res;
}

async function dumpInto(res) {
  const root = mkdtempSync(join(tmpdir(), 'hushaut-internal-'));
  const db = openDatabase(join(root, 'data'));
  const lines = [];
  try {
    const app = createInternalApp({ db, version: '9.9.9', commit: 'abc1234', dumpToken: TOKEN, log: line => lines.push(line), tmpDir: root });
    await app.handle({ method: 'GET', url: '/dump', headers: BEARER }, res);
    return lines;
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('a reader that hangs up with the whole dump in hand is not a failed dump: the log says sent, and that nobody confirmed it', async () => {
  // curl closes as soon as it has content-length bytes. Now and then that is
  // before the answer is finished on this side, and the log said "failed".
  const lines = await dumpInto(hangingUp());
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^dump: sent [1-9][0-9]* bytes, unconfirmed: the reader closed first$/);
});

test('a reader that hangs up before the last byte did not get it', async () => {
  assert.deepEqual(await dumpInto(hangingUp(0.5)), ['dump failed: Premature close']);
});
