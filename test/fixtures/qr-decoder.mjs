// A QR decoder for the tests of public/lib/qrcode.js, written apart from it.
// It reads a finished symbol of level M the way a scanner would: the format
// information, the mask, the code words in the zigzag, the de-interleaving,
// the Reed-Solomon syndromes of every block, and the byte-mode text. It shares
// nothing with the encoder but the block table (`layoutOf`), which the tests
// check against the published totals, and it builds the map of the fixed
// modules, the GF(256) tables and the mask formulas from the standard again.
//
// It does not correct errors: a symbol that decodes here has syndromes of
// zero, and a symbol whose blocks do not is refused with a message.
import { layoutOf } from '../../public/lib/qrcode.js';

/** The centres of the alignment patterns along one axis, as the standard's table of Annex E lists them. */
export const ALIGNMENT = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78],
  [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90], [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106], [6, 32, 58, 84, 110],
];

// GF(256), built from the polynomial 0x11d by repeated doubling.
const EXP = [];
const LOG = [];
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x = x * 2 >= 256 ? (x * 2) ^ 0x11d : x * 2;
  }
}
const gfMul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

/** The remainder of the bit polynomial `value` divided by `poly` over GF(2). */
function polyMod(value, poly) {
  const top = bits => 31 - Math.clz32(bits);
  let rest = value;
  while (rest !== 0 && top(rest) >= top(poly)) rest ^= poly << (top(rest) - top(poly));
  return rest;
}

/** The 32 format words, found by searching for the 10 check bits that make each divisible by the generator, then masked with 0x5412. */
export const FORMAT_WORDS = (() => {
  const words = [];
  for (let data = 0; data < 32; data++) {
    for (let check = 0; check < 1024; check++) {
      const word = (data << 10) | check;
      if (polyMod(word, 0x537) === 0) {
        words[data] = word ^ 0x5412;
        break;
      }
    }
  }
  return words;
})();

/** The mask formulas of the standard, as written there: `i` is the row and `j` the column. */
export const MASK_FORMULAS = [
  (i, j) => (i + j) % 2 === 0,
  i => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

/** Which modules of a symbol of `version` are not data: finders with their separators and the format areas, timing, alignment, version information. */
export function functionMap(version) {
  const size = 17 + 4 * version;
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (x0, y0, w, h) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) fixed[y][x] = true;
  };
  mark(0, 0, 9, 9);
  mark(size - 8, 0, 8, 9);
  mark(0, size - 8, 9, 8);
  for (let i = 0; i < size; i++) fixed[6][i] = fixed[i][6] = true;
  const centres = ALIGNMENT[version];
  for (const cy of centres) {
    for (const cx of centres) {
      const onFinder = (cx <= 8 && cy <= 8) || (cx >= size - 9 && cy <= 8) || (cx <= 8 && cy >= size - 9);
      if (!onFinder) mark(cx - 2, cy - 2, 5, 5);
    }
  }
  if (version >= 7) {
    mark(size - 11, 0, 3, 6);
    mark(0, size - 11, 6, 3);
  }
  return fixed;
}

/** The format word read from the first copy (around the top left finder) and from the second (split between the other two). */
function formatCopies(m) {
  const size = m.length;
  const bit = (x, y) => (m[y][x] ? 1 : 0);
  let first = 0;
  const order1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  order1.forEach(([x, y], i) => { first |= bit(x, y) << i; });
  let second = 0;
  // Bits 0 to 7 run along row 8 from the right edge, bits 8 to 14 up column 8 from the lower end of its stretch.
  for (let i = 0; i < 8; i++) second |= bit(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) second |= bit(8, size - 15 + i) << i;
  return { first, second };
}

/**
 * Reads a symbol. `modules[y][x]` is true for dark. Returns `{ version, mask,
 * words, blocks, text, bytes, owner }`: the code words in reading order, the
 * blocks (`{ data, ec }` as read after de-interleaving), the decoded text and
 * bytes, and `owner[y][x]`, the index of the code word a module belongs to
 * (or -1 for a fixed module and the remainder bits).
 */
