// The receipt photo: the size read from a header, the store and its limits, the
// routes against a real server, the page that shows it, the history, the export
// and the dump. Every image is generated here (test/fixtures/receipt.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { NOW, thrown, withLedger } from './fixtures/ledger.mjs';
import { png } from './fixtures/picture.mjs';
import { asReceipt, digestOf, jpegOf, pngChunk, pngOf, webpChunk, webpExtended, webpLossless, webpLossy } from './fixtures/receipt.mjs';
import { DB_FILE, openDatabase } from '../src/store/db.mjs';
import { imageSize } from '../src/store/image-size.mjs';
import { sniffImage } from '../src/store/pictures.mjs';
import { RECEIPT_BYTES_MAX, RECEIPT_COUNT_MAX, RECEIPT_MAX, checkReceipt } from '../src/store/receipts.mjs';
import { ConflictError, LockedError, NotFoundError, StaleError, ValidationError } from '../src/store/errors.mjs';
import de from '../src/i18n/de.mjs';

const MARA_JWT = () => token({ email: MARA });
const NORA_JWT = () => token({ email: NORA });
const people = members => {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
};
const EQUAL = { mode: 'equal', members: [1, 2] };
let counter = 0;
const booking = (overrides = {}) => ({ client_id: `Example_receipt_${String((counter += 1)).padStart(8, '0')}`, amount: 4580, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: EQUAL, ...overrides });
const data = res => JSON.parse(res.body);
const put = (call, id, bytes, version, jwt) => call(`/api/expenses/${id}/receipt`, { method: 'PUT', body: asReceipt(bytes, version), ...(jwt ? { jwt } : {}) });
const refused = (fn, Kind, key, field) => {
  const e = thrown(fn);
  assert.ok(e instanceof Kind, `${Kind.name} expected, got ${e?.constructor?.name}: ${e?.message}`);
  assert.equal(e.key, key);
  if (field) assert.equal(e.field, field);
};

// ----- the size from the header -------------------------------------------------

test('imageSize reads the size from the header of each format, and nothing else', () => {
  assert.deepEqual(imageSize(jpegOf(1600, 1200), 'image/jpeg'), { width: 1600, height: 1200 });
  assert.deepEqual(imageSize(pngOf(640, 480), 'image/png'), { width: 640, height: 480 });
  assert.deepEqual(imageSize(png(4), 'image/png'), { width: 4, height: 4 }, 'a real PNG too');
  assert.deepEqual(imageSize(webpExtended(1000, 700), 'image/webp'), { width: 1000, height: 700 });
  assert.deepEqual(imageSize(webpLossless(321, 123), 'image/webp'), { width: 321, height: 123 });
  assert.deepEqual(imageSize(webpLossy(500, 400), 'image/webp'), { width: 500, height: 400 });
  assert.equal(imageSize(jpegOf(), 'image/gif'), null);
});

test('imageSize refuses a header that does not add up', () => {
  const noFrame = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]), Buffer.from([0xff, 0xda, 0, 4, 0, 0]), Buffer.alloc(20)]);
  assert.equal(imageSize(noFrame, 'image/jpeg'), null, 'a scan before any frame header');
  assert.equal(imageSize(Buffer.concat([Buffer.from([0xff, 0xd8, 0x00]), Buffer.alloc(30)]), 'image/jpeg'), null, 'no marker where one must be');
  assert.equal(imageSize(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1]), Buffer.alloc(30)]), 'image/jpeg'), null, 'a segment shorter than its own length field');
  assert.equal(imageSize(jpegOf(0, 10), 'image/jpeg'), null, 'a size of 0');
  assert.equal(imageSize(jpegOf(10, 10).subarray(0, 25), 'image/jpeg'), null, 'cut inside the frame header');
  const badPng = pngOf();
  badPng.write('XXXX', 12, 'latin1');
  assert.equal(imageSize(badPng, 'image/png'), null);
  const badLossless = webpLossless();
  badLossless[20] = 0;
  assert.equal(imageSize(badLossless, 'image/webp'), null, 'no signature byte');
  const badLossy = webpLossy();
  badLossy[23] = 0;
  assert.equal(imageSize(badLossy, 'image/webp'), null, 'no start code');
  assert.equal(imageSize(webpExtended(1, 1).subarray(0, 26), 'image/webp'), null);
});

test('imageSize skips fill bytes, restart markers and long segments on the way to the frame', () => {
  const fill = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xff, 0xd0, 0xff, 0x01]), jpegOf(77, 55).subarray(2)]);
  assert.deepEqual(imageSize(fill, 'image/jpeg'), { width: 77, height: 55 });
  assert.deepEqual(imageSize(jpegOf(90, 80, 10, { app: 60000 }), 'image/jpeg'), { width: 90, height: 80 }, 'past a segment that holds an EXIF block');
});

