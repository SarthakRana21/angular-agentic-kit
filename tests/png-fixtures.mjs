// PNG fixtures for the hover screenshot tests: an encoder in plain Node (node:zlib) and a
// canvas that paints element screenshots pixel by pixel. Not a test file itself.

import { deflateSync } from "node:zlib";
import { crc32 } from "../plugins/angular-kit/lib/png.mjs";

// A PNG of `width` x `height` from RGBA pixels, colour type 2 (RGB) or 6 (RGBA), each row with
// the next of the five filter types (None, Sub, Up, Average, Paeth), as an encoder may choose.
export function encodePng(width, height, rgba, { colorType = 6, filters = [0, 1, 2, 3, 4] } = {}) {
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  const row = (y) => {
    const out = Buffer.alloc(stride);
    for (let x = 0; x < width; x += 1) for (let c = 0; c < channels; c += 1) out[x * channels + c] = rgba[(y * width + x) * 4 + c];
    return out;
  };
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const cur = row(y);
    const type = filters[y % filters.length];
    raw[y * (stride + 1)] = type;
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      const predictor = [0, a, b, (a + b) >> 1, paeth][type];
      raw[y * (stride + 1) + 1 + i] = (cur[i] - predictor) & 0xff;
    }
    prev = cur;
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const body = Buffer.concat([head.subarray(4), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([head.subarray(0, 4), body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// A canvas the size of an element screenshot: fill() a rectangle, a horizontal gradient(), and
// glyphs(): vertical strokes 2 px of ink, 1 px anti-aliased (half ink), 1 px untouched, as text
// and icons are drawn, over whatever is already there.
export const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export function canvas(width, height, background = "#ffffff") {
  const px = new Uint8Array(width * height * 4);
  const set = (x, y, [r, g, b]) => px.set([r, g, b, 255], (y * width + x) * 4);
  const get = (x, y) => Array.from(px.subarray((y * width + x) * 4, (y * width + x) * 4 + 3));
  const api = {
    width,
    height,
    fill(x0, y0, x1, y1, color) {
      for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) set(x, y, hexRgb(color));
      return api;
    },
    gradient(x0, y0, x1, y1, from, to) {
      const [a, b] = [hexRgb(from), hexRgb(to)];
      for (let x = x0; x < x1; x += 1) {
        const t = x1 - x0 > 1 ? (x - x0) / (x1 - x0 - 1) : 0;
        const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
        for (let y = y0; y < y1; y += 1) set(x, y, c);
      }
      return api;
    },
    glyphs(x0, y0, x1, y1, color) {
      const ink = hexRgb(color);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const k = (x - x0) % 4;
          if (k < 2) set(x, y, ink);
          else if (k === 2) set(x, y, get(x, y).map((v, i) => Math.round((v + ink[i]) / 2)));
        }
      }
      return api;
    },
    png(options) {
      return encodePng(width, height, px, options);
    },
  };
  return api.fill(0, 0, width, height, background);
}

