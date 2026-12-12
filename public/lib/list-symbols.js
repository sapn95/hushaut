// The small symbol of a shopping list item: a fixed map from words (German
// and English) to about a dozen groups, and the drawing of each group. It runs
// in the browser and on the server, so a row that the server wrote and a row
// that the script made show the same symbol. No Node and no DOM names in here.
//
// The match is on the head of the text, the part that says what it is, not on
// any word it contains. A German compound has its head at the end ("Vollmilch"
// is milk, "Wasserkocher" is not water), so a keyword counts when a word ends
// with it, with a plural ending allowed ("Tomaten"). In English the head is the
// last word that holds a keyword ("orange juice" is juice, "cola zero" is
// cola). A keyword of two words ("peanut butter") must end the text as written.
// A keyword under four letters must be the whole word, or "ei" would be in
// every second German word. Several parts ("Brot, Käse", "Brot und Käse") each
// have a head and the longest keyword wins. Texts that no keyword matches get
// the neutral symbol: a wrong picture is worse than none.
import { textKey } from './list.js';

/** The symbol of a text that no keyword matches. */
export const NEUTRAL_SYMBOL = 'other';

/**
 * The keywords of each group, lower case. The order of the groups is the
 * tie-break for two keywords of the same length.
 */
const KEYWORDS = Object.freeze({
  produce: ['apfel', 'äpfel', 'apple', 'birne', 'pear', 'banane', 'banana', 'orange', 'zitrone', 'lemon', 'limette', 'lime', 'traube', 'grape', 'beere', 'berry', 'berries', 'kirsche', 'cherry', 'cherries', 'pfirsich', 'peach', 'melone', 'melon', 'mango', 'ananas', 'pineapple', 'avocado', 'tomate', 'tomato', 'gurke', 'cucumber', 'salat', 'salad', 'lettuce', 'rüebli', 'karotte', 'carrot', 'kartoffel', 'potato', 'zwiebel', 'onion', 'knoblauch', 'garlic', 'lauch', 'leek', 'peperoni', 'paprika', 'zucchini', 'courgette', 'aubergine', 'eggplant', 'broccoli', 'brokkoli', 'blumenkohl', 'cauliflower', 'spinat', 'spinach', 'pilz', 'champignon', 'mushroom', 'kohl', 'cabbage', 'fenchel', 'fennel', 'sellerie', 'celery', 'kürbis', 'pumpkin', 'radiesli', 'radish', 'basilikum', 'basil', 'petersilie', 'parsley', 'schnittlauch', 'chive', 'ingwer', 'ginger', 'gemüse', 'vegetable', 'veggie', 'obst', 'fruit', 'früchte', 'pea', 'peas', 'erbsen', 'squash', 'thymian', 'thyme', 'kräuter', 'kraeuter', 'herbs', 'herb', 'bell pepper', 'paprikaschote', 'mais', 'chestnut'],
  bread: ['brot', 'bread', 'brötchen', 'bun', 'buns', 'semmel', 'weggli', 'bürli', 'gipfeli', 'croissant', 'zopf', 'toast', 'baguette', 'bagel', 'tortilla', 'wrap', 'wraps', 'kuchen', 'cake', 'torte', 'gebäck', 'pastry'],
  dairy: ['milch', 'milk', 'joghurt', 'yogurt', 'yoghurt', 'quark', 'rahm', 'cream', 'obers', 'butter', 'käse', 'cheese', 'mozzarella', 'parmesan', 'feta', 'gruyère', 'gruyere', 'emmentaler', 'raclette', 'skyr', 'ei', 'eier', 'egg', 'eggs'],
  meat: ['fleisch', 'meat', 'poulet', 'chicken', 'huhn', 'hähnchen', 'pute', 'turkey', 'rind', 'beef', 'schwein', 'pork', 'hack', 'mince', 'wurst', 'sausage', 'cervelat', 'schinken', 'ham', 'speck', 'bacon', 'salami', 'steak', 'lamm', 'lamb', 'kalb', 'veal', 'schnitzel', 'geschnetzeltes', 'fisch', 'fish', 'lachs', 'salmon', 'thon', 'tuna', 'forelle', 'trout', 'crevetten', 'shrimp', 'shrimps', 'prawn', 'prawns', 'garnelen'],
  drinks: ['wasser', 'water', 'mineral', 'sprudel', 'cola', 'fanta', 'saft', 'juice', 'sirup', 'syrup', 'limonade', 'lemonade', 'bier', 'beer', 'wein', 'wine', 'prosecco', 'champagner', 'sekt', 'whisky', 'vodka', 'gin', 'rum', 'schnaps', 'kaffee', 'coffee', 'espresso', 'tee', 'tea', 'eistee', 'icetea', 'energy', 'getränk', 'drink', 'smoothie', 'ale', 'ginger ale', 'teebeutel', 'tea bag'],
  frozen: ['tiefkühl', 'frozen', 'tk', 'glace', 'gelato', 'sorbet', 'eis', 'eiscreme', 'icecream', 'ice cream', 'pommes', 'fries', 'fischstäbli', 'fischstäbchen', 'eiswürfel', 'eiswuerfel', 'ice cube'],
  pantry: ['mehl', 'flour', 'zucker', 'sugar', 'salz', 'salt', 'pfeffer', 'öl', 'olivenöl', 'rapsöl', 'sonnenblumenöl', 'oil', 'essig', 'vinegar', 'nudeln', 'pasta', 'spaghetti', 'penne', 'reis', 'rice', 'couscous', 'quinoa', 'haferflocken', 'oats', 'müesli', 'muesli', 'cereal', 'cornflakes', 'konfi', 'jam', 'marmelade', 'honig', 'honey', 'nutella', 'schoggi', 'schokolade', 'chocolate', 'guetzli', 'cookie', 'cookies', 'biscuit', 'chips', 'snack', 'nuss', 'erdnuss', 'peanut', 'nüsse', 'nut', 'nuts', 'mandel', 'almond', 'linsen', 'lentil', 'bohnen', 'beans', 'kichererbsen', 'chickpea', 'dose', 'canned', 'passata', 'sauce', 'sosse', 'ketchup', 'senf', 'mustard', 'mayo', 'bouillon', 'brühe', 'gewürz', 'spice', 'curry', 'backpulver', 'hefe', 'yeast', 'vanille', 'kakao', 'cocoa', 'tofu', 'hummus', 'erdnussbutter', 'peanut butter', 'coconut milk', 'kokosmilch', 'noodles', 'pizza', 'granola', 'popcorn', 'corn', 'pepper', 'paste', 'tomatenmark', 'teig', 'dough', 'protein', 'cream of tartar', 'chestnuts', 'kastanien', 'sesamöl', 'kokosöl'],
  household: ['spülmittel', 'dishwasher', 'reiniger', 'cleaner', 'waschmittel', 'waschpulver', 'detergent', 'weichspüler', 'kehrichtsack', 'abfallsack', 'müllbeutel', 'küchenpapier', 'haushaltpapier', 'alufolie', 'backpapier', 'frischhaltefolie', 'schwamm', 'sponge', 'glühbirne', 'bulb', 'batterie', 'battery', 'kerze', 'candle', 'wc-papier', 'toilettenpapier', 'klopapier', 'toilet', 'entkalker', 'kohle', 'foil', 'towel', 'bleach', 'bleiche', 'javelwasser', 'gift wrap', 'dish soap', 'glas', 'gläser', 'glass', 'glasses', 'putzmittel', 'putztuch', 'geschirrspültabs', 'spültabs'],
  hygiene: ['zahnpasta', 'toothpaste', 'zahnbürste', 'toothbrush', 'zahnseide', 'floss', 'shampoo', 'duschgel', 'shower', 'seife', 'soap', 'deo', 'deodorant', 'handcreme', 'sonnencreme', 'sunscreen', 'lotion', 'razor', 'tampon', 'windel', 'diaper', 'nappy', 'taschentücher', 'tissues', 'wattestäbchen', 'parfum', 'perfume', 'pflaster', 'plaster', 'haarspray', 'conditioner', 'ibuprofen', 'paracetamol', 'vitamin', 'hand cream', 'face cream', 'sun cream', 'rasierschaum', 'rasierer', 'rasierklingen'],
  pets: ['katze', 'cat', 'hund', 'dog', 'futter', 'tierfutter', 'litter', 'leckerli', 'vogelfutter'],
});

