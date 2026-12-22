// The hover screenshots, measured by their pixels. visual-tester hovers each interactive element,
// runs the state probe's hover record (lib/visual-audit-states.js), then takes a screenshot of
// that element alone while it is still hovered (Chrome DevTools MCP take_screenshot with the
// element's uid). The record says where the element is (its rect in CSS px, the device pixel
// ratio, its border, padding and corner radius) and where its text and icons are (each ink's
// rect); this module finds, in the decoded PNG (lib/png.mjs), the colours a user actually sees.
//
// Per ink box (or the element's content box when the DOM names no ink):
//   - the background is the dominant colour of a ring around the box, inside the element's
//     border and outside its rounded corners (colours bucketed at 8 levels per channel; the
//     bucket with the most pixels, averaged);
//   - the ink is, among the box's colour buckets with a meaningful share (at least 0.4% of its
//     pixels and 4 pixels) that aren't background (a colour whose share of the ring is at least
//     half its share of the box is the background showing through: a solid fill, or every step
//     of a gradient), the one that stands out most from what is next to it (the median, over
//     its pixels, of the greatest contrast to another colour within 3 CSS px). A median under
//     1.1, or no such colour, means no distinguishable ink: the text or icon isn't there to see;
//   - the ratio is local, so gradients and images are judged at the worst spot: for each ink
//     pixel the greatest contrast to a non-ink pixel within 3 CSS px (anti-aliased edges are
//     blends, so the greatest is the true neighbour), and the 10th percentile of those.
// A screenshot whose size doesn't match the record's rect times the device pixel ratio isn't
// of that element, and isn't measured.

import { decodePng, PngError } from "./png.mjs";

const decode = (v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const LINEAR = Float64Array.from({ length: 256 }, (_, i) => decode(i));
const luminance = (r, g, b) => 0.2126 * LINEAR[r] + 0.7152 * LINEAR[g] + 0.0722 * LINEAR[b];
const ratioOf = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const hex = ([r, g, b]) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
const round2 = (n) => Math.round(n * 100) / 100;

// Thresholds of the measurement, documented above.
export const PIXEL_RULES = Object.freeze({
  bucketShift: 3, // 8 levels per channel
  minShare: 0.004,
  minPixels: 4,
  noInk: 1.1,
  inkTolerance: 12, // a pixel within 12 per channel of the ink colour is ink
  ringCss: 3, // background ring width around an ink box, CSS px
  windowCss: 3, // local-contrast window radius, CSS px
  percentile: 0.1,
  maxSamples: 6000,
});

// Whether the PNG's size matches the record's rect at its device pixel ratio. Puppeteer rounds
// the clip to whole CSS px and Chrome to whole device px, so up to one CSS px (in device px)
// plus one more is the same element.
export function shotSizeProblem(image, shot) {
  if (!shot || !Array.isArray(shot.rect) || !(shot.rect[2] > 0) || !(shot.rect[3] > 0)) return "the hover record has no element rect";
  const dpr = shot.dpr > 0 ? shot.dpr : 1;
  const width = shot.rect[2] * dpr;
  const height = shot.rect[3] * dpr;
  const tolerance = Math.ceil(dpr) + 1;
  if (Math.abs(image.width - width) > tolerance || Math.abs(image.height - height) > tolerance) {
    return `the screenshot is ${image.width}x${image.height} px, and the element recorded is ${round2(width)}x${round2(height)} device px (${shot.rect[2]}x${shot.rect[3]} CSS px at ${dpr}x): it isn't a screenshot of that element alone`;
  }
  return null;
}

// The image's pixels composited over white (a screenshot is opaque; omitBackground isn't used),
// with each pixel's relative luminance.
function prepare(image) {
  const n = image.width * image.height;
  const rgb = new Uint8Array(n * 3);
  const lum = new Float64Array(n);
  for (let p = 0; p < n; p += 1) {
    const a = image.data[p * 4 + 3] / 255;
    const r = Math.round(image.data[p * 4] * a + 255 * (1 - a));
    const g = Math.round(image.data[p * 4 + 1] * a + 255 * (1 - a));
    const b = Math.round(image.data[p * 4 + 2] * a + 255 * (1 - a));
    rgb[p * 3] = r;
    rgb[p * 3 + 1] = g;
    rgb[p * 3 + 2] = b;
    lum[p] = luminance(r, g, b);
  }
  return { width: image.width, height: image.height, rgb, lum };
}

// The element's interior in image px: inside its border, outside its rounded corners.
function interiorOf(img, shot) {
  const sx = img.width / shot.rect[2];
  const sy = img.height / shot.rect[3];
  const [bt, br, bb, bl] = (shot.border || [0, 0, 0, 0]).map((v) => Number(v) || 0);
  const x0 = Math.min(img.width, Math.round(bl * sx));
  const y0 = Math.min(img.height, Math.round(bt * sy));
  const x1 = Math.max(x0, img.width - Math.round(br * sx));
  const y1 = Math.max(y0, img.height - Math.round(bb * sy));
  const radius = Math.max(0, Number(shot.radius) || 0) * Math.min(sx, sy);
  const inside = (x, y) => {
    if (x < x0 || y < y0 || x >= x1 || y >= y1) return false;
    if (radius <= 0) return true;
    const cx = x < radius ? radius : x >= img.width - radius ? img.width - radius : null;
    const cy = y < radius ? radius : y >= img.height - radius ? img.height - radius : null;
    if (cx === null || cy === null) return true;
    return Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= radius - 1;
  };
  return { sx, sy, x0, y0, x1, y1, inside };
}

const keyOf = (img, p, shift) => ((img.rgb[p * 3] >> shift) << 10) | ((img.rgb[p * 3 + 1] >> shift) << 5) | (img.rgb[p * 3 + 2] >> shift);

// The most common colour among `pixels` (indices), bucketed and averaged.
function dominant(img, pixels, shift) {
  const buckets = new Map();
  for (const p of pixels) {
    const k = keyOf(img, p, shift);
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = { n: 0, r: 0, g: 0, b: 0 }));
    b.n += 1;
    b.r += img.rgb[p * 3];
    b.g += img.rgb[p * 3 + 1];
    b.b += img.rgb[p * 3 + 2];
  }
  let best = null;
  for (const b of buckets.values()) if (!best || b.n > best.n) best = b;
  return best ? [best.r / best.n, best.g / best.n, best.b / best.n] : null;
}

