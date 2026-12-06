// The files under /static/. The map is made once, at start-up, from a listing
// of public/: a path that is not a key of it is a 404, which is also what
// stops path tricks, because nothing here ever opens a path made from the
// request.
//
// Two forms are served. /static/<version>/<path> is the one the pages use:
// the files cannot change under the running version, so they are kept for a
// year, and any other version is a 404. /static/<path> stays for what an
// installed app or an old manifest still names; it is kept for five minutes,
// and a script is asked for again each time.
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

/** The content type of each extension a file of public/ may have. */
const TYPES = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
};

/**
 * The files of `dir` by their path below it, with slashes: `{ type, path }`.
 * The service worker is left out (it is served at /sw.js, with its version in
 * front), and so is anything with a dot at the start of a name. A file with an
 * extension that has no type here stops the start: it would be served as
 * nothing, and a missing page would be the only sign.
 */
export function listPublic(dir = PUBLIC) {
  const files = new Map();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    const name = full.slice(dir.length + 1).split(/[\\/]/).join('/');
    if (name === 'sw.js' || name.split('/').some(part => part.startsWith('.'))) continue;
    const type = TYPES[name.slice(name.lastIndexOf('.'))];
    if (!type) throw new Error(`public/${name} has an extension with no content type in src/web/static.mjs`);
    files.set(name, { type, path: full });
  }
  return files;
}

/**
 * Reads the part of a path after `/static/`. Returns `{ name, pinned }`, the
 * file's name below public/ and whether the path carried the running version,
 * or null for a path that names no file. The version is compared as it is
 * written in a URL, with nothing decoded.
 */
export function resolveStatic(files, version, rest, generated) {
  const prefix = `${encodeURIComponent(version)}/`;
  const pinned = rest.startsWith(prefix);
  const name = pinned ? rest.slice(prefix.length) : rest;
  return files.has(name) || generated(name) ? { name, pinned } : null;
}

/** The Cache-Control of a static answer. */
export function cacheFor({ pinned, type }) {
  if (pinned) return 'public, max-age=31536000, immutable';
  // A script a page script imports comes without the version and is asked
  // for again each time, so a stale one never sits beside a new page script.
  return type === 'text/javascript' ? 'no-cache' : 'max-age=300';
}
