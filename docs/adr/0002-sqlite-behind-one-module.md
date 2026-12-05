# 2. SQLite through node:sqlite behind one module

## Context

The data is small and has one writer. A database server would be more to run
than the app itself. Node 22.13 ships `node:sqlite`, which needs no native
package.

## Decision

Data lives in one SQLite file in `DATA_DIR`, in WAL mode. Only
`src/store/db.mjs` imports `node:sqlite`. Everything else uses its small
interface: `get`, `all`, `run`, `transaction`, `vacuumInto`. Migrations are
numbered and run in transactions, with `PRAGMA user_version` as the counter.
A database that is newer than the program is refused.

## Consequences

- Backup is a consistent copy made with `VACUUM INTO`, served by the internal
  server. Nobody copies the live file.
- There must be exactly one pod writing. The example uses one replica and the
  Recreate strategy.
- `node:sqlite` still prints an experimental warning. The Dockerfile
  entrypoint and the npm scripts pass `--disable-warning=ExperimentalWarning`
  to silence that one warning. Running `node bin/hushaut.mjs web` by hand
  prints it.
- Moving to another store later touches one module.
