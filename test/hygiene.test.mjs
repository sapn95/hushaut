import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'hygiene.mjs');
// Addresses that must fail end in .corp, a name ICANN keeps out of the root, so
// no fixture here can ever be a real address. Built from parts: this file is scanned by the very script it tests.
const at = (local, domain) => [local, domain].join('@');
// The script reads what git tracks, so without git there is nothing to test.
const HAS_GIT = spawnSync('git', ['--version']).status === 0;
const NO_GIT = 'git is not installed, and the hygiene script reads what git tracks; install git to run these tests';
const test = (name, fn) => nodeTest(name, { skip: HAS_GIT ? false : NO_GIT }, fn);
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

/**
 * Makes a throwaway repository holding `files` (path to text), staged, runs
 * the hygiene script in it and passes `{ code, out }` to `check`. `commit`
 * is the author address of a commit to make first, if any.
 */
function inRepo(files, check, { commit, denyList, stage = true, afterStage, defaultDenyList = false, homeSuffix = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-hygiene-'));
  let denyDir;
  try {
    const git = (...args) => execFileSync('git', args, { cwd: dir, env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q');
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    if (stage) git('add', '.');
    if (commit) {
      execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'x'], {
        cwd: dir,
        env: { ...process.env, ...GIT_ENV, GIT_AUTHOR_NAME: 'x', GIT_COMMITTER_NAME: 'x', GIT_AUTHOR_EMAIL: commit, GIT_COMMITTER_EMAIL: commit },
      });
    }
    afterStage?.(dir);
    // The deny list file is outside the repository, in a directory of its
    // own that is removed whatever happens.
    if (denyList) {
      denyDir = mkdtempSync(join(tmpdir(), 'hushaut-deny-'));
      writeFileSync(join(denyDir, 'denylist.txt'), denyList);
    }
    const env = { ...process.env, ...GIT_ENV, HYGIENE_DENY_LIST: denyDir ? join(denyDir, 'denylist.txt') : join(dir, 'no-such-file') };
    // The list's default place, in a home directory that has none: the
    // repository itself stands in for the home.
    if (defaultDenyList) {
      delete env.HYGIENE_DENY_LIST;
      env.HOME = dir + homeSuffix;
      env.USERPROFILE = dir + homeSuffix;
    }
    const run = spawnSync('node', [SCRIPT], { cwd: dir, env, encoding: 'utf8' });
    check({ code: run.status, out: run.stdout, dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (denyDir) rmSync(denyDir, { recursive: true, force: true });
  }
}

test('clean files pass, with reserved addresses and the forge\'s own noreply identity', () => {
  inRepo({ 'README.md': `Mail ${at('luca', 'example.com')} or ${at('mara', 'example.org')}, ${at('x', 'users.noreply.github.com')}.\n`, 'src/a.mjs': 'export const a = 1;\n' }, ({ code, out }) => {
    assert.equal(code, 0, out);
    assert.match(out, /ok {4}2 tracked files clean/);
  }, { commit: at('sapn95', 'users.noreply.github.com') });
});

test('an address that identifies somebody fails, and the report never prints it', () => {
  inRepo({ 'doc.md': `Write to ${at('some.person', 'acme.corp')} please.\n` }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.match(out, /FAIL {2}doc\.md \(index, working tree\): email address at @acme\.corp/);
    assert.ok(!out.includes('some.person'));
  });
});

test('every reserved name is accepted in an address, and a look-alike is not', () => {
  const ok = ['example.com', 'example.org', 'example.net', 'mail.example.com', 'host.example', 'x.invalid', 'x.test', 'x.localhost'];
  inRepo({ 'doc.md': `${ok.map(d => at('luca', d)).join('\n')}\n` }, ({ code, out }) => assert.equal(code, 0, out));
  inRepo({ 'doc.md': `${at('luca', 'example.corp')}\n${at('luca', 'example.com.corp')}\n` }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.equal(out.match(/email address/g).length, 2);
  });
});

test('a real address wearing an allowed domain as a suffix still fails', () => {
  inRepo({ 'doc.md': `${at(`${at('person', 'acme.corp')}`, 'example.com')}\n`, 'b.md': `${at('x', 'example.net.corp')}\n` }, ({ code, out }) => {
    assert.equal(code, 1);
    // Each file on its own: one of them passing must not hide behind the other.
    assert.match(out, /FAIL {2}doc\.md \(index, working tree\): email address at @acme\.corp/);
    assert.match(out, /FAIL {2}b\.md \(index, working tree\): email address at @example\.net\.corp/);
  });
});

test('a lockfile that resolves from another registry fails', () => {
  const lock = JSON.stringify({ packages: { 'node_modules/x': { resolved: 'https://registry.example.net/x/-/x-1.0.0.tgz' } } }, null, 2);
  inRepo({ 'package-lock.json': lock }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.match(out, /lockfile resolves from a registry other than npmjs\.org/);
  });
  const fine = JSON.stringify({ packages: { 'node_modules/x': { resolved: 'https://registry.npmjs.org/x/-/x-1.0.0.tgz' } } }, null, 2);
  inRepo({ 'package-lock.json': fine }, ({ code }) => assert.equal(code, 0));
});

