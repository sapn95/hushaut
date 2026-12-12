// Tiny generated images for the receipt tests. No photo and no file on disk:
// each one is a header that says its size, followed by filler. The store reads
// the magic bytes and the size field and decodes nothing, so this is all it
// looks at. The size is whatever the test asks for, which a real decodable
// image of 1600 pixels would make a slow test for.
import { createHash } from 'node:crypto';

/** A JPEG whose first frame header says `width` by `height`, with `filler` bytes of scan data and an end marker. */
export function jpegOf(width = 800, height = 600, filler = 64, { app = 0, exif = null } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])];
  // An APP0 segment first, like a real file, so that the walk over segments is exercised. `app` adds that many filler bytes to it (an EXIF block would sit here).
  const appBody = Buffer.concat([Buffer.from('JFIF\0', 'latin1'), Buffer.alloc(9 + app, 1)]);
  const appHead = Buffer.alloc(4);
  appHead.writeUInt16BE(0xffe0, 0);
  appHead.writeUInt16BE(appBody.length + 2, 2);
  parts.push(appHead, appBody);
  // An APP1 segment (where a phone writes the location) and a comment, when asked for.
  if (exif) {
    const head = Buffer.alloc(4);
    head.writeUInt16BE(0xffe1, 0);
    head.writeUInt16BE(exif.length + 2, 2);
    parts.push(head, exif, Buffer.from([0xff, 0xfe, 0x00, 0x04, 0x41, 0x42]));
  }
  const frame = Buffer.alloc(19);
  frame.writeUInt16BE(0xffc0, 0);
  frame.writeUInt16BE(17, 2);
  frame[4] = 8;
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  frame[9] = 3;
  // A scan header (two components), then `filler` bytes of scan data and the end marker.
  parts.push(frame, Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]), Buffer.alloc(Math.max(1, filler), 7), Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

/** A PNG chunk: length, name, data and a checksum field (the store does not check it). */
export function pngChunk(name, data = Buffer.alloc(0)) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  return Buffer.concat([length, Buffer.from(name, 'latin1'), data, Buffer.alloc(4)]);
}

/** A PNG (signature, IHDR, one IDAT of `filler` bytes, IEND) that says `width` by `height`. `extra` chunks go after IHDR. */
export function pngOf(width = 800, height = 600, filler = 32, extra = []) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', header), ...extra, pngChunk('IDAT', Buffer.alloc(Math.max(1, filler), 5)), pngChunk('IEND')]);
}

/** The RIFF envelope of a WebP: `chunks` inside, the size field right. */
function riff(chunks) {
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/** A RIFF chunk: name, size, data, and a pad byte for an odd size. */
export function webpChunk(name, data) {
  const head = Buffer.alloc(8);
  head.write(name, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}

/** A WebP of the extended kind (VP8X), which keeps width and height minus one in 24 bits each. */
export function webpExtended(width = 800, height = 600) {
  const data = Buffer.alloc(18);
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  const head = Buffer.alloc(8);
  head.write('VP8X', 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  // An extended file holds an image chunk after its header.
  return riff(Buffer.concat([head, data, webpChunk('VP8L', Buffer.alloc(10))]));
}

/** A WebP of the lossless kind (VP8L): a signature byte, then 14 bits each for width and height minus one. */
export function webpLossless(width = 800, height = 600) {
  const data = Buffer.alloc(10);
  data[0] = 0x2f;
  data.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  const head = Buffer.alloc(8);
  head.write('VP8L', 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return riff(Buffer.concat([head, data]));
}

/** A WebP of the lossy kind (VP8 ): a frame tag, the start code 9d 01 2a, then 16 bits each for width and height. */
export function webpLossy(width = 800, height = 600) {
  const data = Buffer.alloc(14);
  data.set([0x9d, 0x01, 0x2a], 3);
  data.writeUInt16LE(width, 6);
  data.writeUInt16LE(height, 8);
  const head = Buffer.alloc(8);
  head.write('VP8 ', 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return riff(Buffer.concat([head, data]));
}

/** The bytes as the browser sends them. */
export const asReceipt = (bytes, version) => ({ image: bytes.toString('base64'), version });

/** The digest the store keeps with a picture: 16 hex characters of its SHA-256. */
export const digestOf = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
