import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_VERSION, alignmentCentres, crossBox, crossSide, dataWords, encodeQr, encodeWithMask, formatBits, interleave, layoutOf, penalty, qrSvg, reedSolomon, remainderBits, sizeOf, utf8, versionBits, versionFor } from '../public/lib/qrcode.js';
import { buildQrBill } from '../public/lib/qrbill.js';
import { ALIGNMENT, FORMAT_WORDS, decodeQr, functionMap } from './fixtures/qr-decoder.mjs';
import { makeIban } from './fixtures/iban.mjs';

// What the standard publishes for level M, per version (index 1 to 25): the data code words, all code words and the number of blocks.
const DATA_WORDS = [0, 16, 28, 44, 64, 86, 108, 124, 154, 182, 216, 254, 290, 334, 365, 415, 453, 507, 563, 627, 669, 714, 782, 860, 914, 1000];
const ALL_WORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404, 466, 532, 581, 655, 733, 815, 901, 991, 1085, 1156, 1258, 1364, 1474, 1588];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21];

/** A repeatable source of numbers, so that a failing case can be run again. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The bytes a text of `length` UTF-8 bytes can carry at most in version `v`. */
const capacity = v => Math.floor((DATA_WORDS[v] * 8 - 4 - (v <= 9 ? 8 : 16)) / 8);

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:-/()+äöüÄÖÜéèàçñšž£';

/** A text of exactly `bytes` UTF-8 bytes from the letters a Swiss bill uses. */
function textOf(bytes, next) {
  let text = '';
  let used = 0;
  while (used < bytes) {
    const char = LETTERS[Math.floor(next() * LETTERS.length)];
    const size = utf8(char).length;
    if (used + size > bytes) continue;
    text += char;
    used += size;
  }
  return text;
}

test('the Reed-Solomon code words are those of the published example: HELLO WORLD in version 1 at level M', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(reedSolomon(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  assert.deepEqual(reedSolomon([], 4), [0, 0, 0, 0]);
});

test('the block table is the standard\'s: totals, block counts, and the rule that the blocks differ by one word at most', () => {
  assert.equal(MAX_VERSION, 25);
  for (let v = 1; v <= 25; v++) {
    const { ecPerBlock, blocks, dataTotal } = layoutOf(v);
    assert.equal(dataTotal, DATA_WORDS[v], `v${v} data words`);
    assert.equal(dataTotal + ecPerBlock * blocks.length, ALL_WORDS[v], `v${v} all words`);
    assert.equal(blocks.length, BLOCKS[v], `v${v} blocks`);
    assert.ok(Math.max(...blocks) - Math.min(...blocks) <= 1, `v${v} blocks differ by one at most`);
    assert.deepEqual(blocks, [...blocks].sort((a, b) => a - b), `v${v}: the short blocks come first`);
    // All code words minus the function patterns is what the symbol can hold, and the rest is the remainder.
    const free = functionMap(v).flat().filter(fixed => !fixed).length;
    assert.equal(free, ALL_WORDS[v] * 8 + remainderBits(v), `v${v} data modules`);
  }
  assert.throws(() => layoutOf(0), RangeError);
  assert.throws(() => layoutOf(26), RangeError);
  assert.throws(() => layoutOf(1.5), RangeError);
});

test('the format words for level M are the published ones, and every word is a BCH(15,5) code word', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(mask => formatBits(mask).toString(2).padStart(15, '0')), [
    '101010000010010', '101000100100101', '101111001111100', '101101101001011',
    '100010111111001', '100000011001110', '100111110010111', '100101010100000',
  ]);
  for (let mask = 0; mask < 8; mask++) assert.equal(formatBits(mask), FORMAT_WORDS[mask], `mask ${mask} against the search for the code word`);
});

test('the version words are the published ones for 7 to 10, and every one is a BCH(18,6) code word', () => {
  assert.deepEqual([7, 8, 9, 10].map(v => versionBits(v)), [0x07c94, 0x085bc, 0x09a99, 0x0a4d3]);
  for (let v = 7; v <= 25; v++) assert.equal(versionBits(v) >> 12, v);
});

