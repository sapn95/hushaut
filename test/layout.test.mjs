import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');

/** Every file under `dir` that is text we wrote, relative to the repo. */
function sources(dir) {
  const out = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(path));
    else if (/\.(mjs|js)$/.test(entry.name)) out.push(path);
  }
  return out;
}

test('only src/store/db.mjs imports node:sqlite', () => {
  const found = ['src', 'bin', 'public', 'scripts'].flatMap(sources).filter(file => /node:sqlite|DatabaseSync/.test(readFileSync(join(ROOT, file), 'utf8')));
  assert.deepEqual(found, [join('src', 'store', 'db.mjs')]);
});

test('the runtime has no dependency, and package.json names the command, the engine and the scripts', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['@eslint/js', 'c8', 'eslint']);
  assert.equal(pkg.name, 'hushaut');
  // A release moves the number; what stays is its shape, which the release
  // workflow compares with the tag.
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.engines.node, '>=22.13');
  assert.equal(pkg.type, 'module');
  assert.deepEqual(Object.keys(pkg.scripts).sort(), ['coverage', 'gate', 'hygiene', 'lint', 'test', 'web']);
  assert.equal(statSync(join(ROOT, pkg.bin.hushaut)).mode & 0o111, 0o111, 'the entry point is executable');
});

test('the lockfile resolves from the public registry only', () => {
  const lock = readFileSync(join(ROOT, 'package-lock.json'), 'utf8');
  const urls = [...lock.matchAll(/"resolved":\s*"([^"]+)"/g)].map(m => m[1]);
  assert.ok(urls.length > 10);
  for (const url of urls) assert.ok(url.startsWith('https://registry.npmjs.org/'), url);
  assert.equal(readFileSync(join(ROOT, '.npmrc'), 'utf8').trim(), 'registry=https://registry.npmjs.org/');
});

test('no prose of ours carries an en dash or an em dash', () => {
  const files = [...sources('src'), ...sources('public'), 'README.md', 'AGENTS.md', ...readdirSync(join(ROOT, 'docs', 'adr')).map(f => join('docs', 'adr', f))];
  for (const file of files) assert.doesNotMatch(readFileSync(join(ROOT, file), 'utf8'), /[\u2013\u2014]/, file);
});
