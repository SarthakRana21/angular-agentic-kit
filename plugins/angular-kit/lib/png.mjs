// A PNG decoder in plain Node (node:zlib only), for the visual audit's hover screenshots
// (lib/visual-pixels.mjs). PNG specification (W3C, third edition): the 8-byte signature,
// chunks of length, type, data and CRC-32; IHDR first, IDAT data concatenated and inflated,
// IEND last; each scanline starts with a filter byte (0 None, 1 Sub, 2 Up, 3 Average,
// 4 Paeth). Chrome's screenshots are 8-bit RGB or RGBA, not interlaced.
//
// Decoded: colour types 0 (grey), 2 (RGB), 3 (palette, with tRNS), 4 (grey and alpha) and
// 6 (RGBA), bit depth 8 (and 16 for types 0, 2, 4, 6, reduced to 8). Anything else, a bad
// signature or CRC, a truncated or oversized stream, or interlacing, throws a PngError: a
// screenshot that can't be read is never treated as measured.

import { inflateSync } from "node:zlib";

export class PngError extends Error {}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// 64 megapixels: far above any element screenshot, below what would exhaust memory.
const MAX_PIXELS = 64 * 1024 * 1024;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

// { width, height, data: Uint8Array of RGBA, 4 bytes per pixel, row by row }.
export function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new PngError("not a PNG file (bad signature)");
  let offset = 8;
  let header = null;
  let palette = null;
  let transparency = null;
  const idat = [];
  let ended = false;
  while (offset < buf.length) {
    if (offset + 12 > buf.length) throw new PngError("truncated chunk");
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("latin1", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) throw new PngError(`truncated ${type} chunk`);
    if (crc32(buf, offset + 4, dataEnd) !== buf.readUInt32BE(dataEnd)) throw new PngError(`bad CRC in the ${type} chunk`);
    const data = buf.subarray(dataStart, dataEnd);
    if (!header && type !== "IHDR") throw new PngError("the first chunk is not IHDR");
    if (type === "IHDR") {
      if (header) throw new PngError("two IHDR chunks");
      if (length !== 13) throw new PngError("IHDR is not 13 bytes");
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === "PLTE") {
      if (length % 3 !== 0 || length === 0) throw new PngError("PLTE length is not a multiple of 3");
      palette = data;
    } else if (type === "tRNS") {
      transparency = data;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      ended = true;
      break;
    } else if ((type.charCodeAt(0) & 0x20) === 0) {
      throw new PngError(`unknown critical chunk ${type}`);
    }
    offset = dataEnd + 4;
  }
  if (!header) throw new PngError("no IHDR chunk");
  if (!ended) throw new PngError("no IEND chunk");
  const { width, height, depth, colorType, compression, filter, interlace } = header;
  if (!width || !height) throw new PngError("zero width or height");
  if (width * height > MAX_PIXELS) throw new PngError(`${width}x${height} is too large`);
  if (!Object.hasOwn(CHANNELS, colorType)) throw new PngError(`colour type ${colorType} is not a PNG colour type`);
  const depthOk = depth === 8 || (depth === 16 && colorType !== 3);
  if (!depthOk) throw new PngError(`bit depth ${depth} with colour type ${colorType} is not supported (8-bit, or 16-bit without a palette)`);
  if (compression !== 0 || filter !== 0) throw new PngError("unknown compression or filter method");
  if (interlace !== 0) throw new PngError("interlaced PNGs are not supported");
  if (colorType === 3 && !palette) throw new PngError("palette image without PLTE");
  if (idat.length === 0) throw new PngError("no IDAT data");

  const channels = CHANNELS[colorType];
  const bytesPerPixel = (channels * depth) / 8;
  const stride = width * bytesPerPixel;
  const expected = (stride + 1) * height;
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expected + 1 });
  } catch (error) {
    throw new PngError(`the image data doesn't inflate: ${error.message}`);
  }
  if (raw.length !== expected) throw new PngError(`the image data is ${raw.length} bytes, not ${expected}`);

  // Unfilter in place, scanline by scanline.
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const type = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = dst - stride;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[src + x];
      const a = x >= bytesPerPixel ? pixels[dst + x - bytesPerPixel] : 0;
      const b = y > 0 ? pixels[prev + x] : 0;
      const c = y > 0 && x >= bytesPerPixel ? pixels[prev + x - bytesPerPixel] : 0;
      let out;
      switch (type) {
        case 0:
          out = value;
          break;
        case 1:
          out = value + a;
          break;
        case 2:
          out = value + b;
          break;
        case 3:
          out = value + ((a + b) >> 1);
          break;
        case 4:
          out = value + paeth(a, b, c);
          break;
        default:
          throw new PngError(`unknown filter type ${type} on row ${y}`);
      }
      pixels[dst + x] = out & 0xff;
    }
  }

  // To 8-bit RGBA.
  const data = new Uint8Array(width * height * 4);
  const sample = (i) => (depth === 16 ? pixels[i * 2] : pixels[i]);
  const trnsGrey = colorType === 0 && transparency && transparency.length >= 2 ? (depth === 16 ? transparency.readUInt16BE(0) >> 8 : transparency[1]) : null;
  const trnsRgb =
    colorType === 2 && transparency && transparency.length >= 6
      ? depth === 16
        ? [transparency.readUInt16BE(0) >> 8, transparency.readUInt16BE(2) >> 8, transparency.readUInt16BE(4) >> 8]
        : [transparency[1], transparency[3], transparency[5]]
      : null;
  for (let p = 0; p < width * height; p += 1) {
    const base = p * channels;
    const out = p * 4;
    if (colorType === 0) {
      const g = sample(base);
      data[out] = data[out + 1] = data[out + 2] = g;
      data[out + 3] = trnsGrey !== null && g === trnsGrey ? 0 : 255;
    } else if (colorType === 2) {
      const r = sample(base);
      const g = sample(base + 1);
      const b = sample(base + 2);
      data[out] = r;
      data[out + 1] = g;
      data[out + 2] = b;
      data[out + 3] = trnsRgb && r === trnsRgb[0] && g === trnsRgb[1] && b === trnsRgb[2] ? 0 : 255;
    } else if (colorType === 3) {
      const index = pixels[base];
      if (index * 3 + 2 >= palette.length) throw new PngError(`palette index ${index} is outside the palette`);
      data[out] = palette[index * 3];
      data[out + 1] = palette[index * 3 + 1];
      data[out + 2] = palette[index * 3 + 2];
      data[out + 3] = transparency && index < transparency.length ? transparency[index] : 255;
    } else if (colorType === 4) {
      const g = sample(base);
      data[out] = data[out + 1] = data[out + 2] = g;
      data[out + 3] = sample(base + 1);
    } else {
      data[out] = sample(base);
      data[out + 1] = sample(base + 1);
      data[out + 2] = sample(base + 2);
      data[out + 3] = sample(base + 3);
    }
  }
  return { width, height, data };
}

// The width and height from the IHDR chunk, without decoding the image; null when the bytes
// don't start like a PNG.
export function pngSize(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(SIGNATURE) || buf.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
