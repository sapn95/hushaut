// The texts of the refusals the event store gives. The texts of the calendar
// pages live with the pages.
export default {
  'error.event.title': 'Schreibe einen Titel mit 1 bis 80 Zeichen.',
  'error.event.place': 'Der Ort darf bis zu 80 Zeichen haben.',
  'error.event.note': 'Die Notiz darf bis zu 200 Zeichen haben.',
  'error.event.day': 'Gib echte Tage zwischen 2000 und 2099 an, zum Beispiel 05.04.2026.',
  'error.event.span': 'Der letzte Tag darf nicht vor dem ersten liegen, und ein Termin dauert höchstens 62 Tage nach seinem ersten Tag.',
  'error.event.time': 'Gib beide Zeiten als Stunden und Minuten an, zum Beispiel 18:30, oder keine für einen ganztägigen Termin.',
  'error.event.time_order': 'An einem einzelnen Tag muss das Ende nach dem Anfang liegen.',
  'error.event.recurrence': 'Wähle keine, wöchentlich, monatlich oder jährlich.',
  'error.event.until': 'Die letzte Wiederholung muss ein echter Tag am oder nach dem ersten Tag sein, und nur ein wiederkehrender Termin hat eine.',
  'error.event.repeat_span': 'Ein wiederkehrender Termin dauert höchstens 7 Tage, damit er sich nicht mit seiner nächsten Runde überschneidet.',
  'error.event.members': 'Wähle jede Person höchstens einmal, bis zu 12, aus denen, die im Haushalt sind.',
  'error.event.window': 'Frage höchstens 62 Tage auf einmal ab, und der erste Tag darf nicht nach dem letzten liegen.',
  'error.event.deleted': 'Dieser Termin ist gelöscht. Stelle ihn zuerst wieder her.',
  'error.event.not_deleted': 'Dieser Termin ist nicht gelöscht.',
  'error.event.category': 'Wähle eine der Arten: Termin, Ausgang, Haushalt, Stadt, Feiertag oder Sonstiges.',
  'error.event.reason': 'Der Grund darf bis zu 40 Zeichen haben.',
  'error.event.skip_day': 'Nur ein Tag, an dem sich ein wiederkehrender Termin wiederholt, kann ausfallen.',
  'error.event.skip_limit': 'Ein Termin kann höchstens 400 ausgefallene Tage haben.',
  'error.event.skipped': 'Dieser Tag fällt schon aus.',
  'error.event.not_skipped': 'Dieser Tag fällt nicht aus.',
};
