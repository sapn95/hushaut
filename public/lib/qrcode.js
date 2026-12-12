// A QR code encoder for the one thing hushaut needs to draw: the Swiss QR-bill.
// Byte mode, UTF-8, error correction level M (which the Swiss standard
// requires), the smallest version that holds the text, the mask with the
// lowest penalty. No dependency and no DOM: the module runs on the server,
// which writes the picture as inline SVG, and in the tests, which check it
// against an independent decoder.
//
// Versions 1 to 25 are supported. A Swiss payload is at most 997 characters
// and version 25 at level M holds 1000 code words, which is the 997 bytes
// and the four bits of mode and sixteen of length.

/** The versions the encoder knows. */
export const MAX_VERSION = 25;

/**
 * Level M, per version: the error correction code words of each block and the
 * blocks as `[count, data code words]` pairs (the short blocks first). The
 * total of a version is checked against the number of modules it has in the
 * tests, so a wrong row cannot pass unseen.
 */
const BLOCKS_M = [
  null,
  [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]],
  [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]],
  [30, [[1, 50], [4, 51]]], [22, [[6, 36], [2, 37]]], [22, [[8, 37], [1, 38]]], [24, [[4, 40], [5, 41]]], [24, [[5, 41], [5, 42]]],
  [28, [[7, 45], [3, 46]]], [28, [[10, 46], [1, 47]]], [26, [[9, 43], [4, 44]]], [26, [[3, 44], [11, 45]]], [26, [[3, 41], [13, 42]]],
  [26, [[17, 42]]], [28, [[17, 46]]], [28, [[4, 47], [14, 48]]], [28, [[6, 45], [14, 46]]], [28, [[8, 47], [13, 48]]],
];

/** The side of a symbol of `version`, in modules. */
export const sizeOf = version => 17 + 4 * version;

/** The block layout of a version at level M: `{ ecPerBlock, blocks: [dataLength, ...], dataTotal }`. */
export function layoutOf(version) {
  if (!Number.isInteger(version) || version < 1 || version > MAX_VERSION) throw new RangeError('unsupported version');
  const [ecPerBlock, groups] = BLOCKS_M[version];
  const blocks = groups.flatMap(([count, data]) => Array.from({ length: count }, () => data));
  return { ecPerBlock, blocks, dataTotal: blocks.reduce((a, b) => a + b, 0) };
}

/** UTF-8 bytes of a string. A lone surrogate becomes U+FFFD, as a decoder would read it. */
export function utf8(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      code = 0x10000 + ((code - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00);
    } else if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return out;
}

// GF(256) with the polynomial x^8 + x^4 + x^3 + x^2 + 1.
const EXP = new Array(512);
const LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

/** The generator polynomial of degree `degree`, highest power first, without its leading 1. */
function divisorOf(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = mul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = mul(root, 2);
  }
  return result;
}

/** The `ecLength` Reed-Solomon code words of `data`: the remainder of data * x^ecLength divided by the generator. */
export function reedSolomon(data, ecLength) {
  const divisor = divisorOf(ecLength);
  const rest = new Array(ecLength).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift();
    rest.push(0);
    for (let i = 0; i < ecLength; i++) rest[i] ^= mul(divisor[i], factor);
  }
  return rest;
}

/** The centres of the alignment patterns along one axis; none for version 1. */
export function alignmentCentres(version) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const size = sizeOf(version);
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  const centres = [6];
  for (let at = size - 7, i = count - 1; i >= 1; i--, at -= step) centres.splice(1, 0, at);
  return centres;
}

/** The 15 bits of the format information for level M and `mask`: BCH(15,5) with generator 0x537, masked with 0x5412. */
export function formatBits(mask) {
  // Level M is 00 in the two bits of the level.
  const data = mask;
  let rest = data;
  for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
  return ((data << 10) | rest) ^ 0x5412;
}

/** The 18 bits of the version information (versions 7 and up): BCH(18,6) with generator 0x1f25. */
export function versionBits(version) {
  let rest = version;
  for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
  return (version << 12) | rest;
}

const bit = (value, index) => ((value >>> index) & 1) === 1;

/** The data modules left over after the code words: 7, 0, 3 or 4 bits by version. */
export function remainderBits(version) {
  if (version >= 2 && version <= 6) return 7;
  if (version >= 14 && version <= 20) return 3;
  if (version >= 21) return 4;
  return 0;
}

