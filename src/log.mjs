// One line per event on stdout, where a pod's log is read. No logger library:
// a timestamp and the message are all the operator needs.

/** Prints `message` with an ISO timestamp in front. */
export function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}
