import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { ESLint } from 'eslint';

const ROOT = join(import.meta.dirname, '..');
// The two modules that run in the browser and on the server. The other files
// in public/lib (the API client, the form helper) use the DOM and are not
// bound by these rules.
const SHARED = ['public/lib/money.js', 'public/lib/period.js', 'public/lib/repeat.js', 'public/lib/split.js', 'public/lib/subscribe.js', 'public/lib/qrbill.js', 'public/lib/qrcode.js', 'public/lib/list.js', 'public/lib/list-meta.js', 'public/lib/list-symbols.js', 'public/lib/offline-queue.js'];
const read = file => readFileSync(join(ROOT, file), 'utf8');

test('the shared modules import nothing from node: and name no DOM object or Node global', () => {
  for (const file of SHARED) {
    const source = read(file);
    for (const [, specifier] of source.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)) {
      assert.match(specifier, /^\.\//, `${file} imports ${specifier}, and only a sibling may be imported`);
    }
    assert.doesNotMatch(source, /\bnode:/, file);
    assert.doesNotMatch(source, /\b(?:document|window|localStorage|sessionStorage|navigator|process|Buffer|require|globalThis)\b/, file);
    assert.doesNotMatch(source, /\bimport\s*\(/, `${file} has no dynamic import`);
  }
});

test('the shared modules do not depend on the server: no file of src/ and no sibling beyond the two', () => {
  const siblings = new Set(SHARED.map(file => `./${file.split('/').pop()}`));
  for (const file of SHARED) {
    for (const [, specifier] of read(file).matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)) assert.ok(siblings.has(specifier), `${file}: ${specifier}`);
  }
});

test('eslint refuses a node: import, a Node global and a DOM global in the two shared files, and nowhere it should not', async () => {
  const eslint = new ESLint({ cwd: ROOT });
  const lint = async (file, text) => (await eslint.lintText(text, { filePath: join(ROOT, file) }))[0].messages.map(m => m.ruleId);
  const bad = [
    ["import { readFileSync } from 'node:fs';\nexport const x = readFileSync;\n", 'no-restricted-imports'],
    ['export const x = process.env;\n', 'no-undef'],
    ['export const x = Buffer.from("a");\n', 'no-undef'],
    ['export const x = document.title;\n', 'no-undef'],
    ['export const x = window.location;\n', 'no-undef'],
    ['export const x = console.log;\n', 'no-undef'],
  ];
  for (const file of SHARED) {
    for (const [text, rule] of bad) assert.ok((await lint(file, text)).includes(rule), `${file}: ${text}`);
    assert.deepEqual(await lint(file, 'export const x = Intl.NumberFormat;\n'), [], 'Intl exists in both places');
  }
  // The block names the two files only: another script in public/lib may use the DOM.
  assert.deepEqual(await lint('public/lib/api.js', 'export const x = document.title;\n'), []);
  assert.deepEqual(await lint('public/lib/api.js', "import { readFileSync } from 'node:fs';\nexport const x = readFileSync;\n"), []);
});

test('the shared modules run in a context with no host object at all, and agree with what Node runs', async () => {
  // Both files go into one script, minus their export and import keywords, and
  // run in a fresh context that holds the language's own objects and nothing
  // else: no process, no console, no require, no document. A reference to any
  // of those would throw here, and the results must match the real import.
  const strip = source => source.replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const script = `${strip(read('public/lib/money.js'))}\n${strip(read('public/lib/period.js'))}\n${strip(read('public/lib/split.js'))}\n({ parseAmount, formatAmount, formatSigned, computeShares, normalizeSplit, effectFor, normalizePeriod, periodDays, daysInStay });`;
  const bare = vm.runInNewContext(script, Object.create(null));
  assert.deepEqual(Object.keys(bare).sort(), ['computeShares', 'daysInStay', 'effectFor', 'formatAmount', 'formatSigned', 'normalizePeriod', 'normalizeSplit', 'parseAmount', 'periodDays']);
  const money = await import('../public/lib/money.js');
  const split = await import('../public/lib/split.js');
  const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));
  for (const text of ['23.15', "1'234.55", '1.234,55', '1.234', '', '100000.01']) same(bare.parseAmount(text), money.parseAmount(text));
  for (const rappen of [0, 5, -1157, 1234550]) {
    same(bare.formatAmount(rappen), money.formatAmount(rappen));
    same(bare.formatSigned(rappen), money.formatSigned(rappen));
  }
  const input = { amount: 2315, paidBy: 2, split: { mode: 'percent', members: [2, 1], percent: { 1: 40, 2: 60 } } };
  same(bare.computeShares(input), split.computeShares(input));
  same(bare.computeShares(input).shares, [{ member: 1, amount: 926 }, { member: 2, amount: 1389 }]);
  const stays = { 1: { moved_in: null, moved_out: null }, 2: { moved_in: '2026-10-01', moved_out: null } };
  const forYear = { amount: 77700, paidBy: 1, split: { mode: 'equal', members: [1, 2] }, period: { from: '2026-04-05', to: '2027-04-04' }, stays };
  same(bare.computeShares(forYear), split.computeShares(forYear));
  same(bare.computeShares(forYear).shares.map(share => share.days), [365, 186]);
  const period = await import('../public/lib/period.js');
  same(bare.normalizePeriod({ from: '2026-04-05', to: '2027-04-04' }), period.normalizePeriod({ from: '2026-04-05', to: '2027-04-04' }));
  same(bare.periodDays(forYear.period), 365);
  same(bare.daysInStay(forYear.period, stays[2]), 186);
  same(bare.normalizeSplit({ mode: 'equal', members: [2, 1] }), split.normalizeSplit({ mode: 'equal', members: [2, 1] }));
  same(bare.effectFor(2, { amount: 2315, paidBy: 2, shares: bare.computeShares(input).shares }), 926);
});