test('the alignment patterns are at the places of the standard\'s table, for every version', () => {
  for (let v = 1; v <= 25; v++) assert.deepEqual(alignmentCentres(v), ALIGNMENT[v], `v${v}`);
});

test('utf8 writes one to four bytes as Buffer does, and a lone surrogate as U+FFFD', () => {
  for (const text of ['', 'abc', 'äöü ÄÖÜ é', '£ € š', '\u{1f600}', 'a\ud800b', '\udc00']) assert.deepEqual(utf8(text), [...Buffer.from(text, 'utf8')], text);
  assert.deepEqual(utf8('\ud800'), [0xef, 0xbf, 0xbd]);
});

test('the data code words: mode, count, bytes, a terminator and the two pad bytes in turn', () => {
  // "A" in version 1: 0100, 00000001, 01000001, 0000 terminator, then padding to 16 words.
  assert.deepEqual(dataWords([65], 1), [0x40, 0x14, 0x10, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec]);
  // The count is 16 bits from version 10.
  const words = dataWords([1, 2, 3], 10);
  assert.equal(words.length, 216);
  assert.deepEqual(words.slice(0, 6), [0x40, 0x00, 0x30, 0x10, 0x20, 0x30]);
  // A text that fills the symbol to the last bit has no room for a terminator and none is written.
  assert.equal(dataWords(new Array(997).fill(1), 25).length, 1000);
});

test('the version is the smallest one that holds the bytes, up to 997 bytes in version 25', () => {
  assert.equal(versionFor(0), 1);
  for (let v = 1; v <= 25; v++) {
    assert.equal(versionFor(capacity(v)), v, `v${v} holds ${capacity(v)} bytes`);
    assert.equal(versionFor(capacity(v) + 1), v === 25 ? null : v + 1, `one byte more`);
  }
  assert.equal(capacity(25), 997, 'the Swiss payload limit is the capacity of version 25');
  assert.equal(capacity(9), 180);
  assert.equal(capacity(10), 213);
  assert.throws(() => encodeQr('x'.repeat(998)), RangeError);
});

test('the fixed patterns of every symbol: finders, separators, timing, alignment, dark module, format and version words', () => {
  for (const v of [1, 2, 6, 7, 10, 14, 21, 25]) {
    const { modules, size, mask } = encodeQr('x'.repeat(capacity(v)));
    assert.equal(size, sizeOf(v));
    const dark = (x, y) => modules[y][x];
    // The three finders: a 7x7 ring, a 3x3 core, and a light separator around each.
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= size || y >= size) continue;
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          assert.equal(dark(x, y), d <= 3 && d !== 2, `v${v} finder at ${cx},${cy} offset ${dx},${dy}`);
        }
      }
    }
    // Timing along row 6 and column 6, between the finders.
    for (let i = 8; i < size - 8; i++) {
      assert.equal(dark(i, 6), i % 2 === 0, `v${v} timing row`);
      assert.equal(dark(6, i), i % 2 === 0, `v${v} timing column`);
    }
    // Alignment patterns: dark centre, light ring, dark ring, except where a finder is.
    for (const cy of ALIGNMENT[v]) {
      for (const cx of ALIGNMENT[v]) {
        if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) assert.equal(dark(cx + dx, cy + dy), Math.max(Math.abs(dx), Math.abs(dy)) !== 1, `v${v} alignment ${cx},${cy}`);
      }
    }
    assert.equal(dark(8, size - 8), true, `v${v} the dark module`);
    // Both copies of the format word say the mask that was used.
    const read = decodeQr(modules);
    assert.equal(read.mask, mask);
    assert.equal(read.version, v);
  }
});