test('checkReceipt: the kind from the bytes, the size from the header, and a digest', () => {
  const bytes = jpegOf(1600, 900);
  assert.deepEqual(checkReceipt(bytes), { type: 'image/jpeg', etag: digestOf(bytes), width: 1600, height: 900, bytes });
  refused(() => checkReceipt(Buffer.alloc(0)), ValidationError, 'error.receipt.empty', 'image');
  refused(() => checkReceipt('text'), ValidationError, 'error.receipt.empty');
  refused(() => checkReceipt(Buffer.concat([jpegOf(), Buffer.alloc(RECEIPT_MAX)])), ValidationError, 'error.receipt.size');
  refused(() => checkReceipt(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')), ValidationError, 'error.receipt.type');
  refused(() => checkReceipt(Buffer.from('<html><script>alert(1)</script></html>')), ValidationError, 'error.receipt.type');
  refused(() => checkReceipt(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(30)])), ValidationError, 'error.receipt.unreadable');
  refused(() => checkReceipt(jpegOf(2401, 100)), ValidationError, 'error.receipt.dimensions');
  refused(() => checkReceipt(pngOf(100, 2401)), ValidationError, 'error.receipt.dimensions');
  assert.equal(checkReceipt(jpegOf(2400, 2400)).width, 2400, 'the limit itself is fine');
  assert.equal(sniffImage(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40)])), null);
});

// ----- the store ------------------------------------------------------------------

test('store: a photo is set, replaced and removed; each is a version and a history row without a byte', () => withLedger(({ stores, db, ctx, expense }) => {
  const e = expense();
  const first = jpegOf(800, 600, 100);
  const set = stores.receipts.set(e.id, { bytes: first, version: 1 }, ctx(1));
  assert.equal(set.changed, true);
  assert.equal(set.version, 2);
  assert.deepEqual({ ...set.receipt, created_at: undefined }, { type: 'image/jpeg', etag: digestOf(first), size: first.length, width: 800, height: 600, created_at: undefined });
  assert.deepEqual(stores.receipts.get(e.id).bytes, first);
  assert.equal(stores.expenses.get(e.id).version, 2);
  const second = pngOf(400, 300);
  const replaced = stores.receipts.set(e.id, { bytes: second, version: 2 }, ctx(2));
  assert.equal(replaced.version, 3);
  assert.equal(stores.receipts.meta(e.id).type, 'image/png', 'the type follows the bytes');
  assert.deepEqual(stores.receipts.remove(e.id, { version: 3 }, ctx(1)), { removed: true, version: 4 });
  assert.equal(stores.receipts.get(e.id), undefined);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM expense_receipt').n, 0, 'the bytes are gone from the table');
  const rows = db.all("SELECT action, before, after, member_id FROM op WHERE entity = 'expense' AND action LIKE 'receipt%' ORDER BY id");
  assert.deepEqual(rows.map(r => [r.action, r.member_id]), [['receipt_set', 1], ['receipt_replace', 2], ['receipt_remove', 1]]);
  assert.ok(rows.every(r => r.before === null && r.after === null), 'the history holds no snapshot');
  assert.deepEqual(stores.expenses.history(e.id).map(op => op.action), ['create', 'receipt_set', 'receipt_replace', 'receipt_remove']);
}));

test('store: the same photo again is no change, and removing none writes nothing', () => withLedger(({ stores, db, ctx, expense }) => {
  const e = expense();
  const bytes = jpegOf();
  stores.receipts.set(e.id, { bytes, version: 1 }, ctx(1));
  const again = stores.receipts.set(e.id, { bytes, version: 2 }, ctx(1));
  assert.deepEqual([again.changed, again.version], [false, 2]);
  assert.equal(db.all("SELECT 1 FROM op WHERE action LIKE 'receipt%'").length, 1);
  stores.receipts.remove(e.id, { version: 2 }, ctx(1));
  assert.deepEqual(stores.receipts.remove(e.id, { version: 3 }, ctx(1)), { removed: false, version: 3 });
  assert.equal(stores.expenses.get(e.id).version, 3, 'nothing was bumped');
  assert.equal(db.all("SELECT 1 FROM op WHERE action = 'receipt_remove'").length, 1);
}));

test('store: the checks of an expense write come first, in the order of the other writes', () => withLedger(({ stores, db, ctx, expense }) => {
  const e = expense();
  const bytes = jpegOf();
  refused(() => stores.receipts.set(e.id, { bytes }, ctx(1)), ValidationError, 'error.version.missing', 'version');
  refused(() => stores.receipts.remove(e.id, {}, ctx(1)), ValidationError, 'error.version.missing');
  refused(() => stores.receipts.set(999, { bytes, version: 1 }, ctx(1)), NotFoundError, undefined);
  refused(() => stores.receipts.set(0, { bytes, version: 1 }, ctx(1)), NotFoundError, undefined);
  assert.ok(thrown(() => stores.receipts.set(e.id, { bytes, version: 5 }, ctx(1))) instanceof StaleError, 'a stale version is a 409 with the current one');
  assert.ok(thrown(() => stores.receipts.remove(e.id, { version: 5 }, ctx(1))) instanceof StaleError);
  refused(() => stores.receipts.set(e.id, { bytes: Buffer.alloc(0), version: 1 }, ctx(1)), ValidationError, 'error.receipt.empty', 'image');
  stores.expenses.remove(e.id, { version: 1 }, ctx(1));
  refused(() => stores.receipts.set(e.id, { bytes, version: 2 }, ctx(1)), ConflictError, 'error.expense.deleted', 'id');
  refused(() => stores.receipts.remove(e.id, { version: 2 }, ctx(1)), ConflictError, 'error.expense.deleted');
  stores.expenses.restore(e.id, { version: 2 }, ctx(1));
  db.run("UPDATE household SET open_month = '2027-01' WHERE id = 1");
  refused(() => stores.receipts.set(e.id, { bytes, version: 3 }, ctx(1)), LockedError, 'error.expense.locked', 'day');
  refused(() => stores.receipts.remove(e.id, { version: 3 }, ctx(1)), LockedError, 'error.expense.locked');
  assert.equal(stores.receipts.get(e.id), undefined);
  assert.throws(() => stores.receipts.set(e.id, { bytes, version: 3 }, { by: 99, now: NOW }), TypeError, 'a context of a stranger is a caller bug');
}));

