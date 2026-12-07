// The hand-over of a shared item. When another app shares a picture or a PDF
// to hushaut, the service worker (public/sw.js) receives it, keeps it in a
// cache of its own for this one hand-over and sends the person to the form
// for a new expense. The page takes it from there with `takeHandover`, which
// deletes it. The server never sees the file. The names below are written
// the same way in sw.js, which cannot import this file, and a test compares
// the two.

/** The cache that holds the hand-over. Its name does not start with `hushaut-`, so the worker's cleanup of old versions leaves it alone. */
export const HANDOVER_CACHE = 'handover-share';
/** Keys of the two entries. They are never fetched: a cache is only a keyed store here, and a full address of a name that cannot exist reads the same from the worker and from a page. */
export const HANDOVER_META = 'https://handover.invalid/meta';
export const HANDOVER_FILE = 'https://handover.invalid/file';
/** How long a hand-over stays: ten minutes. A shared item nobody opened is gone on the next start. */
export const HANDOVER_MAX_AGE_MS = 10 * 60 * 1000;

/** Whether a stored description is still fresh at `now` (milliseconds). */
const fresh = (meta, now) => Number.isFinite(meta?.at) && now - meta.at >= 0 && now - meta.at <= HANDOVER_MAX_AGE_MS;

/**
 * Takes the hand-over out of the cache storage `storage` and deletes it, in
 * every case. Resolves with `{ title, text, file }` (`file` is `{ name, type,
 * blob }` or null), or null when there is none, when it is older than ten
 * minutes, or when the browser refuses the cache.
 */
export async function takeHandover(storage, now) {
  try {
    if (!(await storage.has(HANDOVER_CACHE))) return null;
    const cache = await storage.open(HANDOVER_CACHE);
    const metaAnswer = await cache.match(HANDOVER_META);
    const meta = metaAnswer ? await metaAnswer.json() : null;
    const fileAnswer = meta?.file ? await cache.match(HANDOVER_FILE) : null;
    const blob = fileAnswer ? await fileAnswer.blob() : null;
    // Gone before anything is done with it, so a failing step cannot leave the file behind.
    await storage.delete(HANDOVER_CACHE);
    if (!fresh(meta, now)) return null;
    return {
      title: String(meta.title ?? ''),
      text: String(meta.text ?? ''),
      file: blob && meta.file ? { name: String(meta.file.name ?? ''), type: String(meta.file.type ?? ''), blob } : null,
    };
  } catch {
    try { await storage.delete(HANDOVER_CACHE); } catch { /* nothing more to do */ }
    return null;
  }
}

/** Deletes a hand-over that is older than ten minutes, or has no description. A fresh one stays for the page it was made for. */
export async function sweepHandover(storage, now) {
  try {
    if (!(await storage.has(HANDOVER_CACHE))) return;
    const answer = await (await storage.open(HANDOVER_CACHE)).match(HANDOVER_META);
    const meta = answer ? await answer.json() : null;
    if (!fresh(meta, now)) await storage.delete(HANDOVER_CACHE);
  } catch {
    try { await storage.delete(HANDOVER_CACHE); } catch { /* the browser refuses the cache: nothing is kept */ }
  }
}
