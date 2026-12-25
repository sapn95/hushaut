// The offline queue of the shopping list: what is written on the device while
// there is no connection, and how it is sent when there is one again. Only
// three writes are queued (add, check, uncheck). Edit, delete and "empty the
// cart" stay online-only.
//
// Everything here is a function over two things the caller hands in, so that
// the same code runs in the page and in a test: a storage (`get`, `update`,
// see `memoryStorage` below) and a `fetch`. No Node and no DOM names in here.
//
// What is kept is list texts, notes, item ids and versions, per household
// (`scope`, the prefix `/h/<id>`), and the id of the person who wrote them.
// No secret, no address, no token. A request goes to a path of this site and
// nowhere else: `scope` must look like `/h/<digits>`, and a redirect is never
// followed, so a body cannot be handed to another origin.
//
// An entry is removed only after the server has answered it. A network error,
// a 5xx and any answer that is not the app's own (no JSON with an `error`
// text, whatever the status: a gateway page, the Access login) keep it and
// stop the replay, so the order of the writes is kept. A 401, 403 or 404 that
// the app itself gave on the list API clears the household's queue: the
// person is not let in any more. Every request names the member who wrote the
// queue (`x-hushaut-writer`) and the server refuses it with 412 when the
// session is another member's, so the replay stops and keeps the queue.
import { textKey } from './list.js';

/** The name of the IndexedDB database and its one store. The service worker deletes the database at sign-out; it cannot import this file, and a test compares the names. */
export const QUEUE_DB = 'hushaut-list-queue';
export const QUEUE_STORE = 'queues';
/** The header that names the member who wrote a replayed change; the server's `WRITER_HEADER` is the same name, and a test compares them. */
export const WRITER_HEADER = 'x-hushaut-writer';
/** The tag of the Background Sync registration; the worker listens for the same one. */
export const SYNC_TAG = 'hushaut-list-sync';

/** How long a claim in the record (the fallback where the page has no Web Locks) holds the queue without a sign of life. */
export const CLAIM_MS = 60_000;

/** The most entries one household keeps waiting. More is refused, and the page says so. */
export const QUEUE_LIMIT = 200;
/** The same limits as the server's (`MAX_TEXT` and `MAX_NOTE` in src/store/list.mjs). */
export const TEXT_MAX = 80;
export const NOTE_MAX = 80;

const OPS = ['add', 'check', 'uncheck'];
const SCOPE = /^\/h\/[0-9]{1,15}$/;

const isId = value => Number.isSafeInteger(value) && value > 0;
const chars = text => [...text].length;

/**
 * A storage that keeps its records in memory: the shape the page's IndexedDB
 * adapter has too. `get(scope)` resolves with the record or undefined.
 * `update(scope, change)` calls `change(record)` and stores what it returns
 * (undefined deletes), as one step: the adapter does it in one transaction,
 * so two tabs cannot lose each other's entries. `change` must be synchronous.
 */
/** A copy that shares nothing with the original (the records are plain data). */
const copy = value => JSON.parse(JSON.stringify(value));

export function memoryStorage() {
  const records = new Map();
  return {
    records,
    get: scope => Promise.resolve(records.has(scope) ? copy(records.get(scope)) : undefined),
    update: (scope, change) => {
      const next = change(records.has(scope) ? copy(records.get(scope)) : undefined);
      if (next === undefined) records.delete(scope);
      else records.set(scope, copy(next));
      return Promise.resolve(next === undefined ? undefined : copy(next));
    },
  };
}

/**
 * The entry for a write, or null when the input is not one: `add` needs a
 * text and takes a note, `at` (when it was added, optional) and `base`, the version of the checked row the person
 * saw when they added it again (or null), with `baseItem`, the id of that row's item; `check` and `uncheck` need the item's text and
 * either its id with the version the person saw, or no id (an item that was
 * added on the device and has none yet). Texts are trimmed and cut to what the
 * server takes; an empty text is no entry.
 */