test('store: a receipt stays with a deleted expense, comes back with the restore, and is shown while it is deleted', () => withLedger(({ stores, ctx, expense }) => {
  const e = expense();
  stores.receipts.set(e.id, { bytes: jpegOf(), version: 1 }, ctx(1));
  stores.expenses.remove(e.id, { version: 2 }, ctx(1));
  assert.ok(stores.receipts.get(e.id), 'the bytes stay while the expense can be restored');
  stores.expenses.restore(e.id, { version: 3 }, ctx(1));
  assert.ok(stores.receipts.get(e.id));
}));

test('store: the limits per household count what a replaced photo gives back', () => withLedger(({ stores, db, ctx, expense }) => {
  const first = expense();
  const second = expense();
  const big = jpegOf(800, 600, RECEIPT_MAX - 200);
  assert.ok(big.length <= RECEIPT_MAX);
  // 100 MiB is reached by the rows themselves, not by 150 uploads: the table takes a row of any size up to its own check.
  stores.receipts.set(first.id, { bytes: big, version: 1 }, ctx(1));
  const filler = Buffer.alloc(RECEIPT_MAX, 1);
  const room = RECEIPT_BYTES_MAX - big.length - filler.length * Math.floor((RECEIPT_BYTES_MAX - big.length) / filler.length);
  db.run('PRAGMA foreign_keys = OFF');
  const ids = [];
  for (let i = 0; i < Math.floor((RECEIPT_BYTES_MAX - big.length) / filler.length); i += 1) {
    const id = 1000 + i;
    ids.push(id);
    db.run("INSERT INTO expense (id, household_id, amount, purpose, day, category, paid_by, split, client_id, created_by, created_at) VALUES (?, 1, 100, 'Example_Fill', '2026-12-01', 'other', 1, '{}', ?, 1, '2026-12-01')", id, `Example_fill_${id}`);
    db.run("INSERT INTO expense_receipt (expense_id, household_id, type, bytes, etag, width, height, created_at) VALUES (?, 1, 'image/jpeg', ?, '0123456789abcdef', 10, 10, '2026-12-01')", id, filler);
  }
  db.run('PRAGMA foreign_keys = ON');
  assert.equal(stores.receipts.usage().bytes, RECEIPT_BYTES_MAX - room);
  // What is left is `room` bytes: a photo bigger than that is refused, and says what to do.
  const over = jpegOf(800, 600, room + 10);
  refused(() => stores.receipts.set(second.id, { bytes: over, version: 1 }, ctx(1)), ConflictError, 'error.receipt.quota', 'image');
  assert.equal(stores.receipts.get(second.id), undefined);
  // Replacing the first photo by one of the same size does not count the old one twice.
  const swap = jpegOf(801, 600, big.length - jpegOf(801, 600, 0).length);
  assert.equal(stores.receipts.set(first.id, { bytes: swap, version: 2 }, ctx(1)).changed, true);
  // A removal gives the room back.
  stores.receipts.remove(first.id, { version: 3 }, ctx(1));
  assert.equal(stores.receipts.set(second.id, { bytes: over, version: 1 }, ctx(1)).changed, true);
}));

test('store: at most 300 receipts per household', () => withLedger(({ stores, db, ctx, expense }) => {
  const mine = expense();
  db.run('PRAGMA foreign_keys = OFF');
  for (let i = 0; i < RECEIPT_COUNT_MAX; i += 1) {
    const id = 2000 + i;
    db.run("INSERT INTO expense (id, household_id, amount, purpose, day, category, paid_by, split, client_id, created_by, created_at) VALUES (?, 1, 100, 'Example_Fill', '2026-12-01', 'other', 1, '{}', ?, 1, '2026-12-01')", id, `Example_count_${id}`);
    db.run("INSERT INTO expense_receipt (expense_id, household_id, type, bytes, etag, width, height, created_at) VALUES (?, 1, 'image/jpeg', ?, '0123456789abcdef', 10, 10, '2026-12-01')", id, Buffer.from([1]));
  }
  db.run('PRAGMA foreign_keys = ON');
  refused(() => stores.receipts.set(mine.id, { bytes: jpegOf(), version: 1 }, ctx(1)), ConflictError, 'error.receipt.quota');
  // A replace does not add one.
  const own = 2000;
  const stored = db.get('SELECT version FROM expense WHERE id = ?', own).version;
  assert.equal(stores.receipts.set(own, { bytes: jpegOf(), version: stored }, ctx(1)).changed, true);
}));

