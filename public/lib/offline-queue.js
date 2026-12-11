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
// a 5xx and an answer that is not the app's JSON keep it and stop the replay,
// so the order of the writes is kept. A 401, 403 or 404 on the list API clears
// the household's queue: the person is not let in any more.
import { textKey } from './list.js';

/** The name of the IndexedDB database and its one store. The service worker deletes the database at sign-out; it cannot import this file, and a test compares the names. */
export const QUEUE_DB = 'hushaut-list-queue';
export const QUEUE_STORE = 'queues';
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
 * text and takes a note; `check` and `uncheck` need the item's text and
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
    return { op, text, note };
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
    // An add carries the time it was written: the replay uses it to tell "checked by somebody after this" from "checked before this".
    const entry = { id: Math.max(Number.isSafeInteger(own.next) ? own.next : 1, ...entries.map(e => e.id + 1)), ...made, ...(op === 'add' ? { at: Date.now() } : {}) };
    outcome = { ok: true, entry, size: entries.length + 1 };
    return { ...own, next: entry.id + 1, entries: [...entries, entry] };
  });
  return outcome;
}

/** Deletes the whole queue of a household. */
export async function clearQueue(storage, scope) {
  if (SCOPE.test(scope)) await storage.update(scope, () => undefined);
}

/** Takes one entry out, by id. Resolves with how many remain. */
async function dropEntry(storage, scope, member, id) {
  const record = await storage.update(scope, current => {
    if (current?.member !== member) return current;
    const entries = entriesOf(current).filter(entry => entry.id !== id);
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

/**
 * What an answer that is not a success means for the entry:
 * `denied` (not let in: clear the queue), `retry` (not answered by the app:
 * keep the entry and stop) or `drop` (the app refused this entry for good).
 */
function judge({ status }) {
  if (status === 401 || status === 403 || status === 404) return 'denied';
  if (status === 0 || status === 408 || status === 429 || status >= 500) return 'retry';
  return 'drop';
}

/** The state of a replay: what the server told us about items so far, so later entries quote current versions. */
function replayState() {
  // `own` holds the keys of the items this replay itself wrote, `listed` says that `byKey` came from a read of the list.
  return { versions: new Map(), byKey: new Map(), own: new Set(), listed: false };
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
 * second send of an add (the page was killed, or the request timed out after
 * the server had answered it) could undo a check made since. The list is read
 * first, once per replay, and the add is not sent when it would change nothing
 * or would undo a later check: the text is open already, or it was checked by
 * somebody after this add was written. A checked item this replay checked
 * itself, or one checked before the add was written, is reopened as asked.
 */
async function replayAdd(fetchImpl, scope, entry, state) {
  if (!state.listed) {
    const read = await readList(fetchImpl, scope, state);
    if (read.verdict) return { kind: read.verdict };
  }
  const key = textKey(entry.text);
  const listedItem = state.byKey.get(key);
  if (listedItem && !listedItem.removed) {
    if (!listedItem.done) return { kind: 'sent' };
    const checkedAt = Date.parse(listedItem.done_at);
    if (!state.own.has(key) && Number.isFinite(checkedAt) && Number.isFinite(entry.at) && checkedAt > entry.at) return { kind: 'sent' };
  }
  const answer = await ask(fetchImpl, scope, 'POST', '/api/list', { text: entry.text, note: entry.note });
  if ((answer.status === 200 || answer.status === 201) && isItem(answer.data)) {
    remember(state, answer.data);
    state.own.add(key);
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
 * sent once more with the current version.
 */
async function replayToggle(fetchImpl, scope, entry, state, isHead) {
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
    const answer = await ask(fetchImpl, scope, 'POST', `/api/list/${id}/${wantDone ? 'check' : 'uncheck'}`, { version: version ?? 1 });
    if (answer.status === 200 && isItem(answer.data)) {
      remember(state, answer.data);
      state.own.add(textKey(answer.data.text));
      return { kind: 'sent' };
    }
    if (answer.status === 200) return { kind: 'retry' };
    if (answer.status !== 409 && answer.status !== 404) return { kind: judge(answer), reason: 'refused' };
    // A stale version, a removed item, or an item that is gone: read what is stored.
    const read = await readList(fetchImpl, scope, state);
    if (read.verdict) return { kind: read.verdict };
    const current = read.items.find(item => item.id === id);
    if (!current) return { kind: 'drop', reason: 'gone' };
    if (current.done === wantDone) return { kind: 'sent' };
    // The intent is sent again only while this entry is still the head of the queue: when another tab has taken it meanwhile, a late send would overrule what that tab wrote last.
    if (!(await isHead())) return { kind: 'skip' };
    version = current.version;
  }
  return { kind: 'drop', reason: 'changed' };
}

/**
 * Sends the queue of `scope` in order. `member` is the person on the page.
 * Resolves with `{ state, sent, dropped, left }`:
 *
 * - `state`: `done` (the queue is empty), `waiting` (an entry could not be
 *   answered, the rest stays), `busy` (another tab is sending it), `denied` (the server does not let this person
 *   in: the queue was cleared) or `empty` (there was nothing to ask).
 * - `sent`: how many entries the server answered and accepted.
 * - `dropped`: `[{ op, text, reason }]` for the entries the server refused or
 *   that no longer make sense; they are removed from the queue, and the page
 *   says so.
 * - `left`: how many entries still wait.
 *
 * `onStep(left)` is called after each entry that left the queue. An entry
 * leaves only after the server answered it, so a replay that is cut off (the
 * page closes, the network drops) repeats at most the entry it was on. A
 * check and an uncheck give the same result when repeated, and an add is
 * checked against the list first (see `replayAdd`).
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
async function replay({ storage, fetch: fetchImpl, scope, member, onStep }, beat) {
  const result = { state: 'empty', sent: 0, dropped: [], left: 0 };
  const state = replayState();
  for (;;) {
    const entries = await pendingOf(storage, scope, member);
    result.left = entries.length;
    if (!entries.length) {
      if (result.sent || result.dropped.length) result.state = 'done';
      return result;
    }
    if (!(await beat())) return { ...result, state: 'busy' };
    const [entry] = entries;
    const isHead = async () => (await pendingOf(storage, scope, member))[0]?.id === entry.id;
    const outcome = entry.op === 'add' ? await replayAdd(fetchImpl, scope, entry, state) : await replayToggle(fetchImpl, scope, entry, state, isHead);
    if (outcome.kind === 'denied') {
      await clearQueue(storage, scope);
      return { ...result, state: 'denied', left: 0 };
    }
    if (outcome.kind === 'retry') return { ...result, state: 'waiting' };
    // Another tab took the entry meanwhile: nothing to drop, read the queue again.
    if (outcome.kind === 'skip') continue;
    if (outcome.kind === 'sent') result.sent += 1;
    else result.dropped.push({ op: entry.op, text: entry.text, reason: outcome.reason ?? 'refused' });
    result.left = await dropEntry(storage, scope, member, entry.id);
    onStep?.(result.left);
  }
}

/** The texts of the dropped entries, each once, in order: what the one line names. */
export function droppedNames(dropped) {
  const names = new Map();
  for (const entry of dropped) if (!names.has(textKey(entry.text))) names.set(textKey(entry.text), entry.text);
  return [...names.values()];
}
