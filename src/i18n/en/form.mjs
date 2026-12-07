// What a page script says when a call does not go through, and the notice
// for a session that ended. The server puts these texts into data attributes.
export default {
  'form.network': 'No connection. Please try again.',
  'form.timeout': 'No answer received. It is unclear whether this was saved. Check the list or send it again.',
  'form.server': 'Something went wrong on the server. Try again later.',
  // Follows "For example 18.40." under the amount field. money.js refuses "18." and ".5", so the hint says what it reads.
  'form.amount_hint': '18 or 0,50 work too.',
  'session.expired': 'Session expired.',
  'session.reload': 'Reload',
};