test('store: the table itself refuses a row of another household and one over its size', () => withLedger(({ stores, db, expense }) => {
  const e = expense();
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Other', '2026-12', '2026-12', '2026-12-01')");
  const insert = (household, bytes) => () => db.run("INSERT INTO expense_receipt (expense_id, household_id, type, bytes, etag, width, height, created_at) VALUES (?, ?, 'image/jpeg', ?, '0123456789abcdef', 10, 10, 'x')", e.id, household, bytes);
  assert.throws(insert(2, Buffer.from([1])), /receipt crosses households/);
  assert.throws(insert(1, Buffer.alloc(RECEIPT_MAX + 1)), /CHECK/);
  insert(1, Buffer.from([1]))();
  assert.throws(() => db.run('UPDATE expense_receipt SET household_id = 2 WHERE expense_id = ?', e.id), /receipt crosses households/);
  assert.equal(stores.receipts.usage().count, 1);
}));

test('store: an expense of another household has no receipt here', () => withLedger(({ stores, root, db, ctx, expense }) => {
  const e = expense();
  stores.receipts.set(e.id, { bytes: jpegOf(), version: 1 }, ctx(1));
  db.run("INSERT INTO household (id, name, start_month, open_month, created_at) VALUES (2, 'Other', '2026-12', '2026-12', '2026-12-01')");
  const other = root.forHousehold(2);
  assert.equal(other.receipts.get(e.id), undefined);
  assert.equal(other.receipts.meta(e.id), undefined);
  assert.deepEqual(other.receipts.usage(), { count: 0, bytes: 0 });
  assert.ok(thrown(() => other.receipts.requireExpense(e.id)) instanceof NotFoundError);
  assert.ok(thrown(() => other.receipts.set(e.id, { bytes: jpegOf(), version: 1 }, { by: null, now: NOW })) instanceof NotFoundError);
}));

test('the export says which expenses have a receipt, with type, size, digest and size in pixels, never the bytes', () => withLedger(({ stores, ctx, expense }) => {
  const a = expense({ purpose: 'Example_With' });
  const b = expense({ purpose: 'Example_Without' });
  const bytes = pngOf(640, 480, 300);
  stores.receipts.set(a.id, { bytes, version: 1 }, ctx(1));
  const out = stores.exporter.data();
  assert.deepEqual(out.expenses.find(x => x.id === a.id).receipt, { type: 'image/png', size: bytes.length, digest: digestOf(bytes), width: 640, height: 480 });
  assert.equal(out.expenses.find(x => x.id === b.id).receipt, null);
  const text = JSON.stringify(out);
  assert.equal(text.includes(bytes.toString('base64')), false);
  assert.equal(text.includes(bytes.toString('base64').slice(0, 40)), false);
}));