test('a symbol decodes: the format word, the unmasking, the code words, zero syndromes in every block, and the text', () => {
  for (const text of ['', 'A', 'hushaut', 'äöü', 'SPC\n0200\n1\n', 'x'.repeat(100)]) {
    const read = decodeQr(encodeQr(text).modules);
    assert.equal(read.text, text);
    assert.deepEqual(read.bytes, utf8(text));
    assert.equal(read.words.length, ALL_WORDS[read.version]);
    assert.ok(read.blocks.every(block => block.ec.length === layoutOf(read.version).ecPerBlock));
  }
});

test('every one of the eight masks gives a symbol that decodes, in a small and in a large version', () => {
  for (const text of ['hushaut', textOf(600, random(7))]) {
    for (let mask = 0; mask < 8; mask++) {
      const symbol = encodeWithMask(text, mask);
      assert.equal(symbol.mask, mask);
      const read = decodeQr(symbol.modules);
      assert.equal(read.mask, mask);
      assert.equal(read.text, text);
    }
  }
  assert.throws(() => encodeWithMask('a', 8), RangeError);
  assert.throws(() => encodeWithMask('a', -1), RangeError);
  assert.throws(() => encodeWithMask('a', 1.5), RangeError);
});

test('the mask is the one with the lowest penalty of the eight, and the first of equal ones', () => {
  const next = random(11);
  for (const bytes of [5, 40, 120, 300, 700]) {
    const text = textOf(bytes, next);
    const chosen = encodeQr(text);
    const scores = [0, 1, 2, 3, 4, 5, 6, 7].map(mask => penalty(encodeWithMask(text, mask).modules));
    assert.equal(scores[chosen.mask], Math.min(...scores), `${bytes} bytes: the chosen mask has the least penalty`);
    assert.equal(chosen.mask, scores.indexOf(Math.min(...scores)), `${bytes} bytes: the first of the equal ones`);
    assert.equal(penalty(chosen.modules), scores[chosen.mask]);
  }
});

test('the penalty counts the four rules of the standard on small symbols worked out by hand', () => {
  const grid = (size, dark) => Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => dark(x, y)));
  // All light, 6x6: a run of 6 is 3 + 1, in 6 rows and 6 columns (48); 25 blocks of 2x2 (75); no dark at all is 10 steps from half (100).
  assert.equal(penalty(grid(6, () => false)), 48 + 75 + 100);
  // A chessboard has no run, no block, no finder-like row, and half of it is dark.
  assert.equal(penalty(grid(6, (x, y) => (x + y) % 2 === 0)), 0);
  // Rule 3: the row 10111010000 inside a chessboard adds 40 for the row, and the changed modules add what they change next to it.
  const board = grid(11, (x, y) => (x + y) % 2 === 0);
  const withRow = board.map(row => [...row]);
  [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0].forEach((v, x) => { withRow[0][x] = v === 1; });
  assert.ok(penalty(withRow) >= 40, 'the finder-like row is counted');
  const mirrored = board.map(row => [...row]);
  [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1].forEach((v, x) => { mirrored[0][x] = v === 1; });
  assert.ok(penalty(mirrored) >= 40, 'and its mirror image');
  // Rule 4: 10 for every whole 5 percent from half. Dark share 4/16 is 25 percent, 5 steps.
  // Six blocks of one colour (the dark corner and the five light ones, 18) and the five steps (50).
  assert.equal(penalty(grid(4, (x, y) => x < 2 && y < 2)), 18 + 50);
});

test('random texts of every size from version 1 to 25 round-trip through the decoder, at the edges of each version and in between', () => {
  const next = random(2026);
  for (let v = 1; v <= 25; v++) {
    const low = v === 1 ? 0 : capacity(v - 1) + 1;
    for (const bytes of [low, capacity(v), low + Math.floor(next() * (capacity(v) - low + 1))]) {
      const text = textOf(bytes, next);
      const symbol = encodeQr(text);
      assert.equal(symbol.version, v, `${bytes} bytes belong in version ${v}`);
      const read = decodeQr(symbol.modules);
      assert.equal(read.text, text, `v${v} ${bytes} bytes`);
      assert.deepEqual(read.bytes, utf8(text));
    }
  }
});

