import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { ICONS, PNG_SIGNATURE, RECEIPT, crc32, encodePng, iconPng } from '../src/web/icon.mjs';

/** The chunks of a PNG, each checked against its CRC. */
function chunks(png) {
  assert.deepEqual(png.subarray(0, 8), PNG_SIGNATURE);
  const out = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.subarray(at + 4, at + 8).toString('ascii');
    const data = png.subarray(at + 8, at + 8 + length);
    assert.equal(png.readUInt32BE(at + 8 + length), crc32(png.subarray(at + 4, at + 8 + length)), `CRC of ${type}`);
    out.push({ type, data });
    at += 12 + length;
  }
  return out;
}

/** Width, height and the RGBA pixels of a PNG this module wrote. */
function decode(png) {
  const all = chunks(png);
  assert.deepEqual(all.map(c => c.type), ['IHDR', 'IDAT', 'IEND']);
  const header = all[0].data;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  assert.deepEqual([...header.subarray(8)], [8, 6, 0, 0, 0], '8-bit RGBA, not interlaced');
  const raw = inflateSync(all[1].data);
  assert.equal(raw.length, (width * 4 + 1) * height);
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    assert.equal(raw[y * (width * 4 + 1)], 0, 'no filter');
    raw.copy(pixels, y * width * 4, y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1));
  }
  return { width, height, at: (x, y) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)] };
}

/** The pixel at a point of the 32-unit drawing. */
const unit = (image, u, v) => image.at(Math.floor((u / 32) * image.width), Math.floor((v / 32) * image.height));

test('the CRC is the one PNG and zlib use', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
});

test('a PNG holds exactly the pixels it was given', () => {
  const rgba = Buffer.from([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const { width, height, at } = decode(encodePng(3, 2, rgba));
  assert.deepEqual([width, height], [3, 2]);
  assert.deepEqual(at(0, 0), [255, 0, 0, 255]);
  assert.deepEqual(at(1, 0), [0, 255, 0, 128]);
  assert.deepEqual(at(2, 1), [9, 10, 11, 12]);
});

test('the icons there are, with their sizes, and only the full-bleed ones are opaque to the corner', () => {
  assert.deepEqual(Object.keys(ICONS).sort(), ['apple-touch-icon.png', 'icon-192.png', 'icon-48.png', 'icon-512.png', 'icon-maskable-512.png']);
  const sizes = { 'apple-touch-icon.png': 180, 'icon-48.png': 48, 'icon-192.png': 192, 'icon-512.png': 512, 'icon-maskable-512.png': 512 };
  for (const [name, spec] of Object.entries(ICONS)) {
    const image = decode(iconPng(name));
    assert.deepEqual([image.width, image.height], [sizes[name], sizes[name]], name);
    const corner = image.at(0, 0)[3];
    assert.equal(corner, spec.bleed ? 255 : 0, `${name}: corner`);
    assert.equal(image.at(image.width - 1, image.height - 1)[3], spec.bleed ? 255 : 0, `${name}: other corner`);
  }
});

test('the drawing: ink behind, a white receipt, a text line, an amber dot, and a torn lower edge', () => {
  const image = decode(iconPng('icon-512.png'));
  assert.deepEqual(unit(image, 4, 16), [0x14, 0x21, 0x3d, 255], 'ink beside the receipt');
  assert.deepEqual(unit(image, 11, 8), [255, 255, 255, 255], 'receipt paper');
  assert.deepEqual(unit(image, 16, 11.7), [0xc9, 0xc4, 0xb6, 255], 'a line of text on it');
  assert.deepEqual(unit(image, 16, 5), [0xc9, 0x7a, 0x00, 255], 'the magnet dot');
  // Where a tooth hangs to y 27 it is paper at y 26.5, in a notch (up to y 25) it is ink.
  assert.deepEqual(unit(image, 17.4, 26.5), [255, 255, 255, 255], 'a tooth');
  assert.deepEqual(unit(image, 16, 26.5), [0x14, 0x21, 0x3d, 255], 'a notch');
});

test('a maskable icon keeps the whole drawing inside the launcher\'s safe circle', () => {
  const size = 512;
  const mask = decode(iconPng('icon-maskable-512.png'));
  const ink = [0x14, 0x21, 0x3d];
  let outside = 0;
  let inside = 0;
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      const [r, g, b] = mask.at(x, y);
      if (r === ink[0] && g === ink[1] && b === ink[2]) continue;
      if (Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) > 0.4 * size) outside += 1;
      else inside += 1;
    }
  }
  assert.equal(outside, 0);
  assert.ok(inside > 10_000, 'and the receipt is there');
});

test('edges are smoothed: a pixel on a slanted edge is between paper and ink, and the rounded corner has partial alpha', () => {
  const image = decode(iconPng('icon-512.png'));
  // The edge of the first tooth runs from (9, 27) to (10.4, 25); at pixel row 416 (26.03 units) it crosses pixel 154.
  const [r] = image.at(154, 416);
  assert.ok(r > 0x14 && r < 255, `red is ${r}`);
  const small = decode(iconPng('icon-192.png'));
  // The corner arc of radius 36 px has its middle at about (10.5, 10.5).
  const alpha = small.at(10, 10)[3];
  assert.ok(alpha > 0 && alpha < 255, `alpha is ${alpha}`);
});

test('public/icon.svg draws the same receipt, dot and colours as the PNGs', () => {
  const svg = readFileSync(join(import.meta.dirname, '..', 'public', 'icon.svg'), 'utf8');
  const points = /<polygon[^>]*points="([^"]+)"/.exec(svg)[1].trim().split(/\s+/).map(p => p.split(',').map(Number));
  assert.deepEqual(points, RECEIPT);
  assert.match(svg, /<circle cx="16" cy="5" r="2\.4" fill="#c97a00"\/>/);
  assert.match(svg, /<rect width="32" height="32" rx="6" fill="#14213d"\/>/);
  assert.match(svg, /fill="#ffffff"/);
});

test('an icon is drawn once, and only the names listed are drawn at all', () => {
  assert.equal(iconPng('icon-192.png'), iconPng('icon-192.png'));
  assert.equal(iconPng('icon.svg'), null);
  assert.equal(iconPng('../app.css'), null);
  assert.equal(iconPng('constructor'), null);
});