test('the dump holds the photo, because it is the database', () => withLedger(({ stores, db, ctx, expense }) => {
  const e = expense();
  const bytes = jpegOf(800, 600, 500);
  stores.receipts.set(e.id, { bytes, version: 1 }, ctx(1));
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-dump-'));
  try {
    const copy = join(dir, 'copy.db');
    db.vacuumInto(copy);
    // Restore the way the README says: the file becomes DATA_DIR/hushaut.db.
    const restoreDir = join(dir, 'restored');
    mkdirSync(restoreDir);
    copyFileSync(copy, join(restoreDir, DB_FILE));
    const restored = openDatabase(restoreDir);
    try {
      assert.deepEqual(Buffer.from(restored.get('SELECT bytes FROM expense_receipt WHERE expense_id = ?', e.id).bytes), bytes);
    } finally {
      restored.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}));

// ----- the routes -------------------------------------------------------------------

test('routes: upload, show with the headers of a private image, 304 for the same digest, and never cached for good', () => withHome(async ({ call, members }) => {
  people(members);
  const made = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  const bytes = jpegOf(1200, 800, 300);
  const up = await put(call, made.id, bytes, made.version);
  assert.equal(up.status, 200);
  const body = data(up);
  assert.deepEqual([body.version, body.changed, body.receipt.type, body.receipt.size, body.receipt.width, body.receipt.height], [2, true, 'image/jpeg', bytes.length, 1200, 800]);
  assert.deepEqual(Object.keys(body.receipt).toSorted(), ['etag', 'height', 'size', 'type', 'width']);
  const got = await call(`/expenses/${made.id}/receipt`);
  assert.equal(got.status, 200);
  assert.equal(got.headers['content-type'], 'image/jpeg');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.equal(got.headers.etag, `"${body.receipt.etag}"`);
  assert.equal(got.headers['cache-control'], 'private, no-cache');
  assert.equal(got.headers['content-disposition'], 'attachment; filename="picture"');
  assert.equal(got.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.deepEqual(got.raw, bytes);
  const again = await call(`/expenses/${made.id}/receipt`, { headers: { 'if-none-match': got.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.raw.length, 0);
  assert.equal((await call(`/expenses/${made.id}/receipt?v=${body.receipt.etag}`)).headers['cache-control'], 'private, no-cache', 'never cached for good: a removal must reach the browser');
  assert.equal((await call(`/expenses/${made.id}/receipt?v=other`)).headers['cache-control'], 'private, no-cache');
  assert.equal((await call(`/expenses/${made.id}/receipt`, { jwt: MARA_JWT() })).status, 200, 'the other member sees it');
  // A photo that is not an image of the three kinds is not served as one, whatever its name says: nothing else can be stored.
  assert.equal((await call('/expenses/999/receipt')).status, 404);
  const none = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  assert.equal((await call(`/expenses/${none.id}/receipt`)).status, 404, 'an expense without a photo');
}));

test('routes: the household of a receipt is the household of the one asking', () => withHome(async ({ call, bare, members, stores }) => {
  people(members);
  const made = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  await put(call, made.id, jpegOf(), made.version);
  stores.access.createHousehold({ email: NORA, household: 'Other', name: 'Nora', short: 'NO', language: 'de' }, NOW);
  assert.notEqual((await bare(`/h/1/expenses/${made.id}/receipt`, { jwt: NORA_JWT() })).status, 200, 'a stranger gets nothing');
  assert.equal((await bare(`/h/2/expenses/${made.id}/receipt`, { jwt: NORA_JWT() })).status, 404, 'the expense of household 1 is nobody\'s in household 2');
  assert.notEqual((await bare(`/h/1/expenses/${made.id}/receipt`, { jwt: null })).status, 200);
  const write = await bare(`/h/2/api/expenses/${made.id}/receipt`, { method: 'PUT', jwt: NORA_JWT(), body: asReceipt(jpegOf(), 1) });
  assert.equal(write.status, 404, 'and it cannot be written to from there either');
  const remove = await bare(`/h/2/api/expenses/${made.id}/receipt`, { method: 'DELETE', jwt: NORA_JWT(), body: { version: 2 } });
  assert.equal(remove.status, 404);
}));

test('routes: refusals name the field and say it in words; the write headers are the other writes\' own', () => withHome(async ({ call, members, db }) => {
  people(members);
  const made = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  const url = `/api/expenses/${made.id}/receipt`;
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  for (const [body, key] of [
    [asReceipt(svg, 1), 'error.receipt.type'],
    [{ image: '', version: 1 }, 'error.receipt.type'],
    [{ image: '***', version: 1 }, 'error.receipt.type'],
    [{ image: 5, version: 1 }, 'error.receipt.type'],
    [{ version: 1 }, 'error.receipt.type'],
    [asReceipt(jpegOf(3000, 100), 1), 'error.receipt.dimensions'],
    [asReceipt(Buffer.concat([jpegOf(), Buffer.alloc(RECEIPT_MAX)]), 1), 'error.receipt.size'],
  ]) {
    const res = await call(url, { method: 'PUT', body });
    assert.equal(res.status, 400, key);
    assert.deepEqual(data(res), { error: de[key], field: 'image' });
  }
  const noVersion = await call(url, { method: 'PUT', body: { image: jpegOf().toString('base64') } });
  assert.deepEqual([noVersion.status, data(noVersion).field], [400, 'version']);
  // The route limit is the base64 of the biggest photo and a little more: a body well above it is 413 before it is read.
  const huge = await call(url, { method: 'PUT', body: JSON.stringify({ image: 'A'.repeat(1_100_000), version: 1 }) });
  assert.equal(huge.status, 413);
  assert.equal(data(await call(url, { method: 'PUT', body: asReceipt(jpegOf(), 7) })).field, 'version', 'a stale version names the version');
  assert.equal((await call(url, { method: 'PUT', body: asReceipt(jpegOf(), 7) })).status, 409);
  // The same rules as any write: another site, no marker, a plain form post.
  assert.equal((await call(url, { method: 'PUT', body: asReceipt(jpegOf(), 1), site: 'cross-site' })).status, 403);
  assert.equal((await call(url, { method: 'PUT', body: asReceipt(jpegOf(), 1), xhr: false })).status, 403);
  assert.equal((await call(url, { method: 'PUT', body: asReceipt(jpegOf(), 1), jwt: null })).status, 403);
  assert.equal((await call(url, { method: 'DELETE', body: { version: 1 }, site: 'cross-site' })).status, 403);
  // An inactive member cannot sign in to write.
  db.run('UPDATE member SET active = 0 WHERE id = 2');
  assert.notEqual((await call(url, { method: 'PUT', body: asReceipt(jpegOf(), 1), jwt: MARA_JWT() })).status, 200);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM expense_receipt').n, 0, 'nothing was stored by any refused call');
}));

test('routes: a closed month locks the receipt like the expense, a deleted expense is a 409, and the restore brings the photo back', () => withHome(async ({ call, members, db }) => {
  people(members);
  const made = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  const up = data(await put(call, made.id, jpegOf(), made.version));
  const gone = data(await call(`/api/expenses/${made.id}/remove`, { method: 'POST', body: { version: up.version } }));
  const whileDeleted = await put(call, made.id, jpegOf(900, 700), gone.version);
  assert.deepEqual([whileDeleted.status, data(whileDeleted).error], [409, de['error.expense.deleted']]);
  assert.equal((await call(`/api/expenses/${made.id}/receipt`, { method: 'DELETE', body: { version: gone.version } })).status, 409);
  assert.equal((await call(`/expenses/${made.id}/receipt`)).status, 200, 'the photo is still there for the deleted expense');
  const page = await call(`/expenses/${made.id}`);
  assert.match(page.body, /id="receipt-open"/);
  assert.doesNotMatch(page.body, /id="receipt-remove-open"|receipt-remove-dialog/, 'no way to remove it while the expense is deleted');
  const back = data(await call(`/api/expenses/${made.id}/restore`, { method: 'POST', body: { version: gone.version } }));
  db.run("UPDATE household SET open_month = '2027-01' WHERE id = 1");
  const locked = await put(call, made.id, jpegOf(901, 700), back.version);
  assert.deepEqual([locked.status, data(locked)], [423, { error: de['error.expense.locked'], field: 'day' }]);
  assert.equal((await call(`/api/expenses/${made.id}/receipt`, { method: 'DELETE', body: { version: back.version } })).status, 423);
  const closed = await call(`/expenses/${made.id}`);
  assert.match(closed.body, /id="receipt-open"/, 'the photo is shown in a closed month');
  assert.doesNotMatch(closed.body, /id="receipt-remove-open"/);
  assert.equal((await call(`/expenses/${made.id}/receipt`)).status, 200);
}));

test('routes: remove deletes the bytes for good, and the page and the history say so without the photo', () => withHome(async ({ call, members, db, stores }) => {
  people(members);
  const made = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  const up = data(await put(call, made.id, jpegOf(1000, 700, 2000), made.version));
  const page = await call(`/expenses/${made.id}`);
  assert.match(page.body, new RegExp(`<img class="receipt-thumb" src="/h/1/expenses/${made.id}/receipt\\?v=${up.receipt.etag}"`));
  assert.match(page.body, /id="receipt-remove-open"/);
  assert.ok(page.body.includes(de['receipt.h_set']));
  const gone = await call(`/api/expenses/${made.id}/receipt`, { method: 'DELETE', body: { version: up.version } });
  assert.deepEqual(data(gone), { removed: true, version: up.version + 1 });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM expense_receipt').n, 0);
  assert.equal((await call(`/expenses/${made.id}/receipt`)).status, 404);
  const after = await call(`/expenses/${made.id}`);
  assert.ok(after.body.includes(de['receipt.h_remove']));
  assert.ok(after.body.includes(de['receipt.none']), 'it says how to add one again');
  assert.doesNotMatch(after.body, /id="receipt-open"/);
  const text = JSON.stringify(stores.expenses.history(made.id));
  assert.equal(text.includes('receipt_set'), true);
  assert.equal(text.includes(up.receipt.etag), false, 'the history holds no digest');
  // The same page for the other language says it in English.
  const english = await call(`/expenses/${made.id}`, { jwt: MARA_JWT() });
  assert.match(english.body, /Receipt removed/);
}));

test('pages: the form carries the photo card, and an edit shows the saved photo with the way to remove it', () => withHome(async ({ call, members }) => {
  people(members);
  const fresh = await call('/expenses/new');
  assert.match(fresh.body, /id="receipt-file"[^>]*accept="image\/\*"/);
  assert.match(fresh.body, /id="receipt-camera-file"[^>]*accept="image\/\*" capture="environment"/, 'the capture hint is on the camera input');
  assert.match(fresh.body, /<canvas id="receipt-canvas"/, 'the preview is a canvas');
  assert.doesNotMatch(fresh.body, /receipt-read|receipt-where/, 'no model, no button and no sentence');
  assert.ok(fresh.body.indexOf('expense-form.js') < fresh.body.indexOf('receipt.js'));
  assert.doesNotMatch(fresh.body, /id="receipt-current"/);
  const made = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  const up = data(await put(call, made.id, jpegOf(640, 480), made.version));
  const edit = await call(`/expenses/${made.id}/edit`);
  assert.match(edit.body, new RegExp(`id="receipt-current"[\\s\\S]*src="/h/1/expenses/${made.id}/receipt\\?v=${up.receipt.etag}"`));
  assert.match(edit.body, /id="receipt-remove-saved"/);
  // The notice after a save whose photo did not arrive.
  const failed = await call(`/expenses/${made.id}?saved=1&receipt=failed`);
  assert.doesNotMatch(failed.body, /Das Foto ist nicht|nicht gespeichert/, 'with a photo stored the notice is not needed');
  const bare = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  const notice = await call(`/expenses/${bare.id}?saved=1&receipt=failed`);
  assert.ok(notice.body.includes(de['receipt.upload_failed']));
  assert.equal((await call(`/expenses/${bare.id}?saved=1`)).body.includes(de['receipt.upload_failed']), false);
  // The pages keep the policy as it was: no blob: or data: made for them.
  assert.doesNotMatch(fresh.headers['content-security-policy'], /blob:/);
  assert.equal(fresh.headers['content-security-policy'], edit.headers['content-security-policy']);
}));

test('pages: the repeating form has no receipt card, and no script of it', () => withHome(async ({ call, members }) => {
  people(members);
  const form = await call('/repeating/new');
  assert.equal(form.status, 200, 'the form is there, so the check below looks at real markup');
  assert.match(form.body, /<form/);
  assert.doesNotMatch(form.body, /receipt-box|receipt\.js/);
}));

test('a stranger\'s photo is never an image the server made up: only the three raster kinds are stored and served', () => withHome(async ({ call, members }) => {
  people(members);
  const made = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  const html = Buffer.from('<!doctype html><script>alert(1)</script>'.padEnd(40, ' '));
  assert.equal((await put(call, made.id, html, made.version)).status, 400);
  const whole = jpegOf();
  // The script sits inside the scan data, before the end marker: still a whole JPEG, served as one.
  const polyglot = Buffer.concat([whole.subarray(0, whole.length - 2), Buffer.from('<script>alert(1)</script>'), whole.subarray(whole.length - 2)]);
  const ok = await put(call, made.id, polyglot, made.version);
  assert.equal(ok.status, 200, 'a file with a JPEG start is a JPEG to us');
  const got = await call(`/expenses/${made.id}/receipt`);
  assert.equal(got.headers['content-type'], 'image/jpeg', 'and is served as one, nosniff, as an attachment, in a sandbox');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.match(got.headers['content-disposition'], /^attachment/);
}));

// ----- whole files, and no metadata -----------------------------------------------

/** A marker text that stands for a location block: it must never be stored or served. */
const SECRET = Buffer.from('Example_gps_marker', 'latin1');

test('checkReceipt cuts metadata out of a JPEG, a PNG and a WebP, whatever client sent it', () => {
  const jpeg = checkReceipt(jpegOf(800, 600, 64, { exif: Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), SECRET]) }));
  assert.equal(jpeg.bytes.includes(SECRET), false, 'APP1 is gone');
  assert.deepEqual([jpeg.width, jpeg.height], [800, 600]);
  assert.equal(jpeg.etag, digestOf(jpeg.bytes), 'the digest is of what is stored');
  assert.deepEqual(jpeg.bytes, jpegOf(800, 600, 64), 'what is left is the picture without the block and the comment');
  const png = checkReceipt(pngOf(800, 600, 32, [pngChunk('tEXt', Buffer.concat([Buffer.from('GPS\0'), SECRET])), pngChunk('eXIf', SECRET)]));
  assert.equal(png.bytes.includes(SECRET), false);
  assert.deepEqual(png.bytes, pngOf(800, 600, 32));
  const webp = webpExtended(800, 600);
  const withExif = Buffer.concat([webp.subarray(12), webpChunk('EXIF', SECRET), webpChunk('XMP ', SECRET)]);
  const body = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), withExif]);
  body.writeUInt32LE(body.length - 8, 4);
  body[20] = 0x0c;
  const cleaned = checkReceipt(body);
  assert.equal(cleaned.bytes.includes(SECRET), false);
  assert.equal(cleaned.bytes[20] & 0x0c, 0, 'the flags no longer announce EXIF or XMP');
  assert.equal(cleaned.bytes.readUInt32LE(4), cleaned.bytes.length - 8, 'the RIFF size is right again');
  assert.deepEqual(cleaned.bytes, webp);
});