test('a tracked image or document fails, a tracked state or environment file fails, an example one does not', () => {
  inRepo({ 'shot.png': 'not really a png', 'scan.pdf': 'x', 'photo.JPG': 'x' }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.equal(out.match(/a tracked document or screenshot/g).length, 3);
  });
  inRepo({ '.env': 'A=1\n', '.env.production': 'A=1\n', 'sub/state.json': '{}', 'token-cache.json': '{}' }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.equal(out.match(/session\/credential file is tracked/g).length, 4);
  });
  inRepo({ '.env.example': 'A=\n' }, ({ code }) => assert.equal(code, 0));
});

test('secrets and personal data fail by category and place, and the match itself is not printed', () => {
  const key = `AKIA${'B'.repeat(16)}`;
  inRepo({
    'a.txt': `x\ny\nkey = ${key}\n`,
    'b.txt': `-----BEGIN ${'RSA '}PRIVATE KEY-----\n`,
    'c.txt': `IBAN ${'CH'}93 0076 2011 6238 5295 7\n`,
    'd.txt': `Call ${'+41'} 79 123 45 67\n`,
    'e.txt': `Lives at ${'Bahnhof'}strasse 12\n`,
    'f.txt': `see ${['', 'Users', 'someone', 'work', ''].join('/')}file\n`,
  }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.match(out, /a\.txt \(index, working tree\):3: AWS access key \(20 chars\)/);
    assert.match(out, /b\.txt.*private key/);
    assert.match(out, /c\.txt.*looks like an IBAN/);
    assert.match(out, /d\.txt.*Swiss phone number/);
    assert.match(out, /e\.txt.*street address/);
    assert.match(out, /f\.txt.*local home path/);
    assert.ok(!out.includes(key));
  });
});

test('the published sample accounts are allowed in tests only', () => {
  const sample = `CH44${'3199'}9123000889012`;
  inRepo({ 'test/qr.test.mjs': `${sample}\n` }, ({ code }) => assert.equal(code, 0));
  inRepo({ 'README.md': `${sample}\n` }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.match(out, /IBAN/);
  });
});

test('a secret that was staged and then removed from the working tree is still found, and an untracked file is not scanned', () => {
  const key = `AKIA${'C'.repeat(16)}`;
  inRepo({ 'a.txt': `${key}\n` }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.match(out, /a\.txt \(index\)/);
  }, { afterStage: dir => writeFileSync(join(dir, 'a.txt'), 'clean now\n') });
  inRepo({ 'a.txt': `${key}\n` }, ({ code, out }) => {
    assert.equal(code, 0);
    assert.match(out, /0 tracked files clean/);
  }, { stage: false });
});

test('a staged copy that cannot be read fails, even when the copy on disk is clean', () => {
  inRepo({ 'a.txt': 'nothing to see\n', 'b.txt': 'nor here\n' }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.match(out, /FAIL {2}a\.txt: the staged copy could not be read, it was not scanned/);
    assert.doesNotMatch(out, /b\.txt/, 'the file whose staged copy is there is clean');
    assert.match(out, /\n1 problem\(s\)\n$/);
  }, {
    // The object the index names goes missing, as in a damaged checkout.
    afterStage: dir => {
      const [, sha] = execFileSync('git', ['ls-files', '-s', 'a.txt'], { cwd: dir, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' }).split(/\s+/);
      rmSync(join(dir, '.git', 'objects', sha.slice(0, 2), sha.slice(2)));
    },
  });
});

test('the note about a missing deny list shows the home directory as ~, not by its path', () => {
  // HOME is also written with a slash at its end.
  for (const homeSuffix of ['', '/']) {
    inRepo({ 'a.txt': 'nothing\n' }, ({ code, out, dir }) => {
      assert.equal(code, 0, out);
      assert.match(out, /^note {2}no deny list at ~[/\\]\.config[/\\]mcp-hygiene[/\\]denylist\.txt, name check skipped$/m);
      assert.ok(!out.includes(dir), 'the home directory is not printed');
    }, { defaultDenyList: true, homeSuffix });
  }
});

test('a commit under a personal address fails, one under the noreply address does not', () => {
  inRepo({ 'a.txt': 'x\n' }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.match(out, /FAIL {2}commit identity is not anonymous \(@acme\.corp\)/);
    assert.ok(!out.includes('some.person'));
  }, { commit: at('some.person', 'acme.corp') });
  inRepo({ 'a.txt': 'x\n' }, ({ code }) => assert.equal(code, 0), { commit: at('1234+sapn95', 'users.noreply.github.com') });
});

test('a name on the deny list fails in any case or Unicode form, and is not printed', () => {
  inRepo({ 'a.txt': 'Hello Jürgen Beispiel\n' }, ({ code, out }) => {
    assert.equal(code, 1);
    assert.match(out, /a\.txt.*deny list term \(\d+ chars\)/);
    assert.ok(!/rgen/.test(out));
  }, { denyList: '# comment\n\nJürgen beispiel\n' });
  inRepo({ 'a.txt': 'nothing\n' }, ({ code, out }) => {
    assert.equal(code, 0);
    assert.match(out, /note {2}no deny list/);
  });
});
