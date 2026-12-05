import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { createMembers } from '../src/store/members.mjs';
import { startInternalServer } from '../src/web/internal.mjs';

/** The internal server on a port of its own, with a database and a temp directory it may write dumps to. */
async function withInternal(body, { db: dbOverride, remove } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hushaut-internal-'));
  const db = openDatabase(join(root, 'data'));
  const lines = [];
  const tmp = join(root, 'tmp');
  mkdirSync(tmp);
  const server = await startInternalServer({
    db: dbOverride ? dbOverride(db) : db,
    version: '9.9.9',
    commit: 'abc1234',
    log: line => lines.push(line),
    tmpDir: tmp,
    now: () => new Date('2026-12-05T14:05:09Z'),
    ...(remove ? { remove } : {}),
  }, { port: 0, host: '127.0.0.1' });
  const { port } = server.address();
  /** Starts a request; resolves with the response object once its headers are in. */
  const open = (path, method = 'GET') => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method }, resolve);
    req.on('error', reject);
    req.end();
  });
  /** A whole response. */
  const call = async (path, method) => {
    const res = await open(path, method);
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

test('/version names the version and the commit', () => withInternal(async ({ call }) => {
  const res = await call('/version');
  assert.equal(res.status, 200);
  assert.equal(res.body, 'hushaut v9.9.9 (commit abc1234)');
  assert.equal((await call('/version?x=1')).status, 200);
}));

test('everything else is 404, including other methods on the two routes', () => withInternal(async ({ call }) => {
  for (const [path, method] of [['/', 'GET'], ['/healthz', 'GET'], ['/dump/', 'GET'], ['/dump', 'POST'], ['/version', 'POST'], ['/DUMP', 'GET'], ['/static/app.css', 'GET'], ['/cal/test.ics', 'GET']]) {
    const res = await call(path, method);
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.body, 'not found');
  }
}));

test('/dump streams a valid SQLite file with the rows in it, named by UTC time, and leaves no copy behind', () => withInternal(async ({ call, db, tmp, root }) => {
  createMembers(db).create({ email: 'luca@example.com', name: 'Luca', short: 'LU', language: 'de' });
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
  assert.ok(lines.some(l => /^dump: sent \d+ bytes$/.test(l)));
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
