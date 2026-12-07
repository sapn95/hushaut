// A job that a timer runs must not take the process down. An error that
// escaped a setInterval callback would be an uncaught exception, and the pod
// would restart every hour for as long as the cause lasts.

/**
 * Wraps `job` so that an error is counted and logged, never thrown. The log
 * line holds the class of the error and the count, not its message: a
 * database error can name a path.
 */
export function contained(job, log, what) {
  let failures = 0;
  return () => {
    try {
      job();
    } catch (err) {
      failures += 1;
      log(`${what}: failed (${err?.name ?? 'Error'}), ${failures} failures since start`);
    }
  };
}