/** A JPEG segment: the marker, the length field and the body. */
const segment = (marker, body) => Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);

test('checkReceipt cuts metadata that sits between the scans of a multi-scan JPEG, and keeps the stuffed bytes and restart markers of the data', () => {
  const first = jpegOf(800, 600, 64);
  const head = first.subarray(0, first.length - 2);
  const scan = Buffer.concat([Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), Buffer.from([0x11, 0xff, 0x00, 0x22, 0xff, 0xd0, 0x33, 0x44, 0xff])]);
  const end = Buffer.from([0xff, 0xd9]);
  const dirty = Buffer.concat([head, segment(0xfe, SECRET), segment(0xe1, SECRET), segment(0xed, SECRET), scan, segment(0xfe, SECRET), end]);
  const cleaned = checkReceipt(dirty);
  assert.equal(cleaned.bytes.includes(SECRET), false, 'no comment or APPn survives between or after the scans');
  assert.deepEqual(cleaned.bytes, Buffer.concat([head, scan, end]), 'the data of both scans is untouched');
  assert.deepEqual([cleaned.width, cleaned.height], [800, 600]);
  assert.equal(cleaned.etag, digestOf(cleaned.bytes));
  // Cut anywhere, the answer is a refusal or a clean file, never another error and never a hang.
  for (let n = 0; n < dirty.length; n += 1) {
    const cut = dirty.subarray(0, n);
    try {
      assert.ok(checkReceipt(cut).bytes.subarray(-2).equals(end), `a prefix of ${n} bytes that passes ends with the end marker`);
    } catch (e) {
      assert.ok(e instanceof ValidationError, `a prefix of ${n} bytes is refused, got ${e}`);
    }
  }
  // A scan with no data before the next marker, a second scan cut off, and bytes after the end marker are refused.
  refused(() => checkReceipt(Buffer.concat([head, scan.subarray(0, 10), segment(0xfe, SECRET), end])), ValidationError, 'error.receipt.unreadable');
  refused(() => checkReceipt(Buffer.concat([head, scan.subarray(0, 14)])), ValidationError, 'error.receipt.unreadable');
  refused(() => checkReceipt(Buffer.concat([head, scan, end, segment(0xfe, SECRET)])), ValidationError, 'error.receipt.unreadable');
  refused(() => checkReceipt(Buffer.concat([head, scan, Buffer.from([0xff])])), ValidationError, 'error.receipt.unreadable');
});

