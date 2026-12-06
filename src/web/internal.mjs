// The internal server: cluster-internal, never reached by the tunnel, and a
// NetworkPolicy lets only the backup job in among the pods. It serves the two
// things the operator needs: which version runs, and a consistent copy of the
// database.
//
// No policy keeps out the node the pod runs on: Kubernetes always admits it.
// With most network plugins a pod on that node's host network counts as the
// node. So the copy is not handed to whoever arrives. /dump asks for the
// token in DUMP_TOKEN, and without that setting there is no /dump at all.
// /version has no sign-in: it says nothing that the image tag does not say.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

/** A small plain-text response. */
function plain(res, status, text, extra = {}) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
  res.end(text);
}

/** `20261205T140500Z`, for the name of a dump. */
const stamp = date => date.toISOString().replace(/[-:]|\.\d{3}/g, '');

/** Removes a dump's directory and the copy in it. */
const removeDir = dir => rmSync(dir, { recursive: true, force: true });

/** SHA-256 of a text. Two digests are equally long, whatever the texts were. */
const digest = text => createHash('sha256').update(text).digest();

/**
 * Whether the request carries the token as a bearer token. The digests are
 * compared in constant time, so the time an answer takes says nothing about
 * the token's length or about how much of a guess was right.
 */
function carriesToken(req, wanted) {
  const given = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
  return timingSafeEqual(digest(given), wanted);
}

/**
 * Builds the request handler. `deps`: db (the database module), version,
 * commit, dumpToken (what /dump asks for; without one there is no /dump),
 * log, tmpDir (where a dump is written for a moment), now, remove (deletes a
 * dump's directory).
 */
export function createInternalApp({ db, version, commit, dumpToken = null, log = console.log, tmpDir = tmpdir(), now = () => new Date(), remove = removeDir }) {
  let dumping = false;
  const wanted = dumpToken ? digest(dumpToken) : null;

  /**
   * GET /dump: VACUUM INTO a fresh file, stream it, delete it. One at a time:
   * a second request while one is still being sent gets 409. The copy is made
   * in one synchronous step, which blocks the process for as long as the
   * database is small, a few milliseconds.
   */
  async function dump(res) {
    if (dumping) return plain(res, 409, 'a dump is already running');
    dumping = true;
    let dir;
    let size;
    // The bytes given to the socket for this answer. The socket may serve
    // several requests, so the count starts where this one starts.
    const socket = res.socket;
    const before = socket?.bytesWritten ?? 0;
    const handed = () => (socket?.bytesWritten ?? 0) - before;
    try {
      dir = mkdtempSync(join(tmpDir, 'hushaut-dump-'));
      const file = join(dir, 'dump.db');
      db.vacuumInto(file);
      ({ size } = statSync(file));
      res.writeHead(200, {
        'content-type': 'application/vnd.sqlite3',
        'content-length': size,
        'content-disposition': `attachment; filename="hushaut-${stamp(now())}.db"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      await pipeline(createReadStream(file), res);
      log(`dump: sent ${size} bytes`);
    } catch (err) {
      // A reader that has the whole body may hang up before the answer counts
      // as finished here: curl does, now and then. The socket then took every
      // byte, which is as much as this side can know: its count includes
      // bytes not yet on the wire. So the line says sent, and says that the
      // reader did not wait. The reader is the judge: curl fails on a body
      // shorter than content-length.
      if (err.code === 'ERR_STREAM_PREMATURE_CLOSE' && size !== undefined && handed() >= size) {
        log(`dump: sent ${size} bytes, unconfirmed: the reader closed first`);
        return;
      }
      log(`dump failed: ${err.message}`);
      if (res.headersSent) res.destroy();
      else plain(res, 500, 'dump failed; see the log');
    } finally {
      // Whatever happened, the copy goes: it holds everything the database
      // does. The gate opens even when the removal fails, or one bad moment
      // on the disk would refuse every later dump. The log names the
      // directory, because a copy that stays is a copy of everything.
      try {
        if (dir) remove(dir);
      } catch (err) {
        log(`dump: the copy in ${dir} could not be removed: ${err.message}`);
      } finally {
        dumping = false;
      }
    }
  }

  return {
    /** The 'request' handler. */
    async handle(req, res) {
      const path = (req.url ?? '').split('?', 1)[0];
      if (req.method === 'GET' && path === '/version') {
        plain(res, 200, `hushaut v${version} (commit ${commit})`);
        return;
      }
      // Without a token in the configuration /dump is no route at all: the
      // answer is the 404 every other path gets.
      if (req.method === 'GET' && path === '/dump' && wanted) {
        if (!carriesToken(req, wanted)) {
          log('dump refused: no valid token');
          plain(res, 401, 'unauthorized', { 'www-authenticate': 'Bearer' });
          return;
        }
        await dump(res);
        return;
      }
      plain(res, 404, 'not found');
    },
  };
}

/** Starts the internal server. Resolves once it listens. */
export function startInternalServer(deps, { port, host }) {
  const app = createInternalApp(deps);
  const log = deps.log ?? console.log;
  const server = createServer((req, res) => {
    app.handle(req, res).catch(err => {
      log(`unhandled on internal ${req.method}: ${err.message}`);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
