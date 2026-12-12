// Web Push in the store: the subscriptions of the members' browsers, the kinds
// each member wants, and the claims on the chore notifications. The sending
// itself is in src/push/. A subscription is device state, not household data,
// so no history row is written for it, and what it holds (the address of the
// push service and the browser's keys) is in no log line, no export and no
// answer; only the dump, which is the database, has it.
import { addDays, localDate, zonedToUtc } from '../cal/zone.mjs';
import { addWeeks, weekStart } from '../cal/week.mjs';
import { checkedEndpoint } from '../push/endpoint.mjs';
import { fromBase64Url, isPublicKey } from '../push/crypto.mjs';
import { ValidationError } from './errors.mjs';
import { checkContext } from './shared.mjs';

/** The kinds of notification, in the order the page shows them. */
export const KINDS = Object.freeze(['expense', 'settlement', 'list', 'chore']);

/**
 * What a kind is set to until the member chooses. The shopping list changes
 * often and is the one that would be noise for most people, so it starts off.
 */
export const KIND_DEFAULTS = Object.freeze({ expense: true, settlement: true, list: false, chore: true });

/** The most browsers one member may have. The oldest goes when an eleventh subscribes. */
export const MAX_SUBSCRIPTIONS = 10;

/**
 * A subscription is dropped after this many failed sends in a row, when the
 * first of them is at least FAIL_DAYS old. Both are needed: a burst of failures
 * in an hour (a push service that is down) must not end a good subscription,
 * and a few failures spread over days must not either. An hourly tick and a few
 * messages a day put a dead one over this within about a week.
 */
export const FAIL_LIMIT = 10;
export const FAIL_DAYS = 3;

/** When a chore notification goes out, in the household's zone: the Monday of the week, and a reminder on Thursday evening if it is still open. */
export const CHORE_TIMES = Object.freeze({ start: { weekday: 0, time: '08:00' }, reminder: { weekday: 3, time: '18:00' } });

const DAY_MS = 24 * 60 * 60 * 1000;