test('the store keeps and serves the picture without its metadata', () => withLedger(({ stores, ctx, expense }) => {
  const e = expense();
  const dirty = jpegOf(800, 600, 64, { exif: SECRET });
  stores.receipts.set(e.id, { bytes: dirty, version: 1 }, ctx(1));
  const stored = stores.receipts.get(e.id);
  assert.equal(stored.bytes.includes(SECRET), false);
  assert.equal(stored.etag, digestOf(stored.bytes));
  assert.equal(stored.size, stored.bytes.length);
}));

test('a picture cut short is no picture: a header with no data behind it, no end marker, a chunk past the end', () => {
  const whole = jpegOf(800, 600, 64);
  // 25 bytes: the start, a frame header and nothing else.
  const headerOnly = Buffer.concat([Buffer.from([0xff, 0xd8]), whole.subarray(whole.indexOf(Buffer.from([0xff, 0xc0])), whole.indexOf(Buffer.from([0xff, 0xc0])) + 19), Buffer.from([0xff, 0xd9])]);
  refused(() => checkReceipt(headerOnly), ValidationError, 'error.receipt.unreadable');
  refused(() => checkReceipt(whole.subarray(0, whole.length - 2)), ValidationError, 'error.receipt.unreadable');
  refused(() => checkReceipt(whole.subarray(0, whole.length - 30)), ValidationError, 'error.receipt.unreadable');
  refused(() => checkReceipt(Buffer.concat([whole, Buffer.from('tail')])), ValidationError, 'error.receipt.unreadable');
  const notEnd = Buffer.from(whole);
  notEnd[notEnd.length - 1] = 0xd0;
  refused(() => checkReceipt(notEnd), ValidationError, 'error.receipt.unreadable');
  const png = pngOf(800, 600);
  refused(() => checkReceipt(png.subarray(0, png.length - 12)), ValidationError, 'error.receipt.unreadable');
  refused(() => checkReceipt(png.subarray(0, 40)), ValidationError, 'error.receipt.unreadable');
  const head = Buffer.concat([png.subarray(0, 8), pngChunk('IHDR', png.subarray(16, 29)), pngChunk('IEND')]);
  refused(() => checkReceipt(head), ValidationError, 'error.receipt.unreadable');
  // A WebP with a header and no image chunk, and one whose last chunk runs past the end.
  const ext = webpExtended(800, 600);
  const noImage = Buffer.from(ext.subarray(0, 12 + 8 + 18));
  noImage.writeUInt32LE(noImage.length - 8, 4);
  refused(() => checkReceipt(noImage), ValidationError, 'error.receipt.unreadable');
  const lossy = webpLossy(800, 600);
  const broken = Buffer.from(lossy);
  broken.writeUInt32LE(500, 16);
  refused(() => checkReceipt(broken), ValidationError, 'error.receipt.unreadable');
});

