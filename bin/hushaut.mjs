#!/usr/bin/env node
// hushaut: `hushaut web` serves the app and the internal port.
import { readFileSync } from 'node:fs';
import { ConfigError, LOOPBACK, loadConfig } from '../src/config.mjs';
import { contained } from '../src/contained.mjs';
import { log } from '../src/log.mjs';
import { openDatabase } from '../src/store/db.mjs';
import { createStores } from '../src/store/index.mjs';
import { createAccessVerifier } from '../src/web/auth.mjs';
import { createWorkloadVerifier } from '../src/web/workload.mjs';
import { createNotifier } from '../src/push/notifier.mjs';
import { generateVapidKeys } from '../src/push/crypto.mjs';
import { createSender } from '../src/push/sender.mjs';
import { createReader } from '../src/receipt/reader.mjs';
import { createSignInPictures } from '../src/web/signin-picture.mjs';
import { startServer } from '../src/web/server.mjs';
import { startInternalServer } from '../src/web/internal.mjs';

/** How often the chore notifications are checked: a Monday 08:00 message is at most this late. */
const PUSH_TICK_MS = 5 * 60 * 1000;

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const USAGE = `hushaut ${version}

  hushaut web    serve the app, and the internal port for /version and /dump
  hushaut vapid  print a new key pair for Web Push (VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY); writes nothing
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
  let problems = 0;
  let catchUpTimer = null;
  let pushTimer = null;
  let push = null;
  try {
    db = openDatabase(config.dataDir);
    // No household is made here: a founder starts one through the app, and
    // a database from 0.2.1 has its household from the migration. The
    // ledger check runs for every household and its problems are summed.
    const stores = createStores(db, { timeZone: config.timeZone });
    for (const id of stores.householdIds()) problems += stores.forHousehold(id).ledger.check().length;
    // What fell due while the app was down is booked now, before the first
    // request, and then every hour. A GET never books. The first run may end
    // the start with its one line; the hourly runs only log a failure.
    const catchUp = () => {
      const done = stores.catchUp(new Date());
      if (done.booked || done.blocked || done.failed) log(`repeating: ${done.booked} booked, ${done.blocked} blocked, ${done.failed} households failed`);
    };
    catchUp();
    // Web Push, when the three VAPID variables are set. The chore notifications are claimed every five minutes, so that Monday 08:00 is heard at about 08:00 and not up to an hour later, whenever the process started; a claim is written once, so the short interval costs one cheap read per household.
    push = config.vapid
      ? { publicKey: config.vapid.publicKey, notifier: createNotifier({ stores, sender: createSender({ vapid: config.vapid, log }), log }) }
      : null;
    const pushTick = () => push?.notifier.tick(new Date());
    catchUp();
    pushTick();
    catchUpTimer = setInterval(contained(catchUp, log, 'repeating'), 60 * 60 * 1000);
    catchUpTimer.unref();
    if (push) {
      pushTimer = setInterval(contained(pushTick, log, 'push'), PUSH_TICK_MS);
      pushTimer.unref();
    }
    const verify = config.authMode === 'none' ? null : createAccessVerifier({
      teamDomain: config.teamDomain,
      audience: config.audience,
    });
    const verifyWorkload = config.workload ? await createWorkloadVerifier(config.workload) : null;
    server = await startServer({
      verify,
      verifyWorkload,
      stores,
      push,
      receiptReader: config.receiptModel ? createReader({ ...config.receiptModel, log }) : null,
      signInPictures: config.signInPicture ? createSignInPictures({ teamDomain: config.teamDomain, log }) : null,
      founders: config.allowedEmails,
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
  // The number only: what is wrong is found by its id, in the database.
  log(problems ? `ledger: ${problems} problems` : 'ledger: ok');
  if (internal) log(config.dumpToken ? 'internal: /dump asks for the token in DUMP_TOKEN' : 'internal: there is no /dump, because DUMP_TOKEN is not set or empty');
  if (push) log('push: on, chore notifications at Monday 08:00 and Thursday 18:00 of the household zone, checked every 5 minutes');
  else if (config.vapidMissing.length) log(`push: off, ${config.vapidMissing.join(', ')} not set`);
  if (config.receiptModel) log('receipt reading: on, receipt photos are sent to the model of RECEIPT_MODEL_URL and nowhere else');
  else if (config.receiptModelMissing.length) log(`receipt reading: off, ${config.receiptModelMissing.join(', ')} not set`);
  if (config.workload) log(`workload tokens: on, ${config.workload.accounts.length} account(s) may read and add`);
  if (config.signInPicture) log('sign-in picture: on, once a day per member, from Google and GitHub only');
  if (config.authMode === 'none') log('auth none: every request is one made-up member; for a laptop only');
  if (config.authMode === 'none' && !LOOPBACK.has(config.host)) log('INSECURE_NO_SIGN_IN is set: anybody who can reach this port is signed in');

  // On SIGTERM the servers stop taking requests, then the database is closed,
  // which folds the write-ahead log back into the file. Five seconds is all a
  // slow client gets.
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    clearInterval(catchUpTimer);
    clearInterval(pushTimer);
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

/** `hushaut vapid`: a fresh key pair on standard output, for the operator to put into the environment. It is never written to a file or to the log. */
function vapid() {
  const { publicKey, privateKey } = generateVapidKeys();
  console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}`);
  console.error('Keep the private key secret. VAPID_SUBJECT must also be set (mailto:you@example.com or an https: URL).');
}

const [command] = process.argv.slice(2);
if (command === 'web') await web();
else if (command === 'vapid') vapid();
else {
  console.log(USAGE);
  process.exit(command === '--help' || command === undefined ? 0 : 2);
}
