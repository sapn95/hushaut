// The app icons as PNG, drawn here instead of kept as files: the repo takes no
// binary images (scripts/hygiene.mjs), and the motif of public/icon.svg is
// simple enough to draw. A white till receipt with a zigzag lower edge on the
// ink colour, held by an amber magnet dot. Each pixel is the average of a grid
// of sample points, which smooths the edges as well as a renderer would at
// these sizes. The PNG is written with node:zlib and a CRC32 of its own, so
// nothing is installed for it.
import { deflateSync } from 'node:zlib';

const INK = [0x14, 0x21, 0x3d];
const PAPER = [0xff, 0xff, 0xff];
const TEXT_LINE = [0xc9, 0xc4, 0xb6];
const AMBER = [0xc9, 0x7a, 0x00];

// In the 32-unit grid of icon.svg, which repeats these numbers.
const UNITS = 32;
const CORNER = 6;
const DOT = { x: 16, y: 5, r: 2.4 };
const TEXT_LINES = [{ x0: 12, x1: 20, y0: 11, y1: 12.4 }, { x0: 12, x1: 20, y0: 15, y1: 16.4 }, { x0: 12, x1: 17, y0: 19, y1: 20.4 }];
/** The receipt: a rectangle whose lower edge has five teeth hanging down. */
export const RECEIPT = [[9, 5], [23, 5], ...Array.from({ length: 11 }, (_, k) => [23 - 1.4 * k, k % 2 ? 25 : 27]).map(([x, y]) => [Math.round(x * 10) / 10, y])];
const RECEIPT_BOX = { x0: 9, x1: 23, y0: 5, y1: 27 };
const SAMPLES = 4;

/**
 * The icons there are, by the name they are served under. `motif` is the share
 * of the side the 32-unit drawing takes. A full-bleed icon has ink to its
 * edges: iOS rounds an apple-touch-icon itself and paints what is transparent
 * black, and a maskable icon is cut to whatever shape the launcher likes, so
 * its receipt stays inside the middle 80 per cent.
 */
export const ICONS = {
  'apple-touch-icon.png': { size: 180, bleed: true, motif: 1 },
  'icon-48.png': { size: 48, bleed: false, motif: 1 },
  'icon-192.png': { size: 192, bleed: false, motif: 1 },
  'icon-512.png': { size: 512, bleed: false, motif: 1 },
  'icon-maskable-512.png': { size: 512, bleed: true, motif: 0.72 },
};

/** Whether (x, y) lies inside `polygon` (even-odd rule). */
function inside(x, y, polygon) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Whether (x, y), in pixels of a `size` square, is inside its rounded corners. */
function inRoundedSquare(x, y, size, radius) {
  const half = size / 2;
  const qx = Math.abs(x - half) - (half - radius);
  const qy = Math.abs(y - half) - (half - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) <= radius;
}

/** The colour at a point of the drawing, or null for transparent. (u, v) are in 32-unit space, (x, y) in pixels. */
function colourAt(u, v, x, y, { size, bleed, motif }) {
  if (Math.hypot(u - DOT.x, v - DOT.y) <= DOT.r) return AMBER;
  // The bounding box first: most samples are nowhere near the receipt.
  if (u >= RECEIPT_BOX.x0 && u <= RECEIPT_BOX.x1 && v >= RECEIPT_BOX.y0 && v <= RECEIPT_BOX.y1 && inside(u, v, RECEIPT)) return TEXT_LINES.some(l => u >= l.x0 && u <= l.x1 && v >= l.y0 && v <= l.y1) ? TEXT_LINE : PAPER;
  if (bleed || inRoundedSquare(x, y, size, CORNER * ((size * motif) / UNITS))) return INK;
  return null;
}

/** The icon's pixels, RGBA, row by row. */
export function draw(spec) {
  const { size, motif } = spec;
  const scale = (size * motif) / UNITS;
  const offset = (size - size * motif) / 2;
  const pixels = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let opaque = 0;
      const sum = [0, 0, 0];
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = px + (sx + 0.5) / SAMPLES;
          const y = py + (sy + 0.5) / SAMPLES;
          const colour = colourAt((x - offset) / scale, (y - offset) / scale, x, y, spec);
          if (!colour) continue;
          opaque += 1;
          for (let c = 0; c < 3; c += 1) sum[c] += colour[c];
        }
      }
      const at = (py * size + px) * 4;
      for (let c = 0; c < 3; c += 1) pixels[at + c] = opaque ? Math.round(sum[c] / opaque) : 0;
      pixels[at + 3] = Math.round((255 * opaque) / (SAMPLES * SAMPLES));
    }
  }
  return pixels;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** The CRC32 that PNG chunks carry (ISO 3309, as in zlib). */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One PNG chunk: length, type, data, CRC over type and data. */
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG of RGBA pixels, 8 bits a channel, every row unfiltered. */
export function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // Bit depth 8, colour type 6 (RGBA), deflate, no filter method, no interlace.
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const drawn = new Map();

/** The PNG served as `name`, drawn on first use and kept; null for a name not in ICONS. */
export function iconPng(name) {
  if (!Object.hasOwn(ICONS, name)) return null;
  if (!drawn.has(name)) {
    const spec = ICONS[name];
    drawn.set(name, encodePng(spec.size, spec.size, draw(spec)));
  }
  return drawn.get(name);
}
