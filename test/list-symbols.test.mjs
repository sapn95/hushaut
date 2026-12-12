// The symbol of a shopping list item: the fixed map from German and English
// words to a dozen groups, the longest keyword winning, and the drawings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEUTRAL_SYMBOL, SYMBOL_GROUPS, SYMBOL_PATHS, symbolOf } from '../public/lib/list-symbols.js';

test('there are about a dozen groups, each with a drawing, and the neutral one is last', () => {
  assert.deepEqual(SYMBOL_GROUPS, ['produce', 'bread', 'dairy', 'meat', 'drinks', 'frozen', 'pantry', 'household', 'hygiene', 'pets', 'other']);
  assert.equal(NEUTRAL_SYMBOL, 'other');
  assert.deepEqual(Object.keys(SYMBOL_PATHS).toSorted(), [...SYMBOL_GROUPS].toSorted());
  for (const [group, inner] of Object.entries(SYMBOL_PATHS)) {
    assert.match(inner, /^(?:<(?:path|circle|rect) [^<>]*><\/(?:path|circle|rect)>)+$/, `${group} is plain shapes: no script, no fill, no style`);
    assert.doesNotMatch(inner, /fill|style|href|script/i, group);
  }
});

test('words in German and English give their group, in any case and at the end of a longer word', () => {
  const cases = {
    produce: ['Äpfel', 'apples', 'Tomaten', 'banana', 'Rüebli', 'Gemüse'],
    bread: ['Brot', 'Toastbrot', 'bread rolls', 'Gipfeli'],
    dairy: ['Milch', 'Vollmilch', 'oat milk', 'Eier', 'EGGS', 'Butter', 'Käse'],
    meat: ['Poulet', 'Hackfleisch', 'salmon', 'Lachs'],
    drinks: ['Mineralwasser', 'beer', 'Tee', 'Kaffee', 'Cola Zero'],
    frozen: ['Tiefkühlerbsen', 'ice cream', 'Glace', 'Pommes'],
    pantry: ['Mehl', 'rice', 'Spaghetti', 'Olivenöl', 'Erdnussbutter', 'Ketchup'],
    household: ['Spülmittel', 'Küchenpapier', 'batteries', 'Toilettenpapier'],
    hygiene: ['Zahnpasta', 'shampoo', 'Duschgel', 'Deo'],
    pets: ['Katzenfutter', 'dog food', 'Hundefutter'],
  };
  for (const [group, texts] of Object.entries(cases)) for (const text of texts) assert.equal(symbolOf(text), group, text);
});

test('the longest keyword wins, a short keyword is a whole word only, and an unknown text is neutral', () => {
  assert.equal(symbolOf('Erdnussbutter'), 'pantry', 'erdnussbutter is longer than butter');
  assert.equal(symbolOf('Brot, Käse'), 'bread', 'two parts with a keyword of one length: the group that comes first in the map wins, always');
  assert.equal(symbolOf('Käse und Brot'), 'bread');
  assert.equal(symbolOf('Käse and Brot'), 'bread');
  assert.equal(symbolOf('Butter, Spaghetti'), 'pantry', 'the longer keyword of two parts');
  assert.equal(symbolOf('Ice tea'), 'drinks');
  assert.equal(symbolOf('Eistee'), 'drinks');
  // "ei" must not be in "Seife" or "Reis": a keyword of fewer than four letters is the whole word.
  assert.equal(symbolOf('Seife'), 'hygiene');
  assert.equal(symbolOf('Zei'), 'other');
  assert.equal(symbolOf('Example_Zzz'), 'other');
  assert.equal(symbolOf(''), 'other');
  assert.equal(symbolOf('   '), 'other');
  assert.equal(symbolOf(undefined), 'other');
});

test('every text gets a group that has a drawing: the empty text, an unknown one and every keyword', () => {
  // The page calls symbolOf for each stored item and for the empty template; a group with no drawing would leave a `<use>` that points nowhere.
  for (const text of ['', ' ', 'Example_Zzz', '123', ',', 'und', '\u{1F34E}', 'x'.repeat(80)]) assert.ok(Object.hasOwn(SYMBOL_PATHS, symbolOf(text)), `symbolOf(${JSON.stringify(text)})`);
  assert.equal(symbolOf(''), NEUTRAL_SYMBOL);
  assert.equal(symbolOf('Example_Zzz'), NEUTRAL_SYMBOL);
  for (const group of SYMBOL_GROUPS) assert.ok(Object.hasOwn(SYMBOL_PATHS, group), group);
  // One text per group, and a frozen word in a compound: whatever comes back is drawn.
  for (const text of ['Äpfel', 'Brot', 'Milch', 'Poulet', 'Wasser', 'Tiefkühlerbsen', 'Mehl', 'Spülmittel', 'Zahnpasta', 'Katzenfutter']) assert.ok(Object.hasOwn(SYMBOL_PATHS, symbolOf(text)), text);
});

test('the same text gives the same group however it is written: normalised and case folded', () => {
  assert.equal(symbolOf('ÄPFEL'), symbolOf('äpfel'));
  assert.equal(symbolOf('Äpfel'), 'produce', 'a letter and its accent as two characters');
});

test('the head of the text decides, not a word that only sits in it: a compound is what its end says', () => {
  // The review's list of silly matches: a modifier in front of the noun, or a keyword inside an unrelated word.
  const neutralOrRight = {
    other: ['Wasserkocher', 'Wasserfarben', 'Kaffeefilter', 'Eierteigwaren', 'Example_Zzz'],
    drinks: ['Orangensaft', 'Orange juice', 'Pineapple juice', 'Ginger ale', 'Ginger beer', 'Teebeutel'],
    pantry: ['Salatsauce', 'Tomatenmark', 'Tomato paste', 'Paprikachips', 'Peanut butter', 'Egg noodles', 'Coconut milk', 'Cream of tartar', 'Water chestnuts', 'Pea protein', 'Black pepper', 'Pizza', 'Granola', 'Popcorn', 'Corn', 'Pizzateig', 'Sesamöl'],
    produce: ['Butternut squash', 'Sugar snap peas', 'Thymian', 'Kraeuter', 'Bell pepper', 'Erdbeeren', 'Kartoffeln'],
    hygiene: ['Hand cream', 'Sunscreen'],
    household: ['Gift wrap', 'Dish soap', 'Wine glasses', 'Paper towels', 'Aluminium foil', 'Bleach', 'Holzkohle'],
    frozen: ['Eiswuerfel', 'Ice cubes', 'Frozen peas', 'Tiefkühlpizza'],
    dairy: ['Kaffeerahm'],
  };
  for (const [group, texts] of Object.entries(neutralOrRight)) for (const text of texts) assert.equal(symbolOf(text), group, text);
});

test('the last word with a keyword is the head, so a quantity or a trailing word does not hide it', () => {
  assert.equal(symbolOf('Milch 2 Liter'), 'dairy');
  assert.equal(symbolOf('Milk (2 l)'), 'dairy');
  assert.equal(symbolOf('cola zero'), 'drinks');
  assert.equal(symbolOf('Eier x10'), 'dairy');
  assert.equal(symbolOf('Example_Milch 1l'), 'dairy');
});
