// What the ledger refuses with: the texts for every key in ERROR_KEYS of
// src/store/errors.mjs that the other text files do not hold. A text says what
// to do. A test checks that no key of that list is left without one.
export default {
  // members
  'error.name_chars': 'Der Name muss einen Buchstaben oder eine Ziffer enthalten und darf keine Richtungs- oder unsichtbaren Zeichen enthalten.',
  'error.name_taken': 'Eine Person mit diesem Namen gibt es schon. Wähle einen anderen Namen.',
  'error.member.has_sign_in': 'Ein Administrator muss zuerst die Anmeldung entfernen, dann kann die Person entfernt werden.',
  'error.member.email': 'Diese Adresse ist nicht gültig. Melde dich mit einer anderen Adresse an.',
  'error.member.has_bookings': 'Diese Person kommt in Buchungen oder im Startsaldo vor und lässt sich nicht entfernen.',
  'error.household.name': 'Gib dem Haushalt einen Namen mit 1 bis 40 Zeichen.',
  'error.member.role': 'Wähle eine Rolle: Administrator oder Mitglied.',
  'error.member.self': 'Das kannst du bei dir selbst nicht tun. Bitte einen anderen Administrator.',
  'error.admin.last': 'Der Haushalt braucht mindestens einen aktiven Administrator mit Anmeldung. Mach zuerst jemand anderen zum Administrator.',
  // every write that takes a version
  'error.version.missing': 'Die Version fehlt. Lade die Seite neu und versuche es nochmals.',
  'error.version.stale': 'Das wurde inzwischen geändert. Lade die Seite neu und prüfe die Änderung.',
  // The refusals of an expense, a split and a settlement have their texts
  // with the pages that show them: expenses.mjs and money.mjs.
  // bookings in general
  'error.booking.client_id': 'Die Buchung hat keine gültige Kennung. Lade die Seite neu und versuche es nochmals.',
  'error.booking.saved_before': 'Dieser Eintrag wurde schon gespeichert, mit anderen Angaben. Lade die Seite neu und prüfe, was gespeichert ist.',
  'error.day.invalid': 'Wähle ein Datum, das es gibt.',
  'error.day.closed': 'Dieser Tag liegt in einem abgeschlossenen Monat. Wähle einen späteren Tag.',
  'error.day.future': 'Dieser Tag liegt zu weit in der Zukunft. Wähle heute oder einen früheren Tag.',
  // start balance
  'error.start.month': 'Wähle einen Monat im Format JJJJ-MM, zum Beispiel 2026-12.',
  'error.start.balances': 'Gib für jede Person einen Betrag ein. Die Beträge müssen ganze Rappen sein.',
  'error.start.sum': 'Die Beträge müssen zusammen 0 ergeben: Was die einen schulden, bekommen die anderen.',
  'error.start.locked': 'Ein Monat wurde schon abgeschlossen. Um Startmonat oder Startsaldo zu ändern, mach den Abschluss auf der Seite Monatsabschluss rückgängig.',
  'error.start.future': 'Der Startmonat darf nicht nach dem laufenden Monat liegen.',
  'error.start.past': 'Der Startmonat darf höchstens 24 Monate vor dem laufenden Monat liegen.',
  'error.start.after_booking': 'Es gibt schon Buchungen vor diesem Monat. Wähle den Monat der ersten Buchung oder einen früheren.',
  // reads
};
