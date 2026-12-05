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

test('the example runs the version in package.json', () => {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const tag = version.replaceAll('.', '\\.');
  const example = join(ROOT, 'deploy', 'kubernetes', 'example');
  // An example one release behind looks the same and is not: 0.1.0 does not
  // know DUMP_TOKEN and gives /dump to anybody who reaches the port.
  assert.match(readFileSync(join(example, 'deployment.yaml'), 'utf8'), new RegExp(`\\n {10}image: ghcr\\.io/sapn95/hushaut:${tag}\\n`));
  assert.match(readFileSync(join(example, 'kustomization.yaml'), 'utf8'), new RegExp(`\\n {2}- name: ghcr\\.io/sapn95/hushaut\\n {4}newTag: ${tag}\\n`));
});

test('the lockfile resolves from the public registry only', () => {
  const lock = readFileSync(join(ROOT, 'package-lock.json'), 'utf8');
  const urls = [...lock.matchAll(/"resolved":\s*"([^"]+)"/g)].map(m => m[1]);
  assert.ok(urls.length > 10);
  for (const url of urls) assert.ok(url.startsWith('https://registry.npmjs.org/'), url);
  assert.equal(readFileSync(join(ROOT, '.npmrc'), 'utf8').trim(), 'registry=https://registry.npmjs.org/');
});

test('the restore recipe waits until the app\'s pod is gone, by the label the example Deployment gives it', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const scale = readme.indexOf('scale deployment/hushaut --replicas=0');
  const wait = readme.indexOf('wait --for=delete pod -l app.kubernetes.io/name=hushaut ');
  const restore = readme.indexOf('name: hushaut-restore');
  assert.ok(scale > 0, 'the recipe scales the Deployment to 0');
  assert.ok(scale < wait && wait < restore, 'then it waits, and only then comes the pod that opens the claim');
  // Two blocks, so that pasting the first one cannot run on into the restore after a failed wait.
  assert.ok(readme.slice(wait, restore).includes('\n```\n'), 'the wait ends a block of its own');
  // A wait for a label no pod carries returns at once and protects nothing.
  const deployment = readFileSync(join(ROOT, 'deploy', 'kubernetes', 'example', 'deployment.yaml'), 'utf8');
  assert.ok(deployment.includes('\n  template:\n    metadata:\n      labels:\n        app.kubernetes.io/name: hushaut\n'), 'the pod template carries the label');
  const job = readFileSync(join(ROOT, 'deploy', 'kubernetes', 'example', 'cronjob-dump.yaml'), 'utf8');
  assert.doesNotMatch(job, /app\.kubernetes\.io\/name: hushaut\n/, 'the backup job has a label of its own, so a finished job pod does not hold the wait up');
});

test('no prose of ours carries an en dash or an em dash', () => {
  const files = [...sources('src'), ...sources('public'), 'README.md', 'AGENTS.md', ...readdirSync(join(ROOT, 'docs', 'adr')).map(f => join('docs', 'adr', f))];
  for (const file of files) assert.doesNotMatch(readFileSync(join(ROOT, file), 'utf8'), /[\u2013\u2014]/, file);
});