/** The smallest version whose data code words hold `length` bytes in byte mode, or null. */
export function versionFor(length) {
  for (let version = 1; version <= MAX_VERSION; version++) {
    const countBits = version <= 9 ? 8 : 16;
    if (length < 2 ** countBits && 4 + countBits + 8 * length <= 8 * layoutOf(version).dataTotal) return version;
  }
  return null;
}

/** The data code words: mode, count, bytes, terminator and the pad bytes 0xEC and 0x11. */
export function dataWords(bytes, version) {
  const { dataTotal } = layoutOf(version);
  const bits = [];
  const push = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, dataTotal * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const words = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; words.length < dataTotal; pad ^= 0xec ^ 0x11) words.push(pad);
  return words;
}

/** The code words in the order they are placed: the data of every block interleaved, then the error correction of every block interleaved. */
export function interleave(words, version) {
  const { ecPerBlock, blocks } = layoutOf(version);
  const data = [];
  const ec = [];
  let at = 0;
  for (const length of blocks) {
    const block = words.slice(at, at + length);
    at += length;
    data.push(block);
    ec.push(reedSolomon(block, ecPerBlock));
  }
  const out = [];
  for (let i = 0; i < Math.max(...blocks); i++) for (const block of data) if (i < block.length) out.push(block[i]);
  for (let i = 0; i < ecPerBlock; i++) for (const block of ec) out.push(block[i]);
  return out;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  r => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** A grid of `false` that also knows which of its modules are fixed patterns. */
function blank(size) {
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  return { modules, fixed };
}

/** Draws everything that is not data: finders, timing, alignment, format and version areas, the dark module. */
function drawFunctions({ modules, fixed }, version, mask) {
  const size = modules.length;
  const set = (x, y, dark) => {
    modules[y][x] = dark;
    fixed[y][x] = true;
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, dist !== 2 && dist !== 4);
      }
    }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  const centres = alignmentCentres(version);
  for (const cy of centres) {
    for (const cx of centres) {
      // The three that would sit on a finder are left out.
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  const info = formatBits(mask);
  for (let i = 0; i <= 5; i++) set(8, i, bit(info, i));
  set(8, 7, bit(info, 6));
  set(8, 8, bit(info, 7));
  set(7, 8, bit(info, 8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(info, i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(info, i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(info, i));
  set(8, size - 8, true);
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, bit(bits, i));
      set(b, a, bit(bits, i));
    }
  }
}

/** Places the code words in the zigzag of two-module columns from the bottom right, skipping the fixed modules. */
function placeData({ modules, fixed }, words) {
  const size = modules.length;
  let i = 0;
  const total = words.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fixed[y][x] && i < total) {
          modules[y][x] = bit(words[i >>> 3], 7 - (i & 7));
          i++;
        }
      }
    }
  }
}

/** The penalty of a finished symbol by the four rules of the standard (runs, 2x2 blocks, finder-like rows, dark share). */
export function penalty(modules) {
  const size = modules.length;
  let score = 0;
  // Rule 1: five or more of one colour in a row or column, 3 + the excess.
  for (const get of [(a, b) => modules[a][b], (a, b) => modules[b][a]]) {
    for (let a = 0; a < size; a++) {
      let run = 1;
      for (let b = 1; b <= size; b++) {
        if (b < size && get(a, b) === get(a, b - 1)) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
    }
  }
  // Rule 2: every 2x2 block of one colour, 3.
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
    }
  }
  // Rule 3: 1:1:3:1:1 with four light modules on one side, 40 each.
  const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (const get of [(a, b) => modules[a][b], (a, b) => modules[b][a]]) {
    for (let a = 0; a < size; a++) {
      for (let b = 0; b + 11 <= size; b++) {
        let hitA = true;
        let hitB = true;
        for (let k = 0; k < 11 && (hitA || hitB); k++) {
          const v = get(a, b + k) ? 1 : 0;
          if (v !== A[k]) hitA = false;
          if (v !== B[k]) hitB = false;
        }
        if (hitA) score += 40;
        if (hitB) score += 40;
      }
    }
  }
  // Rule 4: 10 for every whole 5 percent the dark share is away from 50.
  let dark = 0;
  for (const row of modules) for (const m of row) if (m) dark++;
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return score;
}

