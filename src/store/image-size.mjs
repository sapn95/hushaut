// The size of a JPEG, PNG or WebP from its header, without decoding a pixel.
// The bytes have already passed `sniffImage`, so the type is known; this reads
// the few fields that hold the width and the height and refuses anything that
// does not add up. A picture whose header cannot be read is not stored.
//
// `cleanImage` is the second job of this file: it walks the segments or chunks
// of a whole picture without decoding it, refuses one that stops before its
// image data or its end marker, and returns the bytes without the blocks that
// carry metadata (EXIF with the location, XMP, IPTC, comments, text chunks).
// The browser drops them when it scales; the server does not rely on that.

/** JPEG: walk the marker segments to the first start-of-frame and read its height and width. */
function jpegSize(bytes) {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    // Fill bytes before a marker, and markers that stand alone (no length).
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    // End of image, or start of scan, before any frame header: no size.
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2) return null;
    // SOF0 to SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8 || at + 9 > bytes.length) return null;
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

/** PNG: the IHDR chunk is first, and holds the width and height as 32-bit numbers. */
function pngSize(bytes) {
  if (bytes.length < 24 || bytes.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** WebP: the first chunk is lossy (VP8 ), lossless (VP8L) or extended (VP8X), and each keeps the size in its own way. */
function webpSize(bytes) {
  const kind = bytes.subarray(12, 16).toString('latin1');
  if (kind === 'VP8X' && bytes.length >= 30) return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  if (kind === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  // The start code of a key frame, then 14 bits each for width and height.
  if (kind === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

/**
 * `{ width, height }` of an image whose type `sniffImage` gave, or null when
 * the header cannot be read or names a size of 0.
 */
export function imageSize(bytes, type) {
  const size = type === 'image/jpeg' ? jpegSize(bytes) : type === 'image/png' ? pngSize(bytes) : type === 'image/webp' ? webpSize(bytes) : null;
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/** JPEG segments that carry metadata and no pixel: APP1 (EXIF, XMP), APP13 (IPTC) and comments. */
const JPEG_DROP = new Set([0xe1, 0xed, 0xfe]);

/**
 * Where the entropy-coded data of a scan ends: the offset of the first marker
 * after `from`, or -1 when the file ends first. Inside the data `ff 00` is a
 * stuffed byte, `ff d0` to `ff d7` a restart marker and `ff ff` a fill byte;
 * only any other `ff xx` is a real marker.
 */
function scanEnd(bytes, from) {
  let at = from;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) {
      at += 1;
    } else if (bytes[at + 1] === 0x00 || (bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7)) {
      at += 2;
    } else if (bytes[at + 1] === 0xff) {
      at += 1;
    } else {
      return at;
    }
  }
  return -1;
}

/**
 * The JPEG without its metadata segments, or null when it has no frame, no scan
 * with data or no end marker as its last two bytes. The walk goes on after each
 * scan, because a progressive file has several and may carry a comment or an
 * APPn segment between them.
 */
function cleanJpeg(bytes) {
  const kept = [bytes.subarray(0, 2)];
  let at = 2;
  let framed = false;
  let scanned = false;
  while (at + 2 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9) {
      // The end must be the end of the file, after at least one scan.
      if (!scanned || at + 2 !== bytes.length) return null;
      kept.push(bytes.subarray(at));
      return Buffer.concat(kept);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      kept.push(bytes.subarray(at, at + 2));
      at += 2;
      continue;
    }
    if (at + 4 > bytes.length) return null;
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) framed = true;
    if (marker === 0xda) {
      // A scan: its header, then entropy-coded data of at least one byte up to the next marker.
      const dataFrom = at + 2 + length;
      const end = scanEnd(bytes, dataFrom);
      if (!framed || end < 0 || end === dataFrom) return null;
      kept.push(bytes.subarray(at, end));
      scanned = true;
      at = end;
      continue;
    }
    if (!JPEG_DROP.has(marker)) kept.push(bytes.subarray(at, at + 2 + length));
    at += 2 + length;
  }
  return null;
}

/** PNG chunks that carry metadata: text, EXIF and the modification time. */
const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

/** The PNG without its metadata chunks, or null when a chunk runs past the end, there is no IDAT, or IEND is not last. */
function cleanPng(bytes) {
  const kept = [bytes.subarray(0, 8)];
  let at = 8;
  let first = true;
  let data = false;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const name = bytes.subarray(at + 4, at + 8).toString('latin1');
    const end = at + 12 + length;
    if (end > bytes.length || (first && (name !== 'IHDR' || length !== 13))) return null;
    first = false;
    if (name === 'IDAT') data = true;
    if (!PNG_DROP.has(name)) kept.push(bytes.subarray(at, end));
    at = end;
    if (name === 'IEND') return data && at === bytes.length && length === 0 ? Buffer.concat(kept) : null;
  }
  return null;
}

/** The WebP without its EXIF and XMP chunks (and the flags that announce them), or null for a RIFF that does not add up or has no image chunk. */
function cleanWebp(bytes) {
  const kept = [];
  let at = 12;
  let image = false;
  while (at + 8 <= bytes.length) {
    const name = bytes.subarray(at, at + 4).toString('latin1');
    const length = bytes.readUInt32LE(at + 4);
    const end = at + 8 + length + (length % 2);
    if (end > bytes.length) return null;
    if (name === 'VP8 ' || name === 'VP8L') image = true;
    if (name !== 'EXIF' && name !== 'XMP ') {
      const chunk = Buffer.from(bytes.subarray(at, end));
      // The extended header has flags for metadata: EXIF 0x08, XMP 0x04.
      if (name === 'VP8X' && length >= 1) chunk[8] &= ~0x0c;
      kept.push(chunk);
    }
    at = end;
  }
  if (!image || at !== bytes.length) return null;
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...kept]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/**
 * The picture without its metadata, as new bytes, or null when it is cut short
 * or its structure does not hold together: a header with no image data behind
 * it is not a picture. The pixels are never decoded.
 */
export function cleanImage(bytes, type) {
  const clean = type === 'image/jpeg' ? cleanJpeg(bytes) : type === 'image/png' ? cleanPng(bytes) : type === 'image/webp' ? cleanWebp(bytes) : null;
  return clean && clean.length > 0 ? clean : null;
}