// One box measured: { ratio, ink, background, noInk, inkPixels } or { unmeasurable }.
function measureBox(img, interior, box) {
  const rules = PIXEL_RULES;
  const scale = Math.min(interior.sx, interior.sy);
  const x0 = Math.max(interior.x0, Math.floor(box.x0) - 1);
  const y0 = Math.max(interior.y0, Math.floor(box.y0) - 1);
  const x1 = Math.min(interior.x1, Math.ceil(box.x1) + 1);
  const y1 = Math.min(interior.y1, Math.ceil(box.y1) + 1);
  if (x1 - x0 < 1 || y1 - y0 < 1) return { unmeasurable: "the ink's box is outside the screenshot" };
  const region = [];
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) if (interior.inside(x, y)) region.push(y * img.width + x);
  if (region.length === 0) return { unmeasurable: "the ink's box has no pixels inside the element" };
  const m = Math.max(2, Math.round(rules.ringCss * scale));
  const ring = [];
  for (let y = Math.max(0, y0 - m); y < Math.min(img.height, y1 + m); y += 1) {
    for (let x = Math.max(0, x0 - m); x < Math.min(img.width, x1 + m); x += 1) {
      if (x >= x0 && x < x1 && y >= y0 && y < y1) continue;
      if (interior.inside(x, y)) ring.push(y * img.width + x);
    }
  }
  // An ink box that fills the element has no ring inside it: its own edge pixels stand in.
  const hasRing = ring.length >= 8;
  const edge = hasRing ? ring : region.filter((p) => {
    const x = p % img.width;
    const y = (p - x) / img.width;
    return x === x0 || y === y0 || x === x1 - 1 || y === y1 - 1;
  });
  const bg = dominant(img, edge, rules.bucketShift);
  const bgLum = luminance(Math.round(bg[0]), Math.round(bg[1]), Math.round(bg[2]));

  const buckets = new Map();
  for (const p of region) {
    const k = keyOf(img, p, rules.bucketShift);
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = { n: 0, r: 0, g: 0, b: 0 }));
    b.n += 1;
    b.r += img.rgb[p * 3];
    b.g += img.rgb[p * 3 + 1];
    b.b += img.rgb[p * 3 + 2];
  }
  const ringCounts = new Map();
  if (hasRing) for (const p of ring) ringCounts.set(keyOf(img, p, rules.bucketShift), (ringCounts.get(keyOf(img, p, rules.bucketShift)) || 0) + 1);
  const minCount = Math.max(rules.minPixels, Math.ceil(rules.minShare * region.length));
  const candidates = [];
  for (const [k, b] of buckets) {
    if (b.n < minCount) continue;
    const inRing = ringCounts.get(k) || 0;
    if (hasRing && inRing >= 2 && inRing / ring.length >= 0.5 * (b.n / region.length)) continue;
    const color = [b.r / b.n, b.g / b.n, b.b / b.n];
    candidates.push({ color, n: b.n, lum: luminance(Math.round(color[0]), Math.round(color[1]), Math.round(color[2])) });
  }
  const tol = rules.inkTolerance;
  const w = Math.max(2, Math.round(rules.windowCss * scale));
  const near = (p, color) => Math.abs(img.rgb[p * 3] - color[0]) <= tol && Math.abs(img.rgb[p * 3 + 1] - color[1]) <= tol && Math.abs(img.rgb[p * 3 + 2] - color[2]) <= tol;
  // For each pixel of a colour, the greatest contrast to a pixel of another colour nearby, sorted.
  const localContrasts = (cand, limit) => {
    const pixels = region.filter((p) => near(p, cand.color));
    const step = Math.max(1, Math.ceil(pixels.length / limit));
    const out = [];
    for (let i = 0; i < pixels.length; i += step) {
      const p = pixels[i];
      const px = p % img.width;
      const py = (p - px) / img.width;
      let best = 0;
      for (let y = Math.max(interior.y0, py - w); y <= Math.min(interior.y1 - 1, py + w); y += 1) {
        for (let x = Math.max(interior.x0, px - w); x <= Math.min(interior.x1 - 1, px + w); x += 1) {
          const q = y * img.width + x;
          if (!interior.inside(x, y) || near(q, cand.color)) continue;
          const r = ratioOf(cand.lum, img.lum[q]);
          if (r > best) best = r;
        }
      }
      if (best > 0) out.push(best);
    }
    return { pixels: pixels.length, values: out.sort((a, b) => a - b) };
  };
  // The ink: of the twelve most common candidates, the one standing out most from its own
  // surroundings (the median of its local contrasts). A glyph's core beats its anti-aliased edge,
  // and a step of a gradient (no edge of its own) never wins over a glyph on it.
  let best = null;
  for (const cand of candidates.sort((a, b) => b.n - a.n).slice(0, 12)) {
    const sample = localContrasts(cand, 400);
    const median = sample.values.length ? sample.values[Math.floor(sample.values.length / 2)] : ratioOf(cand.lum, bgLum);
    if (!best || median > best.median) best = { cand, median };
  }
  if (!best || best.median < rules.noInk) {
    return { noInk: true, ratio: round2(Math.max(1, best ? best.median : 1)), ink: best ? hex(best.cand.color) : null, background: hex(bg), inkPixels: 0 };
  }
  const all = localContrasts(best.cand, rules.maxSamples);
  const ratio = all.values.length ? all.values[Math.min(all.values.length - 1, Math.floor(rules.percentile * all.values.length))] : best.median;
  return { noInk: ratio < rules.noInk, ratio: round2(ratio), ink: hex(best.cand.color), background: hex(bg), inkPixels: all.pixels };
}