test('the form card says what a removal does where the person looks: the hint sits by the photo, the two removals have two names, and the stylesheet dims and marks', () => withHome(async ({ call, members }) => {
  people(members);
  const made = data(await call('/api/expenses', { method: 'POST', body: booking() }));
  await put(call, made.id, jpegOf(640, 480), made.version);
  const edit = await call(`/expenses/${made.id}/edit`);
  const current = edit.body.slice(edit.body.indexOf('id="receipt-current"'));
  const hint = current.indexOf('id="receipt-pending-remove"');
  const button = current.indexOf('id="receipt-remove-saved"');
  assert.ok(hint >= 0 && button >= 0, 'both the hint and the button are there');
  assert.ok(hint < button, 'the hint is under the photo, before the buttons');
  // "Remove" is for the saved receipt only; the chosen file is discarded.
  assert.match(edit.body, />Beleg entfernen</);
  assert.match(edit.body, />Auswahl verwerfen</);
  assert.doesNotMatch(edit.body, />Foto entfernen</);
  const css = readFileSync(join(import.meta.dirname, '..', 'public', 'app.css'), 'utf8');
  assert.match(css, /\.receipt-current\[data-removing\] \.receipt-thumb \{[^}]*opacity/, 'a photo marked for removal looks marked');
  assert.match(css, /\.receipt-state\[data-state="error"\] \{[^}]*color: var\(--negative\)/, 'a failed reading has the error colour');
  assert.match(css, /\.receipt-state\[data-state="error"\]::before \{ content:/, 'and a sign, so colour is not alone');
  assert.match(css, /\.read-mark \{/);
  // The words of the page speak to the person, never in the first person.
  const en = await call(`/expenses/${made.id}/edit`, { jwt: MARA_JWT() });
  assert.doesNotMatch(en.body, /I left the amount empty/);
}));
