import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';
import { LANGUAGES, pickLanguage, t } from '../src/i18n/index.mjs';
import { loadTexts, mergeTexts } from '../src/i18n/merge.mjs';
import { ERROR_KEYS } from '../src/store/errors.mjs';

/** The {placeholders} of a text, sorted. */
const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

test('both language files have exactly the same keys and placeholders', () => {
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
  for (const key of Object.keys(de)) {
    assert.deepEqual(placeholders(de[key]), placeholders(en[key]), key);
    assert.ok(de[key].trim() && en[key].trim(), `${key} is not empty`);
  }
  assert.ok(Object.keys(de).length > 60);
});

test('both languages have the same feature files, and each file has the same keys in both', async () => {
  const dir = lang => join(import.meta.dirname, '..', 'src', 'i18n', lang);
  const files = readdirSync(dir('de')).sort();
  assert.deepEqual(files, readdirSync(dir('en')).sort());
  assert.ok(files.length >= 6);
  for (const file of files) {
    const [a, b] = await Promise.all(['de', 'en'].map(async lang => (await import(join(dir(lang), file))).default));
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), file);
  }
});

test('the same key in two files throws, and names the key and both files', () => {
  assert.deepEqual(mergeTexts([['a.mjs', { 'x.one': '1' }], ['b.mjs', { 'x.two': '2' }]]), { 'x.one': '1', 'x.two': '2' });
  assert.throws(() => mergeTexts([['a.mjs', { 'x.one': '1' }], ['b.mjs', { 'x.one': '2' }]]), /"x\.one".*a\.mjs.*b\.mjs/);
});

test('loadTexts merges the .mjs files of a folder in name order, and ignores the rest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hushaut-i18n-'));
  try {
    writeFileSync(join(dir, 'b.mjs'), "export default { 'b.key': 'B' };\n");
    writeFileSync(join(dir, 'a.mjs'), "export default { 'a.key': 'A' };\n");
    writeFileSync(join(dir, 'notes.txt'), 'not a text file');
    const texts = await loadTexts(pathToFileURL(`${dir}/`));
    assert.deepEqual(Object.keys(texts), ['a.key', 'b.key']);
    writeFileSync(join(dir, 'c.mjs'), "export default { 'a.key': 'again' };\n");
    await assert.rejects(loadTexts(pathToFileURL(`${dir}/`)), /"a\.key"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no text carries a dash, and the German ones address the person as du', () => {
  for (const [name, texts] of [['de', de], ['en', en]]) {
    for (const [key, text] of Object.entries(texts)) assert.doesNotMatch(text, /[\u2013\u2014]/, `${name} ${key}`);
  }
  // "Ihr seid quitt" is the plan's own sentence for two people who are even: the informal plural, not the polite form.
  assert.doesNotMatch(Object.values(de).join(' '), /\b(Sie|Ihre|Ihnen)\b|\bIhr\b(?! seid)/);
});

test('every key the code uses exists', () => {
  const used = new Set();
  const dir = join(import.meta.dirname, '..', 'src');
  // The dictionaries define the keys; reading them as source would make every key count as used.
  for (const file of readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.mjs') && !/^i18n[\\/](de|en)[\\/]/.test(f))) {
    const source = readFileSync(join(dir, file), 'utf8');
    for (const m of source.matchAll(/['"`]((?:frame|nav|amount|home|install|session|more|welcome|form|error|page|offline|people|members|profile|start|privacy|settle|export|admin|switch|cal|repeating|year|picture|budget|scan|list|close|chores|waste|notes|push|receipt|account)(?:\.[a-z_]+)+)['"`]/g)) if (!/\.(js|html)$/.test(m[1])) used.add(m[1]);
    // The expense part names its keys with a part of its own, and its error keys with two dots.
    for (const m of source.matchAll(/['"`]((?:expenses|error\.(?:expense|split|day|booking|version|ledger))(?:\.[a-z_]+)+)['"`]/g)) if (!/\.(js|html)$/.test(m[1])) used.add(m[1]);
    // The error pages build their keys from their kind: page.<kind>_title and _text.
    for (const m of source.matchAll(/`(page)\.\$\{kind\}_(title|text)`/g)) for (const kind of ['forbidden', 'admin_only', 'not_found', 'method', 'bad_request', 'server']) used.add(`${m[1]}.${kind}_${m[2]}`);
  }
  // Keys the code builds from a variable: the category and split mode names and the "by you" lines.
  for (const category of ['groceries', 'drinks', 'household', 'fixed', 'going_out', 'other']) used.add(`expenses.cat_${category}`);
  for (const mode of ['equal', 'percent', 'fixed']) used.add(`expenses.mode_${mode}`);
  for (const key of ['entered_by_you', 'changed_by_you', 'deleted_by_you']) used.add(`expenses.${key}`);
  for (const key of used) assert.ok(Object.hasOwn(de, key), `${key} is used but has no text`);
  // The store's refusals have three-part keys, which the pattern above cannot see: they are used by the store.
  for (const key of Object.keys(de)) assert.ok(used.has(key) || ERROR_KEYS.includes(key), `${key} has a text but nothing uses it`);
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

test('every key the store and the shared split module can refuse with has a text, in both languages', () => {
  assert.ok(ERROR_KEYS.length > 40);
  for (const key of ERROR_KEYS) {
    assert.ok(de[key]?.trim(), `${key} has no German text`);
    assert.ok(en[key]?.trim(), `${key} has no English text`);
    // A refusal says what to do, and a text that is only its key would show a gap as if it were an answer.
    assert.notEqual(de[key], key);
    assert.notEqual(en[key], key);
  }
});
