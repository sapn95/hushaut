// The environment: addresses that may be reached, the command line rule, and
// the messages that never repeat a value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig, splitCommand } from '../src/config.mjs';

const load = env => loadConfig({ HUSHAUT_URL: 'https://hushaut.example.com', ...env });
const refused = env => assert.throws(() => load(env), ConfigError);

test('HUSHAUT_URL: https, or http for this machine only; a bare address without credentials', () => {
  assert.equal(load({}).origin, 'https://hushaut.example.com');
  assert.equal(load({ HUSHAUT_URL: 'https://hushaut.example.com/' }).origin, 'https://hushaut.example.com');
  for (const local of ['http://localhost:8080', 'http://127.0.0.1:3000', 'http://[::1]:3000']) assert.equal(loadConfig({ HUSHAUT_URL: local }).origin, new URL(local).origin);
  for (const bad of ['', 'hushaut.example.com', 'http://hushaut.example.com', 'http://127.0.0.1.example.com', 'ftp://hushaut.example.com', 'https://user:pw@hushaut.example.com', 'https://hushaut.example.com/app', 'https://hushaut.example.com/?a=1', 'https://hushaut.example.com/#x']) {
    assert.throws(() => loadConfig({ HUSHAUT_URL: bad }), ConfigError, bad);
  }
  assert.throws(() => loadConfig({}), /HUSHAUT_URL must be set/);
});

test('an error message names the setting and never repeats its value', () => {
  const secret = 'https://user:pw-Example-9@hushaut.example.com';
  assert.throws(() => loadConfig({ HUSHAUT_URL: secret }), err => !err.message.includes('pw-Example-9') && /HUSHAUT_URL/.test(err.message));
  assert.throws(() => load({ HUSHAUT_TOKEN_COMMAND: 'tool --secret "unclosed' }), err => !err.message.includes('unclosed') && /HUSHAUT_TOKEN_COMMAND/.test(err.message));
});

test('HUSHAUT_HOUSEHOLD, the header name and the time limits are checked', () => {
  assert.equal(load({}).household, null);
  assert.equal(load({ HUSHAUT_HOUSEHOLD: '12' }).household, 12);
  for (const bad of ['0', '-1', 'a', '1.5', '01', '1'.repeat(16)]) refused({ HUSHAUT_HOUSEHOLD: bad });
  assert.equal(load({}).tokenHeader, 'cf-access-token');
  assert.equal(load({ HUSHAUT_TOKEN_HEADER: 'CF-Access-Jwt-Assertion' }).tokenHeader, 'cf-access-jwt-assertion');
  for (const bad of ['bad header', 'x:y', '-x', 'x\ny']) refused({ HUSHAUT_TOKEN_HEADER: bad });
  assert.deepEqual([load({}).requestTimeoutMs, load({}).tokenTimeoutMs], [15_000, 20_000]);
  assert.equal(load({ HUSHAUT_REQUEST_TIMEOUT_MS: '2000', HUSHAUT_TOKEN_TIMEOUT_MS: '5000' }).tokenTimeoutMs, 5000);
  for (const bad of ['0', '499', '120001', 'x', '1e3']) refused({ HUSHAUT_REQUEST_TIMEOUT_MS: bad });
  assert.equal(load({}).tokenCommand, null);
  assert.deepEqual(load({ HUSHAUT_TOKEN_COMMAND: 'cloudflared access token -app=https://hushaut.example.com' }).tokenCommand, ['cloudflared', 'access', 'token', '-app=https://hushaut.example.com']);
  assert.equal(Object.isFrozen(load({})), true);
});

test('splitCommand: spaces cut, quotes group, a JSON array is taken as it is, nothing else is special', () => {
  assert.deepEqual(splitCommand('a b  c\td'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(splitCommand('  cloudflared access token -app="https://a b.example.com"  '), ['cloudflared', 'access', 'token', '-app=https://a b.example.com']);
  assert.deepEqual(splitCommand("echo 'two words' \"and 'one' more\""), ['echo', 'two words', "and 'one' more"]);
  assert.deepEqual(splitCommand('a "" b'), ['a', '', 'b']);
  // No shell: operators, variables, globs and the tilde are ordinary letters.
  assert.deepEqual(splitCommand('a | b ; $HOME * ~ && c > d \\ e'), ['a', '|', 'b', ';', '$HOME', '*', '~', '&&', 'c', '>', 'd', '\\', 'e']);
  assert.deepEqual(splitCommand('["/opt/my tool/bin", "--flag", ""]'), ['/opt/my tool/bin', '--flag', '']);
  for (const bad of ['', '   ', 'a "b', "a 'b", 'a\0b', '[', '[1]', '["a", 1]', '[]', '[""]', '{"a":1}'.replace('{', '[')]) assert.throws(() => splitCommand(bad), ConfigError, JSON.stringify(bad));
  assert.throws(() => splitCommand(Array.from({ length: 33 }, (_, i) => `a${i}`).join(' ')), ConfigError);
  assert.throws(() => splitCommand('""'), ConfigError, 'the program may not be empty');
});
