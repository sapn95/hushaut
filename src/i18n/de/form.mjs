// What a page script says when a call does not go through, and the notice
// for a session that ended. The server puts these texts into data attributes.
export default {
  'form.network': 'Keine Verbindung. Versuche es nochmals.',
  'form.timeout': 'Keine Antwort erhalten. Es ist unklar, ob es gespeichert wurde. Prüfe die Liste oder sende es nochmals.',
  'form.server': 'Auf dem Server ist ein Fehler passiert. Versuche es später nochmals.',
  // Follows "For example 18.40." under the amount field. money.js refuses "18." and ".5", so the hint says what it reads.
  'form.amount_hint': 'Auch 18 oder 0,50 geht.',
  'session.expired': 'Sitzung abgelaufen.',
  'session.reload': 'Neu laden',
};