export function makeEntry(op, input) {
  if (!OPS.includes(op) || !input || typeof input !== 'object') return null;
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text || chars(text) > TEXT_MAX) return null;
  if (op === 'add') {
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (chars(note) > NOTE_MAX) return null;
    const base = input.base ?? null;
    if (base !== null && !isId(base)) return null;
    // The item goes with the version: a version is only a number, and every item stands at 2 after its first tick. Entries stored before it existed have none.
    const baseItem = base !== null && isId(input.baseItem) ? { baseItem: input.baseItem } : {};
    // When the person added it, for the words "today" and "yesterday" on the row after a restore. Never sent, never used to order anything. Entries stored before it existed have none.
    const at = typeof input.at === 'string' && !Number.isNaN(Date.parse(input.at)) ? new Date(input.at).toISOString() : null;
    return { op, text, note, base, ...baseItem, ...(at ? { at } : {}) };
  }
  const itemId = input.itemId ?? null;
  if (itemId !== null && !isId(itemId)) return null;
  const version = input.version ?? null;
  if (version !== null && !isId(version)) return null;
  if (itemId !== null && version === null) return null;
  return { op, text, itemId, version };
}

/** True when a stored entry is one `makeEntry` could have made (the store may have been edited by hand). */
function sound(entry) {
  if (!entry || typeof entry !== 'object' || !isId(entry.id)) return false;
  const made = makeEntry(entry.op, entry);
  return made !== null && made.text === entry.text;
}

/** The entries of a record that are fit to ask, in order. */
const entriesOf = record => (Array.isArray(record?.entries) ? record.entries.filter(sound) : []);

/**
 * The entries waiting for `scope` that `member` wrote. A record of another
 * person is not theirs to ask: it is deleted and nothing comes back, so a
 * change of person on one device never sends the first person's writes.
 */
export async function pendingOf(storage, scope, member) {
  if (!SCOPE.test(scope)) return [];
  const record = await storage.get(scope);
  if (!record) return [];
  if (record.member !== member) {
    await storage.update(scope, current => (current?.member === member ? current : undefined));
    return [];
  }
  return entriesOf(record);
}

/**
 * Puts a write at the end of the queue. Resolves with `{ ok: true, entry,
 * size }` or `{ ok: false, reason }`, the reason being `invalid`, `scope` or
 * `full`. A queue of another person is replaced, not extended.
 */
export async function enqueue(storage, scope, member, op, input) {
  if (!SCOPE.test(scope) || !isId(member)) return { ok: false, reason: 'scope' };
  const made = makeEntry(op, input);
  if (!made) return { ok: false, reason: 'invalid' };
  let outcome = { ok: false, reason: 'full' };
  await storage.update(scope, current => {
    const own = current?.member === member ? current : { member, next: 1, entries: [] };
    const entries = entriesOf(own);
    if (entries.length >= QUEUE_LIMIT) return own;
    const entry = { id: Math.max(Number.isSafeInteger(own.next) ? own.next : 1, ...entries.map(e => e.id + 1)), ...made };
    outcome = { ok: true, entry, size: entries.length + 1 };
    return { ...own, next: entry.id + 1, entries: [...entries, entry] };
  });
  return outcome;
}

/** Deletes the whole queue of a household. */
export async function clearQueue(storage, scope) {
  if (SCOPE.test(scope)) await storage.update(scope, () => undefined);
}

/**
 * Takes one entry out, by id. Resolves with how many remain.
 *
 * `ticked` is given when the entry was a tick that left its item checked by
 * this member (`ownTick`). The adds of that text which still wait were written
 * after the tick, and the version they hold (`base`) is an older one, or none:
 * the page showed the row as checked by the tick, at the version from before
 * it. They get the version the tick gave the item, and the id of that item
 * (`baseItem`), in the same step that takes the tick out: a replay that is cut
 * off right after it, and one that found the tick applied by a request whose
 * answer was lost, still know what the add may reopen. Kept in memory only,
 * that knowledge was gone at the next replay, and the add was counted as sent
 * while the item stayed in the cart. The id is there because a version is
 * only a number: an item that was taken off the list and put on again by
 * somebody else can stand at the same one.
 *
 * Only the step that finds the tick still waiting writes the version. When
 * another tab took the tick out meanwhile (this tab's claim ran out while its
 * request was on its way), that tab wrote what it learned, and it may have
 * sent later entries since: the answer that arrives here late is older.
 */
async function dropEntry(storage, scope, member, id, ticked = null) {
  const record = await storage.update(scope, current => {
    if (current?.member !== member) return current;
    const waiting = entriesOf(current);
    const learned = waiting.some(entry => entry.id === id) ? ticked : null;
    const entries = waiting
      .filter(entry => entry.id !== id)
      .map(entry => (learned && entry.op === 'add' && textKey(entry.text) === learned.key ? { ...entry, base: learned.version, baseItem: learned.id } : entry));
    return entries.length ? { ...current, entries } : undefined;
  });
  return entriesOf(record).length;
}

