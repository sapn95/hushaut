// A request sent over a bare socket, byte for byte. fetch() and new URL()
// rewrite dot segments and escapes, and http.request() refuses some targets,
// so a test about the raw path or about a body that lies uses this.
import { connect } from 'node:net';

/**
 * Sends `head` lines and then each of `pieces` (strings), waiting `gap` ms
 * between them, and resolves with what came back: `{ status, headers, body,
 * closed }`. `closed` is true when the server ended the connection by itself
 * within `wait` ms of the answer. A reset after an answer is not an error:
 * a server that refuses a body and closes may reset a client that still sends.
 */
export function raw(port, { method = 'GET', target = '/', headers = {}, pieces = [], gap = 20, wait = 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const parts = [];
    let closed = false;
    socket.on('data', chunk => {
      parts.push(chunk);
      // An answer with a content-length is complete once that many bytes are in; waiting longer only slows a test that sends many requests.
      const text = Buffer.concat(parts);
      const end = text.indexOf('\r\n\r\n');
      const length = end === -1 ? null : /content-length: (\d+)/i.exec(text.subarray(0, end).toString('latin1'))?.[1];
      if (length !== null && length !== undefined && text.length >= end + 4 + Number(length) && !/connection: close/i.test(text.subarray(0, end).toString('latin1'))) finish();
    });
    socket.on('error', err => {
      // A server that has answered and closed may reset a client that still sends; the answer can arrive after the error, so the close decides.
      if (!parts.length && err.code !== 'EPIPE' && err.code !== 'ECONNRESET') reject(err);
    });
    socket.on('close', () => { closed = true; finish(); });
    const timer = setTimeout(finish, wait);
    let done = false;
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      const text = Buffer.concat(parts).toString('utf8');
      const [head, ...rest] = text.split('\r\n\r\n');
      const lines = head.split('\r\n');
      const found = Object.fromEntries(lines.slice(1).map(line => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]));
      resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(lines[0])?.[1]), headers: found, body: rest.join('\r\n\r\n'), closed });
    }
    const lines = [`${method} ${target} HTTP/1.1`, 'Host: hushaut.example.com', ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    (async () => {
      for (const piece of pieces) {
        await new Promise(r => setTimeout(r, gap));
        if (socket.destroyed) return;
        socket.write(piece);
      }
    })();
  });
}
