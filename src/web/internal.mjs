// The internal server: cluster-internal, never reached by the tunnel, and a
// NetworkPolicy lets only the backup job in among the pods. It has no sign-in,
// so it serves nothing but the two things the operator needs: which version
// runs, and a consistent copy of the database.
//
// No policy keeps out the node the pod runs on: Kubernetes always admits it.
// With most network plugins a pod on that node's host network counts as the
// node. INTERNAL_PORT=0 turns this server off where nothing takes dumps.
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

/**
 * Builds the request handler. `deps`: db (the database module), version,
 * commit, log, tmpDir (where a dump is written for a moment), now, remove
 * (deletes a dump's directory).
 */
export function createInternalApp({ db, version, commit, log = console.log, tmpDir = tmpdir(), now = () => new Date(), remove = removeDir }) {
  let dumping = false;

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
    try {
      dir = mkdtempSync(join(tmpDir, 'hushaut-dump-'));
      const file = join(dir, 'dump.db');
      db.vacuumInto(file);
      const { size } = statSync(file);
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
      if (req.method === 'GET' && path === '/dump') {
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