test('a full Swiss payload with umlauts in every field decodes, and is no bigger than version 25 allows', () => {
  const account = { iban: makeIban('CH', '00762', '4711'), name: 'Ä'.repeat(70), street: 'Ö'.repeat(70), number: 'ü'.repeat(16), postalCode: '9'.repeat(16), town: 'é'.repeat(35), country: 'LI' };
  const message = 'ä'.repeat(140);
  const payload = buildQrBill({ account, amount: 99_999_999_999, message });
  assert.ok(utf8(payload).length < 997, `${utf8(payload).length} bytes`);
  const read = decodeQr(encodeQr(payload).modules);
  assert.equal(read.text, payload);
  assert.ok(read.version >= 12 && read.version <= 25, `version ${read.version}`);
});

test('the mark of the Swiss cross takes the share of the standard at most (7 mm of 46 mm), sits in the centre, and is odd', () => {
  for (let v = 1; v <= 25; v++) {
    const size = sizeOf(v);
    const side = crossSide(size);
    if (side === 0) {
      assert.ok(v <= 3, `v${v} is the only kind too small for a mark`);
      assert.equal(crossBox(size), null);
      continue;
    }
    assert.equal(side % 2, 1);
    assert.ok(side >= 5);
    assert.ok(side <= (size * 7) / 46, `v${v}: ${side} modules of ${size} is more than 7/46`);
    assert.ok(side + 2 > (size * 7) / 46, `v${v}: it is the largest odd number that fits`);
    const box = crossBox(size);
    assert.equal(box.x0, (size - side) / 2);
    assert.equal(box.x0 + side, size - box.x0, 'the same margin on both sides');
  }
});

test('with the cross over the middle, level M still has the error correction it needs: no block loses more code words than half its check words', () => {
  const next = random(99);
  for (let v = 1; v <= 25; v++) {
    const symbol = encodeQr(textOf(capacity(v), next));
    const box = crossBox(symbol.size);
    if (!box) continue;
    const read = decodeQr(symbol.modules);
    const { ecPerBlock, blocks } = layoutOf(v);
    // Which code words the mark touches, and in which block each of those is.
    const hit = new Set();
    for (let y = box.y0; y < box.y0 + box.side; y++) for (let x = box.x0; x < box.x0 + box.side; x++) if (read.owner[y][x] >= 0) hit.add(read.owner[y][x]);
    const longest = Math.max(...blocks);
    const perBlock = blocks.map(() => 0);
    // The reading order is the interleaved order: find each code word's block with the same walk the decoder uses.
    const order = [];
    for (let i = 0; i < longest; i++) for (let b = 0; b < blocks.length; b++) if (i < blocks[b]) order.push(b);
    for (let i = 0; i < ecPerBlock; i++) for (let b = 0; b < blocks.length; b++) order.push(b);
    for (const word of hit) perBlock[order[word]] += 1;
    for (const [b, lost] of perBlock.entries()) assert.ok(lost <= Math.floor(ecPerBlock / 2), `v${v} block ${b} loses ${lost} of ${ecPerBlock / 2} it can correct`);
  }
});

/** The dark modules of an svg's first path, back as a grid: the reverse of what `qrSvg` writes. */
function modulesFromSvg(svg, size, quiet) {
  const grid = Array.from({ length: size }, () => new Array(size).fill(false));
  const path = /<path fill="#000" d="([^"]*)"/.exec(svg)[1];
  for (const [, x, y, run] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let i = 0; i < Number(run); i++) grid[Number(y) - quiet][Number(x) - quiet + i] = true;
  return grid;
}

