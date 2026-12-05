// A stand-in for Cloudflare Access: a key pair, tokens signed with it, and a
// real HTTP server that serves the key set the way
// https://<team>/cdn-cgi/access/certs does.
import { createServer } from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';

export const TEAM = 'team.example.com';
export const AUD = 'aud-tag-1';

export const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
/** A key Access never published. */
export const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;

const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');

/** A token as Access would sign it; `claims` and `header` override single fields. */
export function token(claims = {}, { key = privateKey, header = {} } = {}) {
  const nowS = Math.floor(Date.now() / 1000);
  const h = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT', ...header });
  const p = b64({ iss: `https://${TEAM}`, aud: [AUD], email: 'luca@example.com', exp: nowS + 600, nbf: nowS - 5, ...claims });
  const s = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url');
  return `${h}.${p}.${s}`;
}

/**
 * Serves the key set on a port of its own. `fetchImpl` is what a verifier
 * under test gets instead of fetch: it sends the request for the team's
 * address to this server. `hits` counts the fetches.
 */
export async function startCerts() {
  const state = { hits: 0, keys: [jwk] };
  const server = createServer((req, res) => {
    state.hits += 1;
    if (req.url !== '/cdn-cgi/access/certs') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ keys: state.keys }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    state,
    fetchImpl: (url, options) => {
      const expected = `https://${TEAM}/`;
      if (!url.startsWith(expected)) throw new Error(`unexpected certs URL ${url}`);
      return fetch(`http://127.0.0.1:${port}/${url.slice(expected.length)}`, options);
    },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}
