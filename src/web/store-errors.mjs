// What a thrown error means for the answer. The store's errors
// (src/store/errors.mjs, from the ledger work) are told apart here by the
// name of their class and by their fields, and not by importing the classes:
// the web layer then does not depend on the store's module, and a test can
// throw a small fake with the same name and fields. The names and fields are
// the contract (plan, 5.3).

/** The class name of whatever was thrown, as far as it is safe to print. */
export function className(err) {
  const name = err?.constructor?.name;
  return typeof name === 'string' && /^[A-Za-z0-9_$]{1,60}$/.test(name) ? name : typeof err === 'object' ? 'Object' : typeof err;
}

const KEY = /^error\.[a-z0-9_.]+$/;
const FIELD = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * The text keys of the 0.1.1 member store, whose ConflictError names a field
 * and no key yet.
 */
const LEGACY_CONFLICT = { short: 'error.short_taken', email: 'error.member_exists' };

/**
 * Turns a store error into `{ status, key, field, current }`, `{ status: 404,
 * missing: true }` for NotFoundError, or null for an error that is not one of
 * theirs (or one with a key or field that does not look like a text key or a
 * field name, which is treated as a bug and not as an answer).
 */
export function mapStoreError(err) {
  switch (className(err)) {
    case 'ValidationError':
      return KEY.test(err.key) && FIELD.test(err.field) ? { status: 400, key: err.key, field: err.field } : null;
    case 'ConflictError': {
      const key = err.key ?? LEGACY_CONFLICT[err.field];
      return KEY.test(key) && FIELD.test(err.field) ? { status: 409, key, field: err.field } : null;
    }
    case 'LockedError':
      return KEY.test(err.key) && FIELD.test(err.field) ? { status: 423, key: err.key, field: err.field } : null;
    case 'StaleError':
      return Number.isSafeInteger(err.current) && err.current >= 0 ? { status: 409, key: 'error.stale', field: 'version', current: err.current } : null;
    case 'NotFoundError':
      return { status: 404, missing: true };
    default:
      return null;
  }
}