// The boxes to measure, in image px: each ink with a rect inside the element; else the content
// box (inside border and padding), or the interior when padding leaves nothing.
function boxesOf(img, interior, record) {
  const shot = record.shot;
  const [sx0, sy0] = shot.rect;
  const boxes = [];
  for (const ink of record.inks || []) {
    if (!Array.isArray(ink.rect) || !(ink.rect[2] > 0) || !(ink.rect[3] > 0)) continue;
    const box = {
      x0: (ink.rect[0] - sx0) * interior.sx,
      y0: (ink.rect[1] - sy0) * interior.sy,
      x1: (ink.rect[0] + ink.rect[2] - sx0) * interior.sx,
      y1: (ink.rect[1] + ink.rect[3] - sy0) * interior.sy,
    };
    if (box.x1 <= interior.x0 || box.y1 <= interior.y0 || box.x0 >= interior.x1 || box.y0 >= interior.y1) continue;
    boxes.push({ ink, box });
  }
  if (boxes.length) return boxes;
  const [pt, pr, pb, pl] = (shot.padding || [0, 0, 0, 0]).map((v) => Number(v) || 0);
  let box = { x0: interior.x0 + pl * interior.sx, y0: interior.y0 + pt * interior.sy, x1: interior.x1 - pr * interior.sx, y1: interior.y1 - pb * interior.sy };
  if (box.x1 - box.x0 < 2 || box.y1 - box.y0 < 2) box = { x0: interior.x0, y0: interior.y0, x1: interior.x1, y1: interior.y1 };
  return [{ ink: null, box }];
}

