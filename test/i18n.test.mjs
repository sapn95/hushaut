import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';
import { LANGUAGES, pickLanguage, t } from '../src/i18n/index.mjs';

/** The {placeholders} of a text, sorted. */
const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

test('both language files have exactly the same keys and placeholders', () => {
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
  for (const key of Object.keys(de)) {
    assert.deepEqual(placeholders(de[key]), placeholders(en[key]), key);
    assert.ok(de[key].trim() && en[key].trim(), `${key} is not empty`);
  }
  assert.ok(Object.keys(de).length > 20);
});

test('no text carries a dash, and the German ones address the person as du', () => {
  for (const [name, texts] of [['de', de], ['en', en]]) {
    for (const [key, text] of Object.entries(texts)) assert.doesNotMatch(text, /[\u2013\u2014]/, `${name} ${key}`);
  }
  assert.doesNotMatch(Object.values(de).join(' '), /\b(Sie|Ihre|Ihnen|Ihr)\b/);
});

test('every key the code uses exists', () => {
  const used = new Set();
  const dir = join(import.meta.dirname, '..', 'src');
  for (const file of readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.mjs'))) {
    const source = readFileSync(join(dir, file), 'utf8');
    for (const m of source.matchAll(/['"`]((?:home|install|session|welcome|error|offline)\.[a-z_]+)['"`]/g)) if (!/\.(js|html)$/.test(m[1])) used.add(m[1]);
  }
  for (const key of used) assert.ok(Object.hasOwn(de, key), `${key} is used but has no text`);
  for (const key of Object.keys(de)) assert.ok(used.has(key), `${key} has a text but nothing uses it`);
});

test('t fills placeholders, falls back to German for an unknown language, and shows a missing key as itself', () => {
  assert.equal(t('de', 'home.hello', { name: 'Luca' }), 'Hallo Luca');
  assert.equal(t('en', 'home.hello', { name: 'Mara' }), 'Hello Mara');
  assert.equal(t('fr', 'home.hello', { name: 'Luca' }), 'Hallo Luca');
  assert.equal(t('de', 'no.such.key'), 'no.such.key');
  assert.equal(t('de', 'home.hello'), 'Hallo {name}', 'a missing value stays visible');
  assert.equal(t('constructor', 'home.hello', { name: 'x' }), 'Hallo x');
  assert.equal(t('de', 'toString'), 'toString');
  assert.equal(t('en', 'home.hello', { name: '$&' }), 'Hello $&', 'replacement patterns in a value are not interpreted');
});

test('pickLanguage takes the best listed language of the two, and German when there is none', () => {
  assert.deepEqual(LANGUAGES, ['de', 'en']);
  const cases = [
    [undefined, 'de'], ['', 'de'], ['*', 'de'], ['fr-CH, fr;q=0.9', 'de'],
    ['en', 'en'], ['en-GB,en;q=0.9,de;q=0.8', 'en'], ['de-CH,de;q=0.9,en;q=0.5', 'de'],
    ['fr, en;q=0.4, de;q=0.6', 'de'], ['de;q=0.3, en;q=0.7', 'en'], ['EN-us', 'en'],
    ['de;q=0, en;q=0', 'de'], ['en;q=abc', 'en'],
  ];
  for (const [header, expected] of cases) assert.equal(pickLanguage(header), expected, String(header));
});
