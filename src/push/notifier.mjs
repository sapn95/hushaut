// The notifier: turns a write, or the tick of the clock, into messages to the
// browsers of the people it concerns.
//
// Sending never delays or fails the write that caused it. `afterWrite` and
// `tick` only put a job on a bounded queue and return; the jobs run on later
// turns of the event loop, a few at a time, and an error in one is logged with
// a fixed label and swallowed. A write that finds the queue full drops its
// message (counted, one line), so a stuck push service can never grow the
// memory of the process. A restart loses what was queued: a notification is
// lost, data never is.
import { buildMessage } from './messages.mjs';
import { triggerOf } from './triggers.mjs';

/** The most jobs waiting at once. A household of a few people makes a handful per day. */
export const QUEUE_MAX = 200;

/** How many sends are in flight at once. */
const CONCURRENCY = 4;

/** At most one list notification per member in this time: ten minutes. */
export const LIST_WINDOW_MS = 10 * 60 * 1000;

/**
 * `stores` is what `createStores` made, `sender` what `createSender` made (a
 * test hands in one over a fake `fetch`), `now` gives a Date.
 */
export function createNotifier({ stores, sender, log = () => {}, now = () => new Date(), queueMax = QUEUE_MAX, listWindowMs = LIST_WINDOW_MS }) {
  const queue = [];
  let running = 0;
  let waiting = [];
  let dropping = false;
  /** When each member last got a list notification, `"<household>.<member>"` to milliseconds. */
  const listSent = new Map();

  const settled = () => {
    if (queue.length === 0 && running === 0) {
      const done = waiting;
      waiting = [];
      for (const resolve of done) resolve();
    }
  };

  function pump() {
    while (running < CONCURRENCY && queue.length > 0) {
      const job = queue.shift();
      running += 1;
      // A job that throws is one lost notification and nothing else.
      Promise.resolve().then(job).catch(() => log('push: job failed')).finally(() => {
        running -= 1;
        pump();
        settled();
      });
    }
  }

  function enqueue(job) {
    if (queue.length >= queueMax) {
      if (!dropping) log('push: queue full, messages dropped');
      dropping = true;
      return false;
    }
    dropping = false;
    queue.push(job);
    // Not now: the write that called us finishes first.
    setImmediate(pump);
    return true;
  }

  /** Sends `spec` to the browsers it concerns. */
  async function deliver(spec) {
    let bound;
    try {
      bound = stores.forHousehold(spec.household);
    } catch {
      return;
    }
    const at = now();
    const rows = bound.push.recipients(spec.kind, { exclude: spec.actor ?? null, only: spec.audience ?? null });
    // The list changes in bursts: a member hears of the first change and then not for a while, whatever the number of their browsers.
    let allowed = new Set(rows.map(row => row.member));
    if (spec.kind === 'list') {
      allowed = new Set([...allowed].filter(member => {
        const last = listSent.get(`${spec.household}.${member}`);
        return last === undefined || at.getTime() - last >= listWindowMs;
      }));
      for (const member of allowed) listSent.set(`${spec.household}.${member}`, at.getTime());
      // The map is as small as the people there are: forget what is past the window.
      for (const [key, time] of listSent) if (at.getTime() - time >= listWindowMs) listSent.delete(key);
    }
    for (const row of rows) {
      if (!allowed.has(row.member)) continue;
      // The sends before this one may have waited: the person may have been set inactive since, the kind switched off, or the browser taken over by somebody else or registered again. Ask again, and send to what is there now or to nothing.
      let live;
      try {
        live = bound.push.current(row, spec.kind);
      } catch {
        log('push: recipient not checked');
        continue;
      }
      if (!live) continue;
      const message = buildMessage(spec, { member: live.member, language: live.language });
      const { ttl, urgency, topic, ...shown } = message;
      const result = await sender.send(live, shown, { ttl, urgency, topic });
      try {
        bound.push.record(live, result.outcome, now());
      } catch {
        log('push: result not recorded');
      }
    }
  }

  return {
    /**
     * Called by the dispatcher after a write was answered. Returns true when a
     * job was queued. Never throws.
     */
    afterWrite(write) {
      try {
        const spec = triggerOf(write);
        return spec ? enqueue(() => deliver(spec)) : false;
      } catch {
        log('push: trigger failed');
        return false;
      }
    },
    /**
     * The clock's tick (every few minutes, see bin/hushaut.mjs): claims
     * the chore notifications that are due and queues them. Returns how many.
     * Never throws.
     */
    tick(at = now()) {
      let queued = 0;
      for (const id of stores.householdIds()) {
        try {
          const bound = stores.forHousehold(id);
          for (const due of bound.push.dueChores(at)) {
            const spec = { kind: 'chore', household: id, actor: null, entity: due.chore, name: due.name, stage: due.stage, audience: [due.member] };
            if (enqueue(() => deliver(spec))) queued += 1;
            // A full queue must not eat the claim: the next tick tries again.
            else bound.push.release(due);
          }
        } catch {
          log('push: tick failed for a household');
        }
      }
      return queued;
    },
    /** Resolves when the queue is empty and nothing is in flight. For tests and for a clean stop. */
    idle() {
      return queue.length === 0 && running === 0 ? Promise.resolve() : new Promise(resolve => { waiting.push(resolve); });
    },
  };
}
