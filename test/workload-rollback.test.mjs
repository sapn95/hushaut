// The column `via` is added beside the numbered migrations, so that the
// version before this one still opens the file after a rollback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/store/db.mjs';
import { MIGRATIONS } from '../src/store/migrations.mjs';

test('via is added once, old rows stay, user_version does not move, and an insert that does not know it works', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-via-'));
  try {
    for (let start = 0; start < 2; start += 1) {
      const db = openDatabase(dir);
      assert.equal(db.version(), MIGRATIONS.at(-1).version);
      assert.equal(db.all('PRAGMA table_info(op)').filter(c => c.name === 'via').length, 1);
      if (start === 0) db.run("INSERT INTO household (name, start_month, open_month, created_at) VALUES ('Example_Home', '2026-12', '2026-12', 'x')");
      // The statement of 0.20.0.
      db.run("INSERT INTO op (household_id, at, member_id, entity, entity_id, action, before, after) VALUES (1, 'x', NULL, 'list', 1, 'create', NULL, NULL)");
      assert.equal(db.get('SELECT COUNT(*) AS n FROM op WHERE via IS NULL').n, start + 1);
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