/** The symbol for finished code words under one mask. */
function build(words, version, mask) {
  const size = sizeOf(version);
  const grid = blank(size);
  drawFunctions(grid, version, mask);
  placeData(grid, words);
  const fn = MASKS[mask];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!grid.fixed[y][x] && fn(y, x)) grid.modules[y][x] = !grid.modules[y][x];
  return grid.modules;
}

/** The version of `text` and its interleaved code words, or a RangeError when the text needs more than version 25. */
function wordsOf(text) {
  const bytes = utf8(String(text));
  const version = versionFor(bytes.length);
  if (version === null) throw new RangeError('text is too long for a QR code of version 25');
  return { version, words: interleave(dataWords(bytes, version), version) };
}

/**
 * Encodes `text` (UTF-8, byte mode, level M). Returns `{ version, size, mask,
 * modules }`, where `modules[y][x]` is true for a dark module and the quiet
 * zone is not included. The mask is the one of the eight with the lowest
 * penalty. Throws RangeError when the text needs more than version 25.
 */
export function encodeQr(text) {
  const { version, words } = wordsOf(text);
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const modules = build(words, version, mask);
    const score = penalty(modules);
    // The first of equal scores wins, so the choice is the same everywhere.
    if (best === null || score < best.score) best = { score, mask, modules };
  }
  return { version, size: sizeOf(version), mask: best.mask, modules: best.modules };
}

/** The symbol of `text` under a mask that is given and not chosen: the eight candidates the tests compare. */
export function encodeWithMask(text, mask) {
  if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new RangeError('mask is 0 to 7');
  const { version, words } = wordsOf(text);
  return { version, size: sizeOf(version), mask, modules: build(words, version, mask) };
}

/**
 * The side, in modules, of the Swiss cross mark with its white frame for a
 * symbol of `size` modules, or 0 when the symbol is too small to carry one.
 * The standard sets the mark at 7 mm on a code of 46 mm, which is 7/46 of the
 * side: the result is the largest odd number of modules not above that, so
 * that it sits in the exact centre. Its area is at most (7/46)^2, about 2.3
 * percent of the symbol.
 */
export function crossSide(size) {
  let side = Math.floor((size * 7) / 46);
  if (side % 2 === 0) side -= 1;
  return side >= 5 ? side : 0;
}

/** The modules, `{ x0, y0, side }`, that the mark covers, or null. */
export function crossBox(size) {
  const side = crossSide(size);
  if (side === 0) return null;
  const x0 = (size - side) / 2;
  return { x0, y0: x0, side };
}

const num = value => String(Math.round(value * 1000) / 1000);

/**
 * The code as an SVG element: dark modules in black on white, whatever the
 * colour scheme of the page, a quiet zone of `quiet` modules, and with `cross`
 * the Swiss cross of the standard in the centre (a white frame, a black
 * square, a white cross with the proportions of the Swiss flag). `label` is
 * the text alternative, written into a `title` and set as the accessible name;
 * the caller escapes nothing, this function does. Only presentation
 * attributes are used, which the page's CSP allows; the size is the page's.
 */
export function qrSvg({ size, modules }, { quiet = 4, cross = true, label = '', id = 'qr' } = {}) {
  const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const total = size + 2 * quiet;
  const parts = [];
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!modules[y][x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < size && modules[y][x]) x++;
      parts.push(`M${start + quiet} ${y + quiet}h${x - start}v1h${start - x}z`);
    }
  }
  const box = cross ? crossBox(size) : null;
  let mark = '';
  if (box) {
    const x = box.x0 + quiet;
    const black = box.side - 2;
    const arm = black * 0.1875;
    const length = black * 0.625;
    const mid = x + box.side / 2;
    mark = `<rect x="${num(x)}" y="${num(x)}" width="${box.side}" height="${box.side}" fill="#fff"/>`
      + `<rect x="${num(x + 1)}" y="${num(x + 1)}" width="${black}" height="${black}" fill="#000"/>`
      + `<path fill="#fff" d="M${num(mid - arm / 2)} ${num(mid - length / 2)}h${num(arm)}v${num(length)}h${num(-arm)}zM${num(mid - length / 2)} ${num(mid - arm / 2)}h${num(length)}v${num(arm)}h${num(-length)}z"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-labelledby="${esc(id)}-title" shape-rendering="crispEdges" class="qr-svg">`
    + `<title id="${esc(id)}-title">${esc(label)}</title>`
    + `<rect width="${total}" height="${total}" fill="#fff"/>`
    + `<path fill="#000" d="${parts.join('')}"/>${mark}</svg>`;
}