/** The JSON of an answer, or null. */
async function jsonOf(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** A call to the API of this household, as `{ status, data }`; status 0 for anything that is not an answer (no network, a redirect). */
async function ask(fetchImpl, scope, method, path, body) {
  try {
    const response = await fetchImpl(`${scope}${path}`, {
      method,
      credentials: 'same-origin',
      // A redirect (the Access login) is not an answer of the app, and its target is never asked.
      redirect: 'manual',
      headers: { 'x-requested-with': 'XMLHttpRequest', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response || response.type === 'opaqueredirect') return { status: 0, data: null };
    return { status: Number(response.status) || 0, data: await jsonOf(response) };
  } catch {
    return { status: 0, data: null };
  }
}

/** True for what the list API answers an item with. */
const isItem = data => Boolean(data) && isId(data.id) && isId(data.version) && typeof data.done === 'boolean' && typeof data.text === 'string';

/** True for the JSON the app answers a refusal with: an object with an `error` text. Anything else (HTML, no body, other JSON) is not the app speaking. */
const isAppError = data => Boolean(data) && typeof data === 'object' && typeof data.error === 'string' && data.error !== '';

/**
 * What an answer that is not a success means for the entry:
 * `denied` (not let in: clear the queue), `foreign` (the session is another
 * member's: keep the queue and stop), `retry` (not answered by the app: keep
 * the entry and stop) or `drop` (the app refused this entry for good). Only
 * an answer the app itself gave can clear or drop anything.
 */
function judge({ status, data }) {
  if (status === 0 || status === 408 || status === 429 || status >= 500 || !isAppError(data)) return 'retry';
  if (status === 401 || status === 403 || status === 404) return 'denied';
  if (status === 412) return 'foreign';
  return 'drop';
}

/** The state of a replay: what the server told us about items so far, so later entries quote current versions. */
function replayState() {
  // `listed` says that `byKey` came from a read of the list. `ticked` holds the ids of the items that ticks of this replay left checked by this person (`ownTick`).
  return { versions: new Map(), byKey: new Map(), ticked: new Set(), listed: false };
}

/**
 * What a tick of this queue left behind, for the adds that come after it:
 * the text, the id and the version of an item that is checked and was checked
 * by `member`, or null. Who checked it is the server's word (`done_by`), so a
 * tick that changed nothing because somebody else had checked the item
 * already is not taken for one of this person's. The replay keeps the id for
 * its own run as well: an add that is typed while the replay is still sending
 * is written with the version the row had before the tick, and no tick waits
 * any more to hand it the new one.
 */
function ownTick(state, item, member) {
  if (!item.done || item.done_by !== member) return null;
  state.ticked.add(item.id);
  return { key: textKey(item.text), id: item.id, version: item.version };
}

/** Remembers an item the server returned. */
function remember(state, item) {
  state.versions.set(item.id, item.version);
  state.byKey.set(textKey(item.text), item);
}

/** Reads the list and teaches the state; resolves with the items, or a verdict when the read failed. */
async function readList(fetchImpl, scope, state) {
  const answer = await ask(fetchImpl, scope, 'GET', '/api/list');
  if (answer.status !== 200 || !Array.isArray(answer.data?.items) || !answer.data.items.every(isItem)) return { verdict: answer.status === 200 ? 'retry' : judge(answer) };
  state.byKey.clear();
  for (const item of answer.data.items) remember(state, item);
  state.listed = true;
  return { items: answer.data.items };
}

/**
 * Replays an add. The server reopens a checked item with the same text, so a
 * send of an add (a second one after the page was killed, or one from a tab
 * whose claim ran out) could undo a check made since. The list is read first,
 * once per replay, and the add says what it may reopen: the request carries
 * `reopen_version`, and the server reopens a checked item only when it is
 * still at that version. The version is the one read, and only when the
 * person knew of the check that is stored now when they wrote the add:
 *
 * - It is the check at the version the entry holds (`entry.base`), of the item
 *   it holds it for (`entry.baseItem`): the page showed the item checked at it,
 *   or a tick of this queue left it there since (`dropEntry` writes that into
 *   the entry).
 * - It is this person's own (`done_by`), and either a tick of this very replay
 *   made or found it (`state.ticked`), or that same item is exactly one change
 *   past the version the entry holds. A row that a tick put in the cart keeps the
 *   version from before the tick until the page has rebuilt its list, so an
 *   add typed after the replay that sent the tick was cut off, or while the
 *   page reads the list again, holds that one and has no tick in its replay.
 *   One change and no more: a repeat of an add that had reopened the item is
 *   older than a check the person made after it. And of that item only: every
 *   item is one change past new once it is ticked, so another one of the same
 *   text, put on the list since by this very add or by anybody, would pass for
 *   it as soon as the person ticks it.
 *
 * Anything else, a check by somebody else since above all, sends 0: nothing is
 * reopened. Device time is not used. The condition is the server's, so a list
 * read that is stale by the time of the request, or a request that arrives
 * late, cannot undo a newer check of that item either.
 */
async function replayAdd(fetchImpl, scope, entry, state, ready, member) {
  if (!state.listed) {
    const read = await readList(fetchImpl, scope, state);
    if (read.verdict) return { kind: read.verdict };
  }
  const key = textKey(entry.text);
  const listedItem = state.byKey.get(key);
  let reopenAt = 0;
  if (listedItem && !listedItem.removed) {
    if (!listedItem.done) return { kind: 'sent' };
    // Checked. Reopen it only when this add was written after that check (see above). An entry that an earlier version of the page stored names no item, and is taken to mean this one.
    const named = isId(entry.base) && (entry.baseItem === undefined || entry.baseItem === listedItem.id);
    const seen = named && listedItem.version === entry.base;
    const own = listedItem.done_by === member && (state.ticked.has(listedItem.id) || (named && listedItem.version === entry.base + 1));
    if (seen || own) reopenAt = listedItem.version;
    else return { kind: 'sent' };
  }
  if (!(await ready())) return { kind: 'skip' };
  const answer = await ask(fetchImpl, scope, 'POST', '/api/list', { text: entry.text, note: entry.note, reopen_version: reopenAt });
  if ((answer.status === 200 || answer.status === 201) && isItem(answer.data)) {
    remember(state, answer.data);
    return { kind: 'sent' };
  }
  if (answer.status === 200 || answer.status === 201) return { kind: 'retry' };
  const kind = judge(answer);
  return { kind, reason: 'refused' };
}

/**
 * Replays a check or an uncheck. The intent is "this item checked" or "this
 * item open", and it is applied when it still makes sense: the item is on the
 * list. A stale version is answered by reading the item again; when it is in
 * the wanted state already, that is the end, and when it is not, the intent is
 * sent once more with the current version. A tick that ends with the item
 * checked by `member` says so (`ticked`), whether the server wrote it now or
 * had it from a request whose answer never arrived.
 */
async function replayToggle(fetchImpl, scope, entry, state, ready, member) {
  const wantDone = entry.op === 'check';
  let id = entry.itemId ?? state.byKey.get(textKey(entry.text))?.id ?? null;
  if (id === null) {
    // An item made on the device whose add is not in this replay (or whose answer we did not keep): look for it by its text.
    const read = await readList(fetchImpl, scope, state);
    if (read.verdict) return { kind: read.verdict };
    id = state.byKey.get(textKey(entry.text))?.id ?? null;
    if (id === null) return { kind: 'drop', reason: 'gone' };
  }
  let version = state.versions.get(id) ?? entry.version;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // Before each send: this tab still holds the queue, and the entry is still its head. A tab whose claim ran out, or one that read the queue before another tab drained it, must not write.
    if (!(await ready())) return { kind: 'skip' };
    const answer = await ask(fetchImpl, scope, 'POST', `/api/list/${id}/${wantDone ? 'check' : 'uncheck'}`, { version: version ?? 1 });
    if (answer.status === 200 && isItem(answer.data)) {
      remember(state, answer.data);
      return { kind: 'sent', ticked: ownTick(state, answer.data, member) };
    }
    if (answer.status === 200) return { kind: 'retry' };
    if ((answer.status !== 409 && answer.status !== 404) || !isAppError(answer.data)) return { kind: judge(answer), reason: 'refused' };
    // A stale version, a removed item, or an item that is gone: read what is stored.
    const read = await readList(fetchImpl, scope, state);
    if (read.verdict) return { kind: read.verdict };
    const current = read.items.find(item => item.id === id);
    if (!current) return { kind: 'drop', reason: 'gone' };
    if (current.done === wantDone) return { kind: 'sent', ticked: ownTick(state, current, member) };
    version = current.version;
  }
  return { kind: 'drop', reason: 'changed' };
}

/**
 * Sends the queue of `scope` in order. `member` is the person on the page.
 * Resolves with `{ state, sent, dropped, left }`:
 *
 * - `state`: `done` (the queue is empty), `waiting` (an entry could not be
 *   answered, the rest stays), `busy` (another tab is sending it), `foreign`
 *   (the session is another member's: nothing was sent, the queue stays),
 *   `denied` (the server does not let this person in: the queue was cleared)
 *   or `empty` (there was nothing to ask).
 * - `sent`: how many entries the server answered and accepted.
 * - `dropped`: `[{ op, text, reason }]` for the entries the server refused or
 *   that no longer make sense; they are removed from the queue, and the page
 *   says so.
 * - `left`: how many entries still wait.
 *
 * `onStep(left)` is called after each entry that left the queue. An entry
 * leaves only after the server answered it, so a replay that is cut off (the
 * page closes, the network drops) repeats at most the entry it was on. A
 * check and an uncheck give the same result when repeated, and an add only
 * reopens what the server still finds at the version it was written on, or at
 * the one a tick of its own queue left (see `replayAdd` and `dropEntry`).
 */
export async function flush(options) {
  const { storage, scope, member } = options;
  if (!SCOPE.test(scope)) return { state: 'empty', sent: 0, dropped: [], left: 0 };
  // Two tabs must not replay one queue at once: each would send the head entry before the other had dropped it, and a late send could end with the opposite of the last intent. A lock (the Web Locks API, handed in by the page as `locks`) serialises per household; without one a claim in the record does, and a claim older than CLAIM_MS is stale.
  if (options.locks?.request) return options.locks.request(`hushaut-flush:${scope}`, () => replay(options, () => Promise.resolve(true)));
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const beat = async () => {
    let won = false;
    await storage.update(scope, record => {
      if (!record || record.member !== member) return record;
      if (record.flushing && record.flushing.token !== token && Date.now() - record.flushing.at < CLAIM_MS) return record;
      won = true;
      return { ...record, flushing: { token, at: Date.now() } };
    });
    return won;
  };
  try {
    return await replay(options, beat);
  } finally {
    await storage.update(scope, record => {
      if (record?.flushing?.token !== token) return record;
      const rest = { ...record };
      delete rest.flushing;
      return rest;
    }).catch(() => {});
  }
}

/** The replay itself. `beat()` resolves false when another tab holds the queue; it runs before each entry, which also keeps a claim fresh. */
async function replay({ storage, fetch: rawFetch, scope, member, onStep }, beat) {
  const result = { state: 'empty', sent: 0, dropped: [], left: 0 };
  const state = replayState();
  // Every request names the person who wrote the queue, so that the server can refuse it under another member's session.
  const fetchImpl = (url, init) => rawFetch(url, { ...init, headers: { ...init.headers, [WRITER_HEADER]: String(member) } });
  for (;;) {
    if (!(await pendingOf(storage, scope, member)).length) {
      if (result.sent || result.dropped.length) result.state = 'done';
      result.left = 0;
      return result;
    }
    if (!(await beat())) return { ...result, state: 'busy' };
    // The head is read again once the claim is ours: another tab may have drained entries between the first read and the claim.
    const entries = await pendingOf(storage, scope, member);
    result.left = entries.length;
    if (!entries.length) continue;
    const [entry] = entries;
    // True while this tab still holds the claim and the entry is still the head of the queue. It is asked right before every write.
    const ready = async () => (await beat()) && (await pendingOf(storage, scope, member))[0]?.id === entry.id;
    const outcome = entry.op === 'add' ? await replayAdd(fetchImpl, scope, entry, state, ready, member) : await replayToggle(fetchImpl, scope, entry, state, ready, member);
    if (outcome.kind === 'denied') {
      await clearQueue(storage, scope);
      return { ...result, state: 'denied', left: 0 };
    }
    if (outcome.kind === 'retry') return { ...result, state: 'waiting' };
    if (outcome.kind === 'foreign') return { ...result, state: 'foreign' };
    // Another tab took the entry meanwhile: nothing to drop, read the queue again.
    if (outcome.kind === 'skip') continue;
    if (outcome.kind === 'sent') result.sent += 1;
    else result.dropped.push({ op: entry.op, text: entry.text, reason: outcome.reason ?? 'refused' });
    result.left = await dropEntry(storage, scope, member, entry.id, outcome.ticked ?? null);
    onStep?.(result.left);
  }
}

/** The texts of the dropped entries, each once, in order: what the one line names. */
export function droppedNames(dropped) {
  const names = new Map();
  for (const entry of dropped) if (!names.has(textKey(entry.text))) names.set(textKey(entry.text), entry.text);
  return [...names.values()];
}
