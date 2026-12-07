// Tiny generated images for the picture tests. No photo, no file on disk: the
// PNG is a real, decodable 4 by 4 grey square made here, and the JPEG and the
// WebP are headers followed by filler, which is all the store looks at (it
// sniffs the magic bytes and decodes nothing).
import { crc32, deflateSync } from 'node:zlib';

/** One PNG chunk: length, type, data, and the CRC over type and data. */
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A decodable PNG of `side` by `side` grey pixels. */
export function png(side = 4) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8; // bit depth
  header[9] = 0; // grey
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(side, 0x80)]);
  const raw = Buffer.concat(Array.from({ length: side }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A JPEG start and end with filler between: it has the magic bytes, not a picture. */
export const jpeg = (size = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, 7), Buffer.from([0xff, 0xd9])]);

/** A RIFF/WebP envelope with the size field right and filler inside. */
export function webp(size = 64) {
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), Buffer.from('VP8L', 'latin1'), Buffer.alloc(size, 9)]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/** The bytes as the browser sends them: base64 in the `image` field of a JSON body. */
export const asBody = bytes => ({ image: bytes.toString('base64') });
