// The texts of one language live in one file per feature (de/<feature>.mjs).
// They are merged into one table here. A key that two files both define would
// let the later file win by accident, so it stops the start instead.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Merges `[name, texts]` pairs into one object. Throws when a key is defined
 * twice, naming the key and both files.
 */
export function mergeTexts(files) {
  const merged = {};
  const owner = new Map();
  for (const [name, texts] of files) {
    for (const [key, text] of Object.entries(texts)) {
      if (owner.has(key)) throw new Error(`text key "${key}" is defined in ${owner.get(key)} and in ${name}`);
      owner.set(key, name);
      merged[key] = text;
    }
  }
  return merged;
}

/**
 * Reads every .mjs file of a directory (a file URL ending in a slash) and
 * merges them, in name order. A feature adds its texts by adding a file, so
 * two builders never edit the same line.
 */
export async function loadTexts(dir) {
  const names = readdirSync(fileURLToPath(dir)).filter(name => name.endsWith('.mjs')).sort();
  const files = await Promise.all(names.map(async name => [name, (await import(new URL(name, dir).href)).default]));
  return mergeTexts(files);
}