/** The groups, in the order of the map, and the neutral one last. */
export const SYMBOL_GROUPS = Object.freeze([...Object.keys(KEYWORDS), NEUTRAL_SYMBOL]);

/**
 * The drawing of each group: the inside of a 24 by 24 stroked SVG, in the
 * house style of the icons (no fill, round ends, no colour of its own).
 */
export const SYMBOL_PATHS = Object.freeze({
  produce: '<path d="M12 8.5c-2.2-2-6.5-1-6.5 4 0 4 3 8 6.5 8s6.5-4 6.5-8c0-5-4.3-6-6.5-4z"></path><path d="M12 8.5c0-2 1-4 3-5"></path>',
  bread: '<path d="M5 11a4 4 0 0 1 2.5-7h9A4 4 0 0 1 19 11v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z"></path><path d="M9.5 11.5v3M14.5 11.5v3"></path>',
  dairy: '<path d="M8 3h8l2 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7z"></path><path d="M6 7h12M9 13h6"></path>',
  meat: '<circle cx="14.5" cy="9.5" r="5.5"></circle><path d="M10.6 13.4 5.8 18.2"></path><path d="M4 16.6a2 2 0 0 0 0 2.8 2 2 0 0 0 2.8 0"></path><path d="M14 7.2a3 3 0 0 0-2.3 2.3"></path>',
  drinks: '<path d="M10 3h4M10.5 3v4L8.5 10v10a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1V10l-2-3V3"></path><path d="M8.5 14h7"></path>',
  frozen: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"></path><path d="m9.5 4.5 2.5 2 2.5-2M9.5 19.5l2.5-2 2.5 2"></path>',
  pantry: '<path d="M8.5 3h7v3h-7z"></path><path d="M7.5 6h9l1.5 3v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V9z"></path><path d="M6 13h12"></path>',
  household: '<path d="M5 8h14l-1.5 12h-11z"></path><path d="M8 8a4 4 0 0 1 8 0"></path>',
  hygiene: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"></path><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"></path>',
  pets: '<path d="M12 12.5c-2.5 0-5 2.5-5 4.5 0 1.7 1.5 2.5 3 2.5 1 0 1.3-.5 2-.5s1 .5 2 .5c1.5 0 3-.8 3-2.5 0-2-2.5-4.5-5-4.5z"></path><circle cx="6.5" cy="10.5" r="1.3"></circle><circle cx="10" cy="7" r="1.3"></circle><circle cx="14" cy="7" r="1.3"></circle><circle cx="17.5" cy="10.5" r="1.3"></circle>',
  other: '<path d="M6 8h12l1 12H5z"></path><path d="M9 8V6.5a3 3 0 0 1 6 0V8"></path>',
});

