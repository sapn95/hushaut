// The package: no dependency, nothing imported from the app, and not in the image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const pkg = JSON.parse(read('mcp/package.json'));

test('package.json: private, named hushaut-mcp, a bin that exists, no dependency of any kind', () => {
  assert.equal(pkg.name, 'hushaut-mcp');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.ok(existsSync(new URL(`mcp/${pkg.bin['hushaut-mcp']}`, root)));
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'scripts']) assert.equal(key in pkg, false, key);
  assert.equal(existsSync(new URL('mcp/node_modules', root)), false);
  assert.equal(existsSync(new URL('mcp/package-lock.json', root)), false);
});

test('the source imports only Node\'s own modules and its own files', () => {
  const dir = new URL('mcp/src/', root);
  for (const name of [...readdirSync(fileURLToPath(dir)), '../bin/hushaut-mcp.mjs']) {
    const source = readFileSync(new URL(name, dir), 'utf8');
    for (const m of source.matchAll(/(?:from|import\()\s*'([^']+)'/g)) {
      assert.match(m[1], /^(node:[a-z:_/]+|\.\/[a-z-]+\.mjs|\.\.\/src\/[a-z-]+\.mjs|\.\.\/package\.json)$/, `${name} imports ${m[1]}`);
    }
    // Standard output is for protocol messages: only the command writes to it, and only through `send`.
    assert.doesNotMatch(source, /console\.(log|info|debug)/, name);
    if (name !== '../bin/hushaut-mcp.mjs') assert.doesNotMatch(source, /process\.stdout/, name);
  }
});

test('the image does not ship mcp/: the Dockerfile copies by name and the build context leaves it out', () => {
  const docker = read('Dockerfile');
  const copies = docker.split('\n').filter(line => /^\s*(COPY|ADD)\b/.test(line));
  assert.ok(copies.length > 0);
  assert.deepEqual(copies.filter(line => /\bmcp\b/.test(line) || /COPY\s+(--\S+\s+)*\.\s/.test(line)), []);
  assert.match(read('.dockerignore'), /^mcp$/m);
});

test('the README names every setting the code reads, and no other', () => {
  const config = read('mcp/src/config.mjs');
  const read_ = [...new Set([...config.matchAll(/HUSHAUT_[A-Z_]+/g)].map(m => m[0]))].sort();
  const doc = read('mcp/README.md');
  for (const name of read_) assert.ok(doc.includes(`\`${name}\``), name);
  const documented = [...new Set([...doc.matchAll(/`(HUSHAUT_[A-Z_]+)`/g)].map(m => m[1]))].sort();
  assert.deepEqual(documented, read_);
});
