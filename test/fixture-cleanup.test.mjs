// withApp must release what it opened when the server cannot start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withApp } from './fixtures/app.mjs';

const listeners = () => process.getActiveResourcesInfo().filter(name => name === 'TCPServerWrap').length;

test('withApp rejects when its port is taken, and leaves no listener and no temporary directory', async () => {
  // os.tmpdir() reads TMPDIR on each call, so the fixture's directory is made in one that only this test looks at.
  const scratch = mkdtempSync(join(tmpdir(), 'hushaut-cleanup-'));
  const outer = process.env.TMPDIR;
  process.env.TMPDIR = scratch;
  const taken = createServer();
  await new Promise(resolve => taken.listen(0, '127.0.0.1', resolve));
  try {
    const before = listeners();
    let ran = false;
    await assert.rejects(withApp(async () => { ran = true; }, { port: taken.address().port }), { code: 'EADDRINUSE' });
    assert.equal(ran, false);
    // A handle that was closed leaves the list a moment later, so wait for it a little. A leaked one never goes.
    for (let i = 0; i < 20 && listeners() !== before; i += 1) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(listeners(), before, 'the certificate server is closed');
    assert.deepEqual(readdirSync(scratch), [], 'the temporary directory is gone');
  } finally {
    if (outer === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = outer;
    await new Promise(resolve => taken.close(resolve));
    rmSync(scratch, { recursive: true, force: true });
  }
});
