// The example backup job, as far as a laptop can run it: the shell script of
// its init container fetch, taken out of the manifest and run with the real
// curl against the real internal server. The image, the secret and the
// network policy are a cluster's business. CI runs the same script in the
// image the manifest pins (ci.yml, the image job).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { startInternalServer } from '../src/web/internal.mjs';

const EXAMPLE = join(import.meta.dirname, '..', 'deploy', 'kubernetes', 'example');
const JOB = readFileSync(join(EXAMPLE, 'cronjob-dump.yaml'), 'utf8');
const DEPLOYMENT = readFileSync(join(EXAMPLE, 'deployment.yaml'), 'utf8');

/** Where the script fetches from and writes to in the cluster. A test puts its own in. */
const URL_IN_CLUSTER = 'http://hushaut:8081/dump';
const FILE_IN_CLUSTER = '/work/hushaut.db';

/** Made up, and long enough for the configuration to take it. */
const TOKEN = 'job-test-dump-token-'.repeat(2);

const NO_CURL = spawnSync('curl', ['--version']).status !== 0 && 'curl is not installed, so the script of the example job is not run';

/**
 * One container of the job, read from the manifest: the words of its command
 * before the script, and the script, which is the block scalar after `- |`
 * without the manifest's indentation.
 */
function containerOf(name) {
  const lines = JOB.split('\n');
  const start = lines.findIndex(line => line.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `the job has a container named ${name}`);
  const command = lines.findIndex((line, i) => i > start && line.trim() === 'command:');
  const bar = lines.findIndex((line, i) => i > command && line.trim() === '- |');
  assert.ok(command > start && bar > command, 'its command ends in a block scalar');
  const words = lines.slice(command + 1, bar).map(line => line.trim().replace(/^- /, ''));
  const indent = lines[bar].indexOf('-') + 2;
  const body = [];
  for (const line of lines.slice(bar + 1)) {
    if (line.trim() && line.length - line.trimStart().length < indent) break;
    body.push(line.slice(indent));
  }
  return { words, script: body.join('\n') };
}

/**
 * Runs the fetch container's command against `url`, writing to `file`.
 * `sleep` only says how long it would have slept, so five attempts take a
 * moment and the waits can be read. Resolves with the exit code and both
 * outputs.
 */
