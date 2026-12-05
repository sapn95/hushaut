// UI texts in German and English. A person's language is stored with them;
// before there is a person, the browser's Accept-Language decides.
import de from './de.mjs';
import en from './en.mjs';

/** The languages there are; the first is the default. */
export const LANGUAGES = ['de', 'en'];

const TEXTS = { de, en };

/**
 * The text for `key` in `language`, with `{name}` style placeholders filled
 * from `values`. An unknown language falls back to German; a key that does
 * not exist comes back as itself, so a gap is visible rather than blank.
 */
export function t(language, key, values = {}) {
  const table = Object.hasOwn(TEXTS, language) ? TEXTS[language] : TEXTS.de;
  const text = Object.hasOwn(table, key) ? table[key] : key;
  return text.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(values, name) ? String(values[name]) : whole));
}

/**
 * The best language for an Accept-Language header: the listed tag with the
 * highest q that is German or English (regional variants count), else German.
 */
export function pickLanguage(header) {
  let best = null;
  let bestQ = 0;
  for (const item of String(header ?? '').split(',')) {
    const [tag, ...params] = item.trim().split(';');
    const language = tag.trim().toLowerCase().split('-')[0];
    if (!LANGUAGES.includes(language)) continue;
    const q = params.map(p => /^\s*q\s*=\s*([\d.]+)\s*$/i.exec(p)).find(Boolean);
    const weight = q ? Number(q[1]) : 1;
    if (weight > bestQ) {
      best = language;
      bestQ = weight;
    }
  }
  return best ?? LANGUAGES[0];
}