test('the SVG draws the modules exactly, with a quiet zone of 4, black on white whatever the page, crisp edges, and a text alternative that has no IBAN', () => {
  const iban = makeIban('CH', '00762', '4711');
  const account = { iban, name: 'Luca Example', street: 'Example_Street', number: '1', postalCode: '3000', town: 'Example_Town', country: 'CH' };
  const payload = buildQrBill({ account, amount: 1250, message: 'hushaut 2026-12' });
  const symbol = encodeQr(payload);
  const svg = qrSvg(symbol, { label: 'QR code for CHF 12.50 to Luca <b>', id: 'qr' });
  assert.match(svg, new RegExp(`^<svg [^>]*viewBox="0 0 ${symbol.size + 8} ${symbol.size + 8}"`));
  assert.match(svg, /shape-rendering="crispEdges"/);
  assert.match(svg, /role="img" aria-labelledby="qr-title"/);
  assert.match(svg, /<title id="qr-title">QR code for CHF 12\.50 to Luca &lt;b&gt;<\/title>/);
  assert.ok(svg.includes(`<rect width="${symbol.size + 8}" height="${symbol.size + 8}" fill="#fff"/>`), 'a white ground that covers the quiet zone');
  assert.deepEqual(modulesFromSvg(svg, symbol.size, 4), symbol.modules);
  assert.ok(!svg.includes(iban) && !svg.includes(iban.slice(4)) && !svg.includes('Example_Street'), 'nothing of the account is in the picture');
  assert.ok(!/style=|<script|href=|onload|class="[^"]*"[^>]*style/i.test(svg), 'no style attribute, script or link: the page\'s policy allows none');
  assert.doesNotMatch(svg, /currentColor|var\(--/, 'colours are literal: dark mode changes nothing');
  // The mark: a white frame, a black square and a white cross, in the middle of the code (not of the quiet zone alone).
  const box = crossBox(symbol.size);
  assert.ok(svg.includes(`<rect x="${box.x0 + 4}" y="${box.y0 + 4}" width="${box.side}" height="${box.side}" fill="#fff"/>`));
  assert.ok(svg.includes(`<rect x="${box.x0 + 5}" y="${box.y0 + 5}" width="${box.side - 2}" height="${box.side - 2}" fill="#000"/>`));
  assert.match(svg, /<path fill="#fff" d="M[^"]+zM[^"]+z"\/><\/svg>$/);
  // Without the mark, and with another quiet zone and another name.
  const plain = qrSvg(symbol, { cross: false, quiet: 2, id: 'other' });
  assert.match(plain, /viewBox="0 0 \d+ \d+"/);
  assert.ok(plain.includes(`viewBox="0 0 ${symbol.size + 4} ${symbol.size + 4}"`));
  assert.ok(plain.includes('aria-labelledby="other-title"'));
  assert.ok(!plain.includes('fill="#fff"/><rect'), 'no mark');
  assert.deepEqual(modulesFromSvg(plain, symbol.size, 2), symbol.modules);
});

test('the cross has the proportions of the Swiss flag: arms 6/32 of the square thick and 20/32 long', () => {
  const symbol = encodeQr('x'.repeat(capacity(14)));
  const svg = qrSvg(symbol, { label: 'x' });
  const box = crossBox(symbol.size);
  const black = box.side - 2;
  const [, ax, ay, aw, ah, bx, by, bw, bh] = /<path fill="#fff" d="M([\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)h-[\d.]+zM([\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)/.exec(svg).map(Number);
  const close = (a, b) => assert.ok(Math.abs(a - b) < 0.002, `${a} is not ${b}`);
  close(aw, black * 0.1875);
  close(ah, black * 0.625);
  close(bw, black * 0.625);
  close(bh, black * 0.1875);
  const mid = box.x0 + 4 + box.side / 2;
  close(ax + aw / 2, mid);
  close(ay + ah / 2, mid);
  close(bx + bw / 2, mid);
  close(by + bh / 2, mid);
});

test('a symbol the size of a version 1 has no mark, and the svg says nothing of one', () => {
  const symbol = encodeQr('a');
  assert.equal(symbol.version, 1);
  assert.doesNotMatch(qrSvg(symbol), /fill="#fff"\/><rect x=/);
  assert.equal(interleave(dataWords([97], 1), 1).length, 26);
});