function runFetch({ url, file, token }) {
  const { words, script } = containerOf('fetch');
  // The image has a busybox sh and no bash, and -e ends the script when a command fails.
  assert.deepEqual(words, ['sh', '-ec']);
  assert.equal(script.split(URL_IN_CLUSTER).length - 1, 1, 'the script names the URL once');
  assert.equal(script.split(FILE_IN_CLUSTER).length - 1, 2, 'the script names the file twice: where curl writes and where the header is read');
  const local = `sleep() { echo "sleep $1" >&2; }\n${script.replaceAll(URL_IN_CLUSTER, url).replaceAll(FILE_IN_CLUSTER, file)}`;
  return new Promise((resolve, reject) => {
    const env = { PATH: process.env.PATH, ...(token === undefined ? {} : { DUMP_TOKEN: token }) };
    const child = spawn(words[0], [...words.slice(1), local], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the script did not end within 30 s')); }, 30_000);
    let out = '';
    let err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

/** The internal server with a database, and a directory for what the script downloads. */
async function withApp(body, { dumpToken = TOKEN } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hushaut-job-'));
  const db = openDatabase(join(root, 'data'));
  const lines = [];
  const server = await startInternalServer({ db, version: '9.9.9', commit: 'abc1234', dumpToken, log: line => lines.push(line), tmpDir: root }, { port: 0, host: '127.0.0.1' });
  try {
    await body({ url: `http://127.0.0.1:${server.address().port}/dump`, file: join(root, 'fetched.db'), lines });
  } finally {
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** A server that gives one scripted answer per request and notes what each request carried. */
async function withAnswers(answers, body) {
  const root = mkdtempSync(join(tmpdir(), 'hushaut-job-'));
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ path: req.url, authorization: req.headers.authorization });
    const [status, content] = answers[Math.min(seen.length, answers.length) - 1];
    res.writeHead(status, { 'content-type': 'application/octet-stream' });
    res.end(content);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await body({ url: `http://127.0.0.1:${server.address().port}/dump`, file: join(root, 'fetched.db'), seen });
  } finally {
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    rmSync(root, { recursive: true, force: true });
  }
}

test('the job gets a dump from the app with the token, and says nothing', { skip: NO_CURL }, () => withApp(async ({ url, file, lines }) => {
  const run = await runFetch({ url, file, token: TOKEN });
  assert.deepEqual(run, { code: 0, out: '', err: '' });
  assert.equal(readFileSync(file).subarray(0, 15).toString('latin1'), 'SQLite format 3');
  assert.equal(lines.filter(line => line.startsWith('dump refused')).length, 0);
}));

test('a wrong token or none ends the job at once, with a line that says what to look at', { skip: NO_CURL }, () => withApp(async ({ url, file, lines }) => {
  for (const token of [`${TOKEN}x`, '', undefined]) {
    lines.length = 0;
    const run = await runFetch({ url, file, token });
    assert.deepEqual(run, { code: 1, out: '', err: 'the app refused the token: the job and the app must read the same secret\n' }, String(token));
    assert.deepEqual(lines, ['dump refused: no valid token'], 'one try, not five');
  }
}));

test('an app without DUMP_TOKEN ends the job at once as well, and the line names the setting', { skip: NO_CURL }, () => withApp(async ({ url, file }) => {
  const run = await runFetch({ url, file, token: TOKEN });
  assert.deepEqual(run, { code: 1, out: '', err: 'the app has no /dump: DUMP_TOKEN is not set or empty there\n' });
}, { dumpToken: null }));

test('a dump that is already running is waited for: the next attempt gets the file', { skip: NO_CURL }, () => withAnswers([[409, 'a dump is already running'], [200, 'SQLite format 3\0and the rest']], async ({ url, file, seen }) => {
  const run = await runFetch({ url, file, token: TOKEN });
  assert.deepEqual(run, { code: 0, out: '', err: 'attempt 1: HTTP 409\nsleep 10\n' });
  assert.deepEqual(seen, [{ path: '/dump', authorization: `Bearer ${TOKEN}` }, { path: '/dump', authorization: `Bearer ${TOKEN}` }]);
}));

test('an answer that is no SQLite file is never passed on: five attempts with longer and longer waits, then the job fails', { skip: NO_CURL }, () => withAnswers([[200, '<html>a proxy in the way</html>']], async ({ url, file, seen }) => {
  const run = await runFetch({ url, file, token: TOKEN });
  assert.equal(run.code, 1);
  // No wait after the last attempt: the job is over then.
  assert.equal(run.err, [
    'attempt 1: the answer is not an SQLite file', 'sleep 10',
    'attempt 2: the answer is not an SQLite file', 'sleep 20',
    'attempt 3: the answer is not an SQLite file', 'sleep 30',
    'attempt 4: the answer is not an SQLite file', 'sleep 40',
    'attempt 5: the answer is not an SQLite file', '',
  ].join('\n'));
  assert.equal(seen.length, 5);
}));

test('an app that is not there is tried five times, curl says why, and the token is in no output', { skip: NO_CURL }, async () => {
  // A port that was free a moment ago: nothing listens there.
  const port = await new Promise(resolve => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
  });
  const root = mkdtempSync(join(tmpdir(), 'hushaut-job-'));
  try {
    const run = await runFetch({ url: `http://127.0.0.1:${port}/dump`, file: join(root, 'fetched.db'), token: TOKEN });
    assert.equal(run.code, 1);
    assert.equal(run.out, '');
    const lines = run.err.split('\n');
    assert.deepEqual(lines.filter(line => line.startsWith('attempt ')), [1, 2, 3, 4, 5].map(n => `attempt ${n}: HTTP 000`));
    // -S: curl's own reason is in the log, once per attempt. 7 is "could not connect".
    assert.equal(lines.filter(line => line.startsWith('curl: (7) ')).length, 5, run.err);
    assert.ok(!run.err.includes(TOKEN));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('curl gives up on an app that hangs, well inside the time the job has', () => {
  const { script } = containerOf('fetch');
  const limit = /^ +curl -sS --max-time (\d+) /m.exec(script);
  assert.ok(limit, 'curl is called with --max-time');
  const deadline = /\n {6}activeDeadlineSeconds: (\d+)\n/.exec(JOB);
  assert.ok(deadline, 'the job has a deadline');
  // Five attempts and the waits between them (10 + 20 + 30 + 40 s) have to fit.
  assert.ok(5 * Number(limit[1]) + 100 <= Number(deadline[1]), `5 x ${limit[1]} s + 100 s is more than ${deadline[1]} s`);
});

test('the token is on no command line, and only the container that fetches has it', () => {
  const { script } = containerOf('fetch');
  const lines = script.split('\n');
  const uses = lines.filter(line => /\$\{?DUMP_TOKEN/.test(line));
  assert.deepEqual(uses, ['header = "Authorization: Bearer ${DUMP_TOKEN}"'], 'expanded once, in a line of its own');
  const at = lines.indexOf(uses[0]);
  assert.match(lines[at - 1], /^ +curl .* -K - \S+ <<EOF$/, 'the line before it starts a here-document that curl reads as its configuration');
  assert.equal(lines[at + 1], 'EOF', 'and the line after it ends the here-document');
  assert.doesNotMatch(script, /set -x|xtrace/, 'tracing would print the expanded line');
  const upload = JOB.slice(JOB.indexOf('- name: upload'));
  assert.doesNotMatch(upload, /DUMP_TOKEN|hushaut-dump-token/, 'the container with the bucket keys does not get the token');
  const fetch = JOB.slice(JOB.indexOf('- name: fetch'), JOB.indexOf('- name: upload'));
  assert.doesNotMatch(fetch, /hushaut-dump\n|access-key/, 'and the container with the token does not get the bucket keys');
});

test('the app and the job read the token from the same secret and key, and neither may start without it', () => {
  const reference = /- name: DUMP_TOKEN\n\s+valueFrom:\n\s+secretKeyRef:\n\s+name: (\S+)\n\s+key: (\S+)\n/;
  const inApp = reference.exec(DEPLOYMENT);
  const inJob = reference.exec(JOB);
  assert.ok(inApp && inJob, 'both name a secret for DUMP_TOKEN');
  assert.deepEqual(inApp.slice(1), ['hushaut-dump-token', 'token']);
  assert.deepEqual(inJob.slice(1), inApp.slice(1));
  // With an optional reference a missing secret would start an app without
  // /dump and a job without a token, and the first sign would be a failed job.
  assert.doesNotMatch(DEPLOYMENT, /optional:/);
  assert.doesNotMatch(JOB, /optional:/);
});
