#!/usr/bin/env node
// hushaut: `hushaut web` serves the app and the internal port.
import { readFileSync } from 'node:fs';
import { ConfigError, LOOPBACK, loadConfig } from '../src/config.mjs';
import { log } from '../src/log.mjs';
import { openDatabase } from '../src/store/db.mjs';
import { createMembers } from '../src/store/members.mjs';
import { createAccessVerifier } from '../src/web/auth.mjs';
import { startServer } from '../src/web/server.mjs';
import { startInternalServer } from '../src/web/internal.mjs';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const USAGE = `hushaut ${version}

  hushaut web    serve the app, and the internal port for /version and /dump
`;

/** `hushaut web`: the public server, the internal server, the database. */
async function web() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(err.message);
    process.exit(2);
  }

  // Whatever fails from here on (a data directory that cannot be written, a
  // port in use, a database from a newer program) ends the start with one line
  // that names the cause, not a stack trace. What was opened before is closed.
  let db;
  let server;
  let internal = null;
  try {
    db = openDatabase(config.dataDir);
    const verify = config.authMode === 'none' ? null : createAccessVerifier({
      teamDomain: config.teamDomain,
      audience: config.audience,
      allowedEmails: config.allowedEmails,
    });
    server = await startServer({
      verify,
      stores: { members: createMembers(db) },
      allowedOrigin: config.publicOrigin,
      version,
      timeZone: config.timeZone,
      log,
    }, { port: config.port, host: config.host });
    internal = config.internalPort
      ? await startInternalServer({ db, version, commit: config.commit, dumpToken: config.dumpToken, log }, { port: config.internalPort, host: config.host })
      : null;
  } catch (err) {
    console.error(`hushaut: ${String(err.message).split('\n')[0]}`);
    server?.close();
    server?.closeAllConnections();
    db?.close();
    process.exit(1);
  }

  const where = s => `${s.address().address}:${s.address().port}`;
  log(`hushaut ${version} listening on ${where(server)}, internal ${internal ? where(internal) : 'off'}, auth ${config.authMode}`);
  if (internal) log(config.dumpToken ? 'internal: /dump asks for the token in DUMP_TOKEN' : 'internal: there is no /dump, because DUMP_TOKEN is not set or empty');
  if (config.authMode === 'none') log(`auth none: every request is ${config.allowedEmails[0]}; for a laptop only`);
  if (config.authMode === 'none' && !LOOPBACK.has(config.host)) log('INSECURE_NO_SIGN_IN is set: anybody who can reach this port is signed in');

  // On SIGTERM the servers stop taking requests, then the database is closed,
  // which folds the write-ahead log back into the file. Five seconds is all a
  // slow client gets.
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    const servers = [server, internal].filter(Boolean);
    const timer = setTimeout(() => { db.close(); process.exit(0); }, 5000);
    timer.unref();
    Promise.all(servers.map(s => new Promise(resolve => {
      s.close(resolve);
      s.closeIdleConnections();
    }))).then(() => {
      db.close();
      process.exit(0);
    });
  };
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop);
}

const [command] = process.argv.slice(2);
if (command === 'web') await web();
else {
  console.log(USAGE);
  process.exit(command === '--help' || command === undefined ? 0 : 2);
}