/** Every keyword with its group, as one flat list. */
const ENTRIES = Object.entries(KEYWORDS).flatMap(([group, words]) => words.map(word => ({ group, word })));

/** The length of a keyword from which it may end a longer word. */
const HEAD_MIN = 4;

/** What a German plural or case may add behind a keyword ("Tomate", "Tomaten", "Kartoffeln"), and an English "s". */
const ENDINGS = Object.freeze(['', 'n', 'en', 'e', 's', 'es', 'er']);

/** Whether a word is the keyword, or a compound that ends with it. */
const endsWithKeyword = (word, keyword) => (keyword.length >= HEAD_MIN ? ENDINGS.some(ending => word.endsWith(keyword + ending)) : word === keyword);

/** Whether a keyword of several words ends the words, as written, with an optional plural "s". */
const endsWithPhrase = (words, phrase) => {
  const parts = phrase.split(' ');
  const tail = words.slice(-parts.length).join(' ');
  return tail === phrase || tail === `${phrase}s`;
};

/** The words that make a text frozen food wherever they stand ("Tiefkühlerbsen", "frozen peas"). */
const isFrozenWord = word => word.startsWith('tiefkühl') || word === 'frozen';

/**
 * The best keyword of one part of a text: the group and the keyword's length.
 * The head is the last word with any match; inside it, and for a phrase that
 * ends there, the longest keyword wins, and of two of one length the group
 * that comes first in the map.
 */
function headOf(words) {
  if (words.some(isFrozenWord)) return { group: 'frozen', size: Infinity };
  for (let end = words.length; end > 0; end--) {
    const head = words.slice(0, end);
    let best = null;
    for (const { group, word } of ENTRIES) {
      if (best && word.length <= best.size) continue;
      const hit = word.includes(' ') ? endsWithPhrase(head, word) : endsWithKeyword(head[end - 1], word);
      if (hit) best = { group, size: word.length };
    }
    if (best) return best;
  }
  return null;
}

/**
 * The group of an item text: the group of the longest keyword that is the head
 * of one of its parts, else the neutral one. Same text, same group, on the
 * server and in the script.
 */
export function symbolOf(text) {
  let best = null;
  for (const part of textKey(text).split(/[,;+&]|\s(?:und|and)\s/u)) {
    const found = headOf(part.split(/[^\p{L}\p{N}-]+/u).filter(Boolean));
    if (found && (!best || found.size > best.size || (found.size === best.size && SYMBOL_GROUPS.indexOf(found.group) < SYMBOL_GROUPS.indexOf(best.group)))) best = found;
  }
  return best ? best.group : NEUTRAL_SYMBOL;
}