// Whether a hover record says the element shows text or an icon: the DOM found an ink, or the
// probe saw pseudo-element content, an image, a placeholder or a control's own glyph.
export function hasContent(record) {
  if ((record.inks || []).length) return true;
  const c = record.content || {};
  return Boolean(c.text || c.icon || c.image || c.pseudo || c.placeholder || c.control);
}

// The contrast an ink needs: 4.5:1 for text (3:1 when large), 3:1 for icons and images
// (WCAG 2.2 SC 1.4.3, 1.4.11). `large(size, weight)` is the analyser's isLargeText.
export function requiredFor(ink, record, opts, large) {
  if (ink) return ink.kind === "text" || ink.kind === "placeholder" ? (large(ink.size, ink.weight) ? opts.contrastLarge : opts.contrastNormal) : opts.nonTextContrast;
  return record.content && (record.content.text || record.content.placeholder) ? opts.contrastNormal : opts.nonTextContrast;
}

// One hover screenshot (PNG bytes) against its record: { unmeasurable } or { boxes: [{ ink,
// required, ratio, noInk, ink colour, background }], worst }. `opts` holds the analyser's
// thresholds; `large` its isLargeText.
export function analyseShot(png, record, opts, large) {
  let image;
  try {
    image = decodePng(png);
  } catch (error) {
    return { unmeasurable: error instanceof PngError ? `the screenshot can't be decoded: ${error.message}` : `the screenshot can't be read: ${error.message}` };
  }
  const sizeProblem = shotSizeProblem(image, record.shot);
  if (sizeProblem) return { unmeasurable: sizeProblem };
  const img = prepare(image);
  const interior = interiorOf(img, record.shot);
  if (interior.x1 - interior.x0 < 1 || interior.y1 - interior.y0 < 1) return { unmeasurable: "the element has no pixels inside its border" };
  const content = hasContent(record);
  const results = [];
  for (const { ink, box } of boxesOf(img, interior, record)) {
    const measured = measureBox(img, interior, box);
    if (measured.unmeasurable) {
      results.push({ ink, unmeasurable: measured.unmeasurable });
      continue;
    }
    results.push({ ink, required: content ? requiredFor(ink, record, opts, large) : null, ...measured });
  }
  const judged = results.filter((r) => !r.unmeasurable && r.required);
  if (judged.length === 0) {
    const reason = results.find((r) => r.unmeasurable)?.unmeasurable;
    return content && reason ? { unmeasurable: reason } : { boxes: results, worst: null, content };
  }
  const score = (r) => (r.noInk ? 0 : r.ratio / r.required);
  const worst = judged.reduce((a, b) => (score(b) < score(a) ? b : a));
  return { boxes: results, worst, content, size: [image.width, image.height] };
}
