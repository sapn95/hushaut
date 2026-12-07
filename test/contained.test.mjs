import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contained } from '../src/contained.mjs';

test('a failing job is counted and logged by its class, and the next run still happens', () => {
  const lines = [];
  let runs = 0;
  const job = contained(() => {
    runs += 1;
    if (runs < 3) throw new TypeError('Example_secret_path /data/hushaut.db');
  }, line => lines.push(line), 'repeating');
  assert.doesNotThrow(job);
  assert.doesNotThrow(job);
  job();
  assert.deepEqual(lines, ['repeating: failed (TypeError), 1 failures since start', 'repeating: failed (TypeError), 2 failures since start']);
  assert.equal(runs, 3);
  const odd = contained(() => { throw null; }, line => lines.push(line), 'x');
  odd();
  assert.equal(lines.at(-1), 'x: failed (Error), 1 failures since start');
});