export function createPush(db, { householdId, timeZone, chores }) {
  /** The kinds of a member as `{ expense: true, ... }`, the defaults where nothing was chosen. */
  function kinds(memberId) {
    const result = { ...KIND_DEFAULTS };
    for (const row of db.all('SELECT kind, enabled FROM push_kind WHERE household_id = ? AND member_id = ?', householdId, memberId)) {
      if (Object.hasOwn(result, row.kind)) result[row.kind] = row.enabled === 1;
    }
    return result;
  }

  /**
   * Sets kinds of the person in `ctx.by`: `input` is `{ kinds: { expense: true, ... } }`
   * with any of the kinds; the others stay as they are. A last write wins: the
   * page sends what the switches show, and there is no version to conflict on.
   */
  function setKinds(input, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null) throw new TypeError('kinds need a context with `by`: a member');
    const given = input?.kinds;
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw new ValidationError('kinds', 'error.push.kinds');
    const names = Object.keys(given);
    if (!names.length || !names.every(name => KINDS.includes(name) && typeof given[name] === 'boolean')) throw new ValidationError('kinds', 'error.push.kinds');
    return db.transaction(() => {
      for (const name of names) {
        db.run(
          `INSERT INTO push_kind (household_id, member_id, kind, enabled) VALUES (?, ?, ?, ?)
             ON CONFLICT (member_id, kind) DO UPDATE SET enabled = excluded.enabled`,
          householdId, ctx.by, name, given[name] ? 1 : 0,
        );
      }
      return kinds(ctx.by);
    });
  }

  /** How many browsers a member has. */
  const count = memberId => db.get('SELECT COUNT(*) AS n FROM push_subscription WHERE household_id = ? AND member_id = ?', householdId, memberId).n;

  /** The address and keys of a request body, checked: `{ endpoint, p256dh, auth }`, or a ValidationError. */
  function parseSubscription(input) {
    const endpoint = checkedEndpoint(input?.endpoint);
    if (!endpoint) throw new ValidationError('endpoint', 'error.push.endpoint');
    const p256dh = input.keys?.p256dh;
    const auth = input.keys?.auth;
    const key = fromBase64Url(p256dh);
    const secret = fromBase64Url(auth);
    if (!key || p256dh.length !== 87 || !isPublicKey(key) || !secret || secret.length !== 16 || auth.length !== 22) throw new ValidationError('keys', 'error.push.keys'); // gitleaks:allow (lengths, no key)
    return { endpoint, p256dh, auth };
  }

  /**
   * Saves the browser of `ctx.by`: `input` is `{ endpoint, keys: { p256dh, auth } }`
   * as `PushSubscription.toJSON()` gives it. The same address again updates the
   * keys and clears the failures. An address that another member (of this or of
   * another household) had is taken over: the old row goes in the same
   * transaction, because a browser belongs to whoever is signed in on it now.
   * The oldest browsers beyond MAX_SUBSCRIPTIONS go. Returns `{ devices, took_over }`.
   */
  function subscribe(input, ctx) {
    checkContext(ctx, db, householdId);
    if (ctx.by === null) throw new TypeError('a subscription needs a context with `by`: a member');
    const sub = parseSubscription(input);
    const at = ctx.now.toISOString();
    return db.transaction(() => {
      // The one statement that reaches rows of another household: an address names one browser for the whole installation.
      const { changes: tookOver } = db.run('DELETE FROM push_subscription WHERE endpoint = ? AND NOT (household_id = ? AND member_id = ?)', sub.endpoint, householdId, ctx.by);
      db.run(
        `INSERT INTO push_subscription (household_id, member_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, failures = 0, first_failure_at = NULL`,
        householdId, ctx.by, sub.endpoint, sub.p256dh, sub.auth, at,
      );
      db.run(
        `DELETE FROM push_subscription WHERE household_id = ? AND member_id = ? AND id NOT IN
           (SELECT id FROM push_subscription WHERE household_id = ? AND member_id = ? ORDER BY COALESCE(last_ok_at, created_at) DESC, id DESC LIMIT ?)`,
        householdId, ctx.by, householdId, ctx.by, MAX_SUBSCRIPTIONS,
      );
      return { devices: count(ctx.by), took_over: tookOver > 0 };
    });
  }

  /**
   * What the server knows of `input.endpoint` for `ctx.by`: `{ subscribed, elsewhere }`.
   * `subscribed` is true for a browser of `ctx.by` in this household. `elsewhere`
   * is true when the address is held by another member or by another household,
   * so that turning it on here would move it, which the page says first. Only
   * somebody who has the address can ask, so this tells them nothing new.
   */
  function has(input, ctx) {
    checkContext(ctx, db, householdId);
    const endpoint = checkedEndpoint(input?.endpoint);
    if (!endpoint) throw new ValidationError('endpoint', 'error.push.endpoint');
    const subscribed = db.get('SELECT 1 AS found FROM push_subscription WHERE household_id = ? AND member_id = ? AND endpoint = ?', householdId, ctx.by, endpoint) !== undefined;
    // The one read that reaches rows of another household, for the reason `subscribe` does: an address names one browser for the whole installation.
    const elsewhere = !subscribed && db.get('SELECT 1 AS found FROM push_subscription WHERE endpoint = ? AND NOT (household_id = ? AND member_id = ?)', endpoint, householdId, ctx.by) !== undefined;
    return { subscribed, elsewhere };
  }

  /** Removes the browser `input.endpoint` when it is `ctx.by`'s own. Returns `{ removed, devices }`; a browser of somebody else is left alone and looks like none. */
  function unsubscribe(input, ctx) {
    checkContext(ctx, db, householdId);
    const endpoint = checkedEndpoint(input?.endpoint);
    if (!endpoint) throw new ValidationError('endpoint', 'error.push.endpoint');
    const { changes } = db.run('DELETE FROM push_subscription WHERE household_id = ? AND member_id = ? AND endpoint = ?', householdId, ctx.by, endpoint);
    return { removed: changes > 0, devices: count(ctx.by) };
  }

  /**
   * The browsers to send a notification of `kind` to: those of the active
   * members of this household who have the kind switched on, never `exclude`
   * (the member who caused it), and only those in `only` when it is given.
   * Returns rows `{ id, member, language, endpoint, p256dh, auth }`.
   */
  function recipients(kind, { exclude = null, only = null } = {}) {
    if (!KINDS.includes(kind)) throw new TypeError(`unknown kind ${String(kind)}`);
    return db.all(
      `SELECT s.id, s.member_id AS member, m.language, s.endpoint, s.p256dh, s.auth
         FROM push_subscription s
         JOIN member m ON m.id = s.member_id AND m.household_id = s.household_id
         LEFT JOIN push_kind k ON k.member_id = s.member_id AND k.household_id = s.household_id AND k.kind = ?
        WHERE s.household_id = ? AND m.active = 1 AND COALESCE(k.enabled, ?) = 1
        ORDER BY s.id`,
      kind, householdId, KIND_DEFAULTS[kind] ? 1 : 0,
    ).filter(row => row.member !== exclude && (only === null || only.includes(row.member)));
  }

  /**
   * The row `seen` (as `recipients` gave it) as it is now, or null: when it is
   * gone, was taken over by another member or registered again with other
   * keys, belongs to a member who is no longer active, or the member has
   * switched `kind` off since. The notifier asks right before each send,
   * because the sends before it may have taken long.
   */
  function current(seen, kind) {
    if (!KINDS.includes(kind)) throw new TypeError(`unknown kind ${String(kind)}`);
    return db.get(
      `SELECT s.id, s.member_id AS member, m.language, s.endpoint, s.p256dh, s.auth
         FROM push_subscription s
         JOIN member m ON m.id = s.member_id AND m.household_id = s.household_id
         LEFT JOIN push_kind k ON k.member_id = s.member_id AND k.household_id = s.household_id AND k.kind = ?
        WHERE s.household_id = ? AND s.id = ? AND s.member_id = ? AND s.endpoint = ? AND s.p256dh = ? AND s.auth = ?
          AND m.active = 1 AND COALESCE(k.enabled, ?) = 1`,
      kind, householdId, seen.id, seen.member, seen.endpoint, seen.p256dh, seen.auth, KIND_DEFAULTS[kind] ? 1 : 0,
    ) ?? null;
  }

  /**
   * Records what a send came to for the subscription `seen` (a row as
   * `recipients` gave it): `ok` clears the failures, `gone` deletes the row,
   * `failed` counts one and deletes the row once FAIL_LIMIT failures in a row
   * reach back FAIL_DAYS days. The result belongs to that browser with those
   * keys: a row of the same id that was replaced while the send waited (the id
   * can be reused) or registered again with new keys is another subscription,
   * and a result for the old one is dropped.
   */
  function record(seen, outcome, now) {
    const match = [householdId, seen.id, seen.endpoint, seen.p256dh, seen.auth];
    const row = db.get('SELECT failures, first_failure_at FROM push_subscription WHERE household_id = ? AND id = ? AND endpoint = ? AND p256dh = ? AND auth = ?', ...match);
    if (!row) return;
    if (outcome === 'gone') {
      db.run('DELETE FROM push_subscription WHERE household_id = ? AND id = ? AND endpoint = ? AND p256dh = ? AND auth = ?', ...match);
    } else if (outcome === 'ok') {
      db.run('UPDATE push_subscription SET last_ok_at = ?, failures = 0, first_failure_at = NULL WHERE household_id = ? AND id = ? AND endpoint = ? AND p256dh = ? AND auth = ?', now.toISOString(), ...match);
    } else {
      const failures = row.failures + 1;
      const first = row.first_failure_at ?? now.toISOString();
      if (failures >= FAIL_LIMIT && now.getTime() - Date.parse(first) >= FAIL_DAYS * DAY_MS) {
        db.run('DELETE FROM push_subscription WHERE household_id = ? AND id = ? AND endpoint = ? AND p256dh = ? AND auth = ?', ...match);
      } else {
        db.run('UPDATE push_subscription SET failures = ?, first_failure_at = ? WHERE household_id = ? AND id = ? AND endpoint = ? AND p256dh = ? AND auth = ?', failures, first, ...match);
      }
    }
  }

  /**
   * The chore notifications that fall due at `now`, claimed so that each goes
   * out once: `[{ chore, name, week, stage, member }]` with `stage` `start`
   * (from Monday 08:00 of the week, in the household's zone) or `reminder` (from
   * Thursday 18:00). Only a chore that is still open for its holder counts, so a
   * ticked, handed over or skipped one says nothing, and a hand-over moves the
   * message to the one who has it now, also when the stage was claimed before. When the app was down past the reminder
   * time, only the reminder is sent and the start is marked as passed. The
   * claim is written before the message is sent, so a crash loses a message and
   * never repeats one. Claims of weeks more than eight weeks old are removed.
   */
  function dueChores(now) {
    const today = localDate(now, timeZone);
    const week = weekStart(today);
    if (now < zonedToUtc(week, CHORE_TIMES.start.time, timeZone)) return [];
    const stage = now >= zonedToUtc(addDays(week, CHORE_TIMES.reminder.weekday), CHORE_TIMES.reminder.time, timeZone) ? 'reminder' : 'start';
    const at = now.toISOString();
    return db.transaction(() => {
      db.run('DELETE FROM push_due WHERE household_id = ? AND week < ?', householdId, addWeeks(week, -8));
      const due = [];
      for (const chore of chores.board(week)) {
        if (chore.status !== 'open' || chore.holder == null) continue;
        // A hand-over after a claim moves the stage to the new holder: the row is claimed again for them, once.
        const claim = name => db.run(
          `INSERT INTO push_due (household_id, chore_id, week, stage, member_id, sent_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (chore_id, week, stage) DO UPDATE SET member_id = excluded.member_id, sent_at = excluded.sent_at
             WHERE push_due.member_id IS NOT excluded.member_id`,
          householdId, chore.id, week, name, chore.holder, at,
        ).changes > 0;
        // A start that is already past when the reminder is due is not sent late; it is only marked.
        const startClaimed = claim('start');
        if (stage === 'start' && startClaimed) due.push({ chore: chore.id, name: chore.name, week, stage, member: chore.holder });
        if (stage === 'reminder' && claim('reminder')) due.push({ chore: chore.id, name: chore.name, week, stage, member: chore.holder });
      }
      return due;
    });
  }

  /** Gives a claim of `dueChores` back, for a message that could not be queued: the next tick claims it again. */
  function release(item) {
    db.run('DELETE FROM push_due WHERE household_id = ? AND chore_id = ? AND week = ? AND stage = ?', householdId, item.chore, item.week, item.stage);
  }

  /** The kinds of every member of the household, one row per member and kind (the defaults where nothing was chosen), for the export. */
  function exportKinds() {
    const rows = [];
    for (const { id } of db.all('SELECT id FROM member WHERE household_id = ? ORDER BY id', householdId)) {
      const own = kinds(id);
      for (const kind of KINDS) rows.push({ member: id, kind, enabled: own[kind] });
    }
    return rows;
  }

  return { kinds, setKinds, count, subscribe, has, unsubscribe, recipients, current, record, dueChores, release, exportKinds };
}