export function decodeQr(modules) {
  const size = modules.length;
  if (size < 21 || size > 117 || (size - 17) % 4 !== 0 || modules.some(row => row.length !== size)) throw new Error('not a symbol size');
  const version = (size - 17) / 4;

  const { first, second } = formatCopies(modules);
  if (first !== second) throw new Error('the two copies of the format information differ');
  const data = FORMAT_WORDS.indexOf(first);
  if (data < 0) throw new Error('the format information is no valid word');
  if (data >> 3 !== 0) throw new Error('the error correction level is not M');
  const mask = data & 7;

  if (version >= 7) {
    let a = 0;
    let b = 0;
    for (let i = 0; i < 18; i++) {
      a |= (modules[Math.floor(i / 3)][size - 11 + (i % 3)] ? 1 : 0) << i;
      b |= (modules[size - 11 + (i % 3)][Math.floor(i / 3)] ? 1 : 0) << i;
    }
    if (a !== b || a >> 12 !== version || polyMod(a, 0x1f25) !== 0) throw new Error('the version information is wrong');
  }

  const fixed = functionMap(version);
  const owner = Array.from({ length: size }, () => new Array(size).fill(-1));
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    const col = right === 6 ? 5 : right;
    const up = ((col + 1) & 2) === 0;
    for (let n = 0; n < size; n++) {
      const y = up ? size - 1 - n : n;
      for (const x of [col, col - 1]) {
        if (fixed[y][x]) continue;
        owner[y][x] = bits.length >> 3;
        bits.push((modules[y][x] ? 1 : 0) ^ (MASK_FORMULAS[mask](y, x) ? 1 : 0));
      }
    }
    if (right === 6) right = 5;
  }
  const { ecPerBlock, blocks: lengths, dataTotal } = layoutOf(version);
  const total = dataTotal + ecPerBlock * lengths.length;
  if (bits.length < total * 8 || bits.length - total * 8 >= 8) throw new Error('the number of data modules does not fit the version');
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (owner[y][x] >= total) owner[y][x] = -1;
  const words = [];
  for (let i = 0; i < total; i++) words.push(parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));

  // De-interleave: the data code words column by column over the blocks, then the error correction the same way.
  const longest = Math.max(...lengths);
  const blocks = lengths.map(() => ({ data: [], ec: [] }));
  let at = 0;
  for (let i = 0; i < longest; i++) for (let b = 0; b < blocks.length; b++) if (i < lengths[b]) blocks[b].data.push(words[at++]);
  for (let i = 0; i < ecPerBlock; i++) for (const block of blocks) block.ec.push(words[at++]);

  // Reed-Solomon: the block, data then check words, is a multiple of the generator, so it is zero at the first ecPerBlock powers of alpha.
  blocks.forEach((block, index) => {
    const poly = [...block.data, ...block.ec];
    for (let power = 0; power < ecPerBlock; power++) {
      let value = 0;
      for (const word of poly) value = gfMul(value, EXP[power]) ^ word;
      if (value !== 0) throw new Error(`syndrome ${power} of block ${index} is not zero`);
    }
  });

  // The message: mode 0100 (bytes), a count of 8 bits up to version 9 and 16 after it, the bytes.
  const stream = blocks.flatMap(block => block.data).flatMap(word => word.toString(2).padStart(8, '0').split('').map(Number));
  const take = (from, count) => parseInt(stream.slice(from, from + count).join('') || '0', 2);
  if (take(0, 4) !== 0b0100) throw new Error('the mode is not byte mode');
  const countBits = version <= 9 ? 8 : 16;
  const length = take(4, countBits);
  const bytes = [];
  for (let i = 0; i < length; i++) bytes.push(take(4 + countBits + 8 * i, 8));
  if (4 + countBits + 8 * length > stream.length) throw new Error('the count is longer than the data');
  return { version, mask, words, blocks, bytes, text: Buffer.from(bytes).toString('utf8'), owner };
}
