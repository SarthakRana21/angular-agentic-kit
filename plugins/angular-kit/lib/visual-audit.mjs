// visual-tester's measured UI audit, the Node half. lib/visual-audit-page.js runs in the
// page (Chrome DevTools MCP evaluate_script) and returns one "collection" per viewport;
// analyseVisual() turns one or more collections into checks with numbers, and
// formatReport() writes them as markdown. Everything here is a pure function of the
// collected JSON, so the checks are tested without a browser (tests/visual-audit.test.mjs).
//
// There are no project design rules: the design system is inferred from the page itself,
// from the custom properties on :root (the "tokens") and from the values most elements use.
//
// Statuses: fail = a measurable rule is broken that a standard defines (WCAG 2.2 AA) or that
// is plainly a defect (page scrolls sideways, text spills out, targets overlap); warn = an
// inconsistency with the page's own design system, or a value that can't be measured;
// pass = nothing found. suggestedSeverity() maps a check to an issue severity.
//
// lib/visual-audit-states.js is the second in-page script. Run with no argument it returns a
// "states" collection: focus measured for real, :hover/:active/:focus-visible rules read from
// the stylesheets, predicted hover and pressed colours, motion. Run with one element after
// the MCP hover tool hovered it, it returns the "hover" store: the hovered colours of every
// element recorded so far, with each element's rect for the screenshot of it taken right
// after. analyseVisual() takes all three kinds together; the states.* checks come from the
// states and hover collections, and states.hover-pixels from the hover screenshots
// (lib/visual-pixels.mjs), which a hover collection carries in `shots` when they were loaded
// (loadHoverShots; the CLI loads them next to each hover file).
//
// CLI: node visual-audit.mjs <collection.json>... [--json]
//      prints the markdown report (or the result as JSON) for the collections given (audit,
//      states and hover files, in any mix), with each hover file's screenshots.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyseShot, hasContent } from "./visual-pixels.mjs";

const LIB = path.dirname(fileURLToPath(import.meta.url));
export const COLLECTION_KIND = "angular-kit/visual-audit";
export const COLLECTION_VERSION = 3;
export const COLLECTOR_PATH = path.join(LIB, "visual-audit-page.js");
export const STATES_KIND = "angular-kit/visual-states";
export const HOVER_KIND = "angular-kit/visual-hover";
export const STATES_VERSION = 2;
export const STATES_PATH = path.join(LIB, "visual-audit-states.js");
// The widths a page state is measured at: audit, states and every interactive element hovered,
// recorded and screenshotted. Each width hovers for real: touch screens have no persistent
// hover, but phones and tablets with a mouse or trackpad do, a tap leaves :hover on the
// element it hit, and a page can lay out (and style) its controls differently at each width.
export const STATES_WIDTHS = Object.freeze([375, 768, 1280]);
// A hover record's screenshot: the hover file's path with ".json" replaced by ".e<order>.png",
// <order> the element's order in the states file (the record's `order`).
export const HOVER_SHOT = /\.e(\d+)\.png$/i;
export const hoverShotPath = (hoverFile, order) => `${String(hoverFile).replace(/\.json$/i, "")}.e${order}.png`;

// The collector's source: the `function` argument for evaluate_script.
export function collectorSource() {
  return readFileSync(COLLECTOR_PATH, "utf8");
}

// The state probe's source.
export function statesSource() {
  return readFileSync(STATES_PATH, "utf8");
}

export const DEFAULT_OPTIONS = Object.freeze({
  // typography
  maxFontFamilies: 2, // distinct first families in text, code/pre/kbd/samp left out
  maxFontSizes: 10, // distinct font-size clusters
  maxFontWeights: 3, // distinct font weights
  fontSizeTolerancePx: 0.5, // sizes this close are one size
  oneOffMaxUses: 1, // a value used by this many elements or fewer is a one-off
  bodyTextMinLength: 40, // characters of own text that make an element body text
  lineHeightMin: 1.3, // body text line-height / font-size
  lineHeightMax: 2,
  lineHeightModeTolerance: 0.15, // body text ratio further than this from the page's usual ratio
  // alignment and repeated items
  alignTolerancePx: 1,
  sizeTolerancePx: 1,
  minGroupSize: 3, // a row, column or repeated group needs this many items to have a mode
  // spacing
  spacingTolerancePx: 1, // distance from the nearest multiple of the base unit
  spacingIgnoreBelowPx: 2, // hairline values (1px, 2px) are not spacing
  baseUnitCandidates: [8, 6, 5, 4],
  baseUnitCoverage: 0.8, // share of spacing values a base unit must explain
  // colour (WCAG 2.2 SC 1.4.3)
  contrastNormal: 4.5,
  contrastLarge: 3,
  largeTextPx: 24, // 18pt
  largeBoldTextPx: 18.66, // 14pt
  largeBoldWeight: 700,
  paletteTolerance: 2, // 8-bit channel difference that still matches a token colour
  nearColorDistance: 12, // RGB distance of an accidental near-duplicate colour
  paletteIgnore: ["#ffffff", "#000000"],
  // layout
  viewportTolerancePx: 1,
  // visibility
  clipTolerancePx: 2, // content cut off by more than this on a side is clipped
  // states (WCAG 2.2 SC 1.4.11, 2.4.7)
  nonTextContrast: 3, // focus indicators and icons against what is next to them
  invisibleContrast: 1.5, // text or icons below this in a state are as good as invisible
  // accessibility (WCAG 2.2 SC 2.5.8)
  targetSizePx: 24,
  // components
  maxRadii: 4,
  maxShadows: 4,
  // severity
  mediumDeviationPx: 4, // alignment, size or gap deviation above this is medium, else low
  overlapHighShare: 0.25, // overlap covering this share of the smaller target is high
  // report
  maxOffenders: 25,
});

export const CHECKS = Object.freeze({
  "typography.font-families": { area: "typography", category: "visual", title: "Font families" },
  "typography.font-sizes": { area: "typography", category: "visual", title: "Font-size scale" },
  "typography.font-weights": { area: "typography", category: "visual", title: "Font weights" },
  "typography.headings": { area: "typography", category: "visual", title: "Heading styles per level" },
  "typography.line-height": { area: "typography", category: "visual", title: "Body text line-height" },
  "alignment.edges": { area: "alignment", category: "visual", title: "Edges in flex and grid rows and columns" },
  "alignment.repeated-sizes": { area: "alignment", category: "visual", title: "Sizes of repeated items" },
  "alignment.text-align": { area: "alignment", category: "visual", title: "Text alignment within a container" },
  "spacing.scale": { area: "spacing", category: "visual", title: "Spacing on the base scale" },
  "spacing.repeated-gaps": { area: "spacing", category: "visual", title: "Gaps between repeated items" },
  "colour.contrast": { area: "colour", category: "accessibility", title: "Text contrast (WCAG 2.2 AA, 1.4.3)" },
  "colour.palette": { area: "colour", category: "visual", title: "Colours outside the palette" },
  "layout.page-scroll": { area: "layout", category: "visual", title: "Horizontal page scroll" },
  "layout.outside-viewport": { area: "layout", category: "visual", title: "Content beyond the viewport width" },
  "layout.text-overflow": { area: "layout", category: "visual", title: "Overflowing or clipped text" },
  "layout.interactive-overlap": { area: "layout", category: "functional", title: "Overlapping interactive elements" },
  // A covered control takes no click (functional); covered text only hides (visual).
  "visibility.occluded": { area: "visibility", category: "functional", categoryByStatus: { warn: "visual" }, title: "Covered text and controls" },
  "visibility.clipped": { area: "visibility", category: "visual", title: "Content cut off or collapsed" },
  "a11y.document": { area: "accessibility", category: "accessibility", title: "Document language and title (2.4.2, 3.1.1)" },
  "a11y.images-alt": { area: "accessibility", category: "accessibility", title: "Image text alternatives (1.1.1)" },
  "a11y.form-labels": { area: "accessibility", category: "accessibility", title: "Form control labels (1.3.1, 4.1.2)" },
  "a11y.accessible-names": { area: "accessibility", category: "accessibility", title: "Button and link names (4.1.2)" },
  "a11y.heading-order": { area: "accessibility", category: "accessibility", title: "Heading levels in order" },
  "a11y.target-size": { area: "accessibility", category: "accessibility", title: "Target size (WCAG 2.2 AA, 2.5.8)" },
  "a11y.tabindex": { area: "accessibility", category: "accessibility", title: "Positive tabindex" },
  "a11y.keyboard": { area: "accessibility", category: "accessibility", title: "Clickables a keyboard can reach (2.1.1)" },
  "components.border-radius": { area: "components", category: "visual", title: "Border-radius variety" },
  "components.box-shadow": { area: "components", category: "visual", title: "Box-shadow variety" },
  "responsive.viewport-specific": { area: "responsive", category: "visual", title: "Findings at some viewports only" },
  // From the states collections (lib/visual-audit-states.js, no argument).
  "states.focus-visible": { area: "states", category: "accessibility", source: "states", title: "Visible focus indicator (2.4.7, 1.4.11)" },
  "states.focus-contrast": { area: "states", category: "accessibility", source: "states", title: "Text contrast while focused (1.4.3, 1.4.11)" },
  "states.hover-contrast-predicted": { area: "states", category: "accessibility", source: "states", title: "Predicted text contrast while hovered (1.4.3, 1.4.11)" },
  "states.active-contrast-predicted": { area: "states", category: "accessibility", source: "states", title: "Predicted text contrast while pressed (1.4.3, 1.4.11)" },
  "states.hover": { area: "states", category: "visual", source: "states", title: "Hover feedback" },
  "states.active": { area: "states", category: "visual", source: "states", title: "Click feedback" },
  "states.layout-shift": { area: "states", category: "visual", source: "states", title: "Layout that moves on hover or focus" },
  "states.reduced-motion": { area: "states", category: "visual", source: "states", title: "Motion without a reduced-motion alternative" },
  // From the hover store (lib/visual-audit-states.js with the hovered element).
  "states.hover-contrast": { area: "states", category: "accessibility", source: "hover", title: "Text contrast while hovered (1.4.3, 1.4.11)" },
  // From the hover screenshots (lib/visual-pixels.mjs), one per hover record.
  "states.hover-pixels": { area: "states", category: "accessibility", source: "hover", title: "Contrast in the hover screenshot (1.4.3, 1.4.11)" },
});

// The checks whose failure below opts.invisibleContrast (suggested severity critical) can't be
// dismissed: the text or icon is invisible in that state. A predicted one is replaced by a real
// hover measurement at its width.
export const UNDISMISSABLE_CRITICAL = Object.freeze(["states.hover-contrast", "states.hover-contrast-predicted", "states.focus-contrast", "states.hover-pixels"]);
// The checks covered element by element: a finding (or a reopened issue) covers the offenders
// whose selectors its title, location or actual names, not the whole check.
export const PER_ELEMENT = Object.freeze(["states.hover-contrast", "states.hover-pixels", "states.focus-contrast", "states.hover-contrast-predicted", "states.active-contrast-predicted", "a11y.keyboard"]);

// The category a check result takes: its status's, when the check has one per status.
export function checkCategory(id, status) {
  const meta = CHECKS[id];
  if (!meta) return null;
  return meta.categoryByStatus?.[status] ?? meta.category;
}

const STATUS_RANK = { pass: 0, warn: 1, fail: 2 };
const SEVERITY_RANK = { low: 1, medium: 2, high: 3, critical: 4 };
const CODE_TAGS = new Set(["code", "pre", "kbd", "samp"]);
const BODY_TAGS = new Set(["p", "li", "dd", "td", "blockquote", "figcaption"]);
const GENERIC_FAMILIES = new Set([
  "serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif",
  "ui-monospace", "ui-rounded", "emoji", "math", "fangsong", "-apple-system", "blinkmacsystemfont",
]);
const NAMED_ROLES = new Set(["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem"]);
const BUTTON_INPUTS = new Set(["submit", "button", "reset", "image"]);

// ---------- numbers ----------

const round2 = (n) => Math.round(n * 100) / 100;
const fmt = (n) => String(round2(n));

// Groups numbers that lie within `tolerance` of the group's smallest value. Each cluster's
// value is its most used member. Returns clusters sorted by value.
export function clusterValues(items, valueOf = (x) => x, tolerance = 0.5) {
  const sorted = items.map((item) => ({ item, value: valueOf(item) })).filter((e) => Number.isFinite(e.value));
  sorted.sort((a, b) => a.value - b.value);
  const clusters = [];
  for (const entry of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && entry.value - last.start <= tolerance) last.entries.push(entry);
    else clusters.push({ start: entry.value, entries: [entry] });
  }
  return clusters.map(({ entries }) => {
    const counts = new Map();
    for (const e of entries) counts.set(e.value, (counts.get(e.value) || 0) + 1);
    let value = entries[0].value;
    for (const [v, c] of counts) if (c > counts.get(value)) value = v;
    return { value, count: entries.length, items: entries.map((e) => e.item) };
  });
}

// The value that the most numbers lie within `tolerance` of, and how many do.
export function modeWithin(values, tolerance) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  let best = { value: null, count: 0 };
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    while (sorted[lo] < sorted[i] - tolerance) lo += 1;
    if (hi < i) hi = i;
    while (hi + 1 < sorted.length && sorted[hi + 1] <= sorted[i] + tolerance) hi += 1;
    const count = hi - lo + 1;
    if (count > best.count) best = { value: sorted[i], count };
  }
  return best;
}

const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));

// The spacing base unit: a unit token (`--spacing` and the like), else the greatest common
// divisor of the spacing tokens, else the largest candidate that explains at least
// `baseUnitCoverage` of the used values (each within 0.5px of a multiple).
export function inferBaseUnit(values, tokens = {}, options = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const smallest = Math.min(...opts.baseUnitCandidates);
  if (tokens.spacingUnit >= 1) return { unit: tokens.spacingUnit, source: "token", coverage: null };
  const tokenValues = (tokens.spacing || []).filter((v) => v >= 2 && Math.abs(v - Math.round(v)) < 0.01).map(Math.round);
  if (tokenValues.length >= 3) {
    const divisor = tokenValues.reduce((a, b) => gcd(a, b));
    if (divisor >= smallest && divisor <= 16) return { unit: divisor, source: "tokens", coverage: null };
  }
  const used = values.filter((v) => Number.isFinite(v) && v > 0);
  if (used.length === 0) return { unit: null, source: "none", coverage: null };
  const coverageOf = (unit) => used.filter((v) => Math.abs(v - Math.round(v / unit) * unit) <= 0.5).length / used.length;
  let best = { unit: null, coverage: -1 };
  for (const unit of [...opts.baseUnitCandidates].sort((a, b) => b - a)) {
    const coverage = coverageOf(unit);
    if (coverage >= opts.baseUnitCoverage) return { unit, source: "values", coverage: round2(coverage) };
    if (coverage > best.coverage) best = { unit, coverage };
  }
  return { unit: null, source: "none", coverage: round2(best.coverage), best: best.unit };
}

// ---------- colour ----------

const NAMED_COLORS = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255],
  gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192], maroon: [128, 0, 0], navy: [0, 0, 128],
  purple: [128, 0, 128], teal: [0, 128, 128], olive: [128, 128, 0], lime: [0, 255, 0], aqua: [0, 255, 255],
  cyan: [0, 255, 255], fuchsia: [255, 0, 255], magenta: [255, 0, 255], yellow: [255, 255, 0], orange: [255, 165, 0],
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const encodeSrgb = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const decodeSrgb = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const mul = (m, [a, b, c]) => m.map((row) => row[0] * a + row[1] * b + row[2] * c);
const XYZ_D65_TO_LINEAR_SRGB = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];
const D50_TO_D65 = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];
const LINEAR_P3_TO_XYZ_D65 = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.04511338185890264, 1.043944368900976],
];
const fromLinearSrgb = ([r, g, b], a) => ({
  r: clamp01(encodeSrgb(r)) * 255,
  g: clamp01(encodeSrgb(g)) * 255,
  b: clamp01(encodeSrgb(b)) * 255,
  a,
});
const labToLinearSrgb = (L, a, b) => {
  const kappa = 24389 / 27;
  const epsilon = 216 / 24389;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const xr = fx ** 3 > epsilon ? fx ** 3 : (116 * fx - 16) / kappa;
  const yr = L > kappa * epsilon ? fy ** 3 : L / kappa;
  const zr = fz ** 3 > epsilon ? fz ** 3 : (116 * fz - 16) / kappa;
  const xyzD50 = [xr * 0.3457 / 0.3585, yr, (zr * (1 - 0.3457 - 0.3585)) / 0.3585];
  return mul(XYZ_D65_TO_LINEAR_SRGB, mul(D50_TO_D65, xyzD50));
};
const oklabToLinearSrgb = (L, a, b) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
};
const hueOf = (token) => {
  const m = /^(-?[\d.]+)(deg|rad|grad|turn)?$/.exec(token);
  if (!m) return token === "none" ? 0 : NaN;
  const n = parseFloat(m[1]);
  return m[2] === "rad" ? (n * 180) / Math.PI : m[2] === "grad" ? n * 0.9 : m[2] === "turn" ? n * 360 : n;
};
// A component: a number, a percentage of `percentOf`, or `none` (0).
const component = (token, percentOf) => {
  if (token === "none") return 0;
  if (token.endsWith("%")) return (parseFloat(token) / 100) * percentOf;
  return parseFloat(token);
};
const alphaComponent = (token) => (token === undefined ? 1 : clamp01(component(token, 1)));
const hslToRgb = (h, s, l) => {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
};

const linearSrgbToOklab = ([r, g, b]) => {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const LINEAR_SRGB_TO_XYZ_D65 = [
  [0.41239079926595934, 0.357584339383878, 0.1804807884018343],
  [0.21263900587151027, 0.715168678767756, 0.07219231536073371],
  [0.01933081871559182, 0.11919477979462598, 0.9505321522496607],
];
// The interpolation spaces color-mix() is read in: to and from linear sRGB.
const MIX_SPACES = {
  srgb: { to: (c) => c.map(encodeSrgb), from: (c) => c.map(decodeSrgb) },
  "srgb-linear": { to: (c) => c, from: (c) => c },
  oklab: { to: linearSrgbToOklab, from: ([L, a, b]) => oklabToLinearSrgb(L, a, b) },
  xyz: { to: (c) => mul(LINEAR_SRGB_TO_XYZ_D65, c), from: (c) => mul(XYZ_D65_TO_LINEAR_SRGB, c) },
  "xyz-d65": { to: (c) => mul(LINEAR_SRGB_TO_XYZ_D65, c), from: (c) => mul(XYZ_D65_TO_LINEAR_SRGB, c) },
};
// CSS Color 5 color-mix(in <space>, <colour> [<p>]?, <colour> [<p>]?): percentages normalised
// (a missing one is the rest of 100%, a sum under 100% scales the alpha), mixed with
// premultiplied alpha in the space given. Spaces with hue (hsl, lch, oklch) aren't read.
function colorMix(body, context) {
  const parts = splitTopLevel(body, ",");
  if (parts.length !== 3) return null;
  const space = /^in\s+([a-z0-9-]+)$/.exec(parts[0]);
  if (!space || !Object.hasOwn(MIX_SPACES, space[1])) return null;
  const item = (text) => {
    const m = /^(.*?)(?:\s+(-?[\d.]+)%)?$/.exec(text);
    const pct = /^(-?[\d.]+)%\s+(.*)$/.exec(text);
    const colorText = pct ? pct[2] : m[1];
    const p = pct ? parseFloat(pct[1]) : m[2] !== undefined ? parseFloat(m[2]) : null;
    return { color: parseColor(colorText, context), p };
  };
  const a = item(parts[1]);
  const b = item(parts[2]);
  if (!a.color || !b.color) return null;
  let pa = a.p;
  let pb = b.p;
  if (pa === null && pb === null) pa = pb = 50;
  else if (pa === null) pa = 100 - pb;
  else if (pb === null) pb = 100 - pa;
  const sum = pa + pb;
  if (!(sum > 0)) return null;
  const wa = pa / sum;
  const wb = pb / sum;
  const { to, from } = MIX_SPACES[space[1]];
  const lin = (c) => to([c.r, c.g, c.b].map((v) => decodeSrgb(v / 255)));
  const ca = lin(a.color);
  const cb = lin(b.color);
  const alpha = a.color.a * wa + b.color.a * wb;
  if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mixed = ca.map((v, i) => (v * a.color.a * wa + cb[i] * b.color.a * wb) / alpha);
  return fromLinearSrgb(from(mixed), clamp01(alpha * Math.min(1, sum / 100)));
}

// Parses a CSS colour into sRGB channels 0..255 (gamut-clipped) and alpha 0..1, or null for
// a colour this module can't read (currentcolor, system colours, unsupported spaces).
// light-dark() takes its first colour, or its second when `context.dark` (the page's canvas is
// dark).
export function parseColor(input, context = {}) {
  const text = String(input == null ? "" : input).trim().toLowerCase();
  if (!text) return null;
  const nested = /^(color-mix|light-dark)\((.*)\)$/.exec(text);
  if (nested) {
    if (nested[1] === "color-mix") return colorMix(nested[2], context);
    const options = splitTopLevel(nested[2], ",");
    return options.length === 2 ? parseColor(options[context.dark ? 1 : 0], context) : null;
  }
  if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (NAMED_COLORS[text]) {
    const [r, g, b] = NAMED_COLORS[text];
    return { r, g, b, a: 1 };
  }
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text);
  if (hex) {
    let digits = hex[1];
    if (digits.length <= 4) digits = [...digits].map((d) => d + d).join("");
    const at = (i) => parseInt(digits.slice(i, i + 2), 16);
    return { r: at(0), g: at(2), b: at(4), a: digits.length === 8 ? at(6) / 255 : 1 };
  }
  const fn = /^([a-z-]+)\((.*)\)$/.exec(text);
  if (!fn) return null;
  const [, name, body] = fn;
  let parts;
  let alpha;
  if (body.includes(",")) {
    parts = body.split(",").map((p) => p.trim());
    if (parts.length === 4) alpha = parts.pop();
  } else {
    const [main, slashAlpha] = body.split("/").map((p) => p.trim());
    parts = main.split(/\s+/).filter(Boolean);
    alpha = slashAlpha;
  }
  const a = alphaComponent(alpha);
  if (Number.isNaN(a)) return null;
  let result = null;
  if ((name === "rgb" || name === "rgba") && parts.length === 3) {
    const [r, g, b] = parts.map((p) => clamp01(component(p, 255) / 255) * 255);
    result = { r, g, b, a };
  } else if ((name === "hsl" || name === "hsla") && parts.length === 3) {
    const [r, g, b] = hslToRgb(((hueOf(parts[0]) % 360) + 360) % 360, clamp01(component(parts[1], 100) / 100), clamp01(component(parts[2], 100) / 100));
    result = { r, g, b, a };
  } else if (name === "color" && parts.length === 4) {
    const [space, ...rest] = parts;
    const [x, y, z] = rest.map((p) => component(p, 1));
    if (space === "srgb") result = { r: clamp01(x) * 255, g: clamp01(y) * 255, b: clamp01(z) * 255, a };
    else if (space === "srgb-linear") result = fromLinearSrgb([x, y, z], a);
    else if (space === "display-p3") result = fromLinearSrgb(mul(XYZ_D65_TO_LINEAR_SRGB, mul(LINEAR_P3_TO_XYZ_D65, [x, y, z].map(decodeSrgb))), a);
    else if (space === "xyz" || space === "xyz-d65") result = fromLinearSrgb(mul(XYZ_D65_TO_LINEAR_SRGB, [x, y, z]), a);
  } else if (name === "lab" && parts.length === 3) {
    result = fromLinearSrgb(labToLinearSrgb(component(parts[0], 100), component(parts[1], 125), component(parts[2], 125)), a);
  } else if (name === "lch" && parts.length === 3) {
    const L = component(parts[0], 100);
    const C = component(parts[1], 150);
    const h = (hueOf(parts[2]) * Math.PI) / 180;
    result = fromLinearSrgb(labToLinearSrgb(L, C * Math.cos(h), C * Math.sin(h)), a);
  } else if (name === "oklab" && parts.length === 3) {
    result = fromLinearSrgb(oklabToLinearSrgb(component(parts[0], 1), component(parts[1], 0.4), component(parts[2], 0.4)), a);
  } else if (name === "oklch" && parts.length === 3) {
    const L = component(parts[0], 1);
    const C = component(parts[1], 0.4);
    const h = (hueOf(parts[2]) * Math.PI) / 180;
    result = fromLinearSrgb(oklabToLinearSrgb(L, C * Math.cos(h), C * Math.sin(h)), a);
  }
  if (!result || [result.r, result.g, result.b].some((v) => !Number.isFinite(v))) return null;
  return result;
}

const hex2 = (v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");
export function toHex(color) {
  const base = `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`;
  return color.a >= 1 ? base : `${base}${hex2(color.a * 255)}`;
}

// Source-over compositing of `top` on `bottom`, in gamma-encoded sRGB as browsers paint.
export function composite(top, bottom) {
  const a = top.a + bottom.a * (1 - top.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const channel = (t, b) => (t * top.a + b * bottom.a * (1 - top.a)) / a;
  return { r: channel(top.r, bottom.r), g: channel(top.g, bottom.g), b: channel(top.b, bottom.b), a };
}

// WCAG 2.2 relative luminance of an opaque sRGB colour.
export function relativeLuminance({ r, g, b }) {
  const [R, G, B] = [r, g, b].map((v) => decodeSrgb(v / 255));
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

// WCAG 2.2 contrast ratio. A translucent foreground is composited over the background, a
// translucent background over white.
export function contrastRatio(foreground, background) {
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const bg = background.a < 1 ? composite(background, white) : background;
  const fg = foreground.a < 1 ? composite(foreground, bg) : foreground;
  const [hi, lo] = [relativeLuminance(fg), relativeLuminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The opaque colour behind a text, from the collector's layers (nearest first) composited
// over the page canvas (white, unless a dark colour scheme makes it the browser's dark
// canvas, which is reported unknown).
export function effectiveBackground(background, canvasDark = false) {
  if (!background || background.unknown) return { color: null, unknown: (background && background.unknown) || "missing" };
  const layers = background.layers || [];
  const parsed = layers.map(parseColor);
  if (parsed.some((c) => c === null)) return { color: null, unknown: "colour format" };
  const opaque = parsed.findIndex((c) => c.a >= 1);
  if (opaque < 0 && canvasDark) return { color: null, unknown: "dark canvas" };
  let color = opaque >= 0 ? parsed[opaque] : { r: 255, g: 255, b: 255, a: 1 };
  const above = opaque >= 0 ? parsed.slice(0, opaque) : parsed;
  for (let i = above.length - 1; i >= 0; i -= 1) color = composite(above[i], color);
  return { color, unknown: null };
}

const colorDistance = (a, b) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b, (a.a - b.a) * 255);
const sameColor = (a, b, tolerance) =>
  Math.abs(a.r - b.r) <= tolerance && Math.abs(a.g - b.g) <= tolerance && Math.abs(a.b - b.b) <= tolerance && Math.abs(a.a - b.a) <= 0.02;

// ---------- tokens ----------

export function parseLength(value, rootFontSize = 16) {
  const m = /^(-?\d*\.?\d+)(px|rem|em)?$/.exec(String(value == null ? "" : value).trim().toLowerCase());
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!m[2]) return n === 0 ? 0 : null;
  return m[2] === "px" ? n : n * rootFontSize;
}

const splitTopLevel = (text, separator) => {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === separator && depth === 0) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
};

const COLOR_IN_TEXT = /(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^)]*\)|#[0-9a-f]{3,8}\b|\b(?:transparent|currentcolor|black|white)\b/i;

// A box-shadow in one spelling: `[inset ]x y blur spread #rrggbb[aa]` per layer, in px.
export function normalizeShadow(value, rootFontSize = 16) {
  const text = String(value || "").trim();
  if (!text || text === "none") return null;
  const layers = [];
  for (const layer of splitTopLevel(text, ",")) {
    const colorMatch = COLOR_IN_TEXT.exec(layer);
    const rest = colorMatch ? layer.replace(colorMatch[0], " ") : layer;
    const words = rest.split(/\s+/).filter(Boolean);
    const inset = words.includes("inset");
    const lengths = words.filter((w) => w !== "inset").map((w) => parseLength(w, rootFontSize));
    if (lengths.length < 2 || lengths.length > 4 || lengths.some((l) => l === null)) return null;
    while (lengths.length < 4) lengths.push(0);
    const color = colorMatch ? parseColor(colorMatch[0]) : null;
    const colorText = color ? toHex(color) : colorMatch ? colorMatch[0].toLowerCase() : "currentcolor";
    layers.push(`${inset ? "inset " : ""}${lengths.map(fmt).join(" ")} ${colorText}`);
  }
  return layers.join(", ");
}

const firstFamily = (list) => {
  const m = /^\s*(?:"([^"]*)"|'([^']*)'|([^,]*))/.exec(list || "");
  return String(m ? (m[1] ?? m[2] ?? m[3]) : "").replace(/\s+/g, " ").trim().toLowerCase();
};

// What the :root custom properties say about the design system, read from their names and
// values: colours by value, shadows by name or shape, the rest by name.
export function readTokens(tokens = {}, rootFontSize = 16) {
  const out = { families: new Set(), fontSizes: [], weights: [], colors: [], spacing: [], spacingUnit: null, radii: [], shadows: new Set() };
  for (const [name, raw] of Object.entries(tokens || {})) {
    const lname = name.toLowerCase();
    const value = String(raw).trim();
    const length = parseLength(value, rootFontSize);
    const color = parseColor(value);
    if (color) {
      out.colors.push({ name, color });
      continue;
    }
    const shadow = /shadow|elevation/.test(lname) || COLOR_IN_TEXT.test(value) ? normalizeShadow(value, rootFontSize) : null;
    if (shadow) {
      out.shadows.add(shadow);
      continue;
    }
    if (/weight/.test(lname)) {
      if (/^\d{1,4}$/.test(value)) out.weights.push(Number(value));
      continue;
    }
    if (/radius|rounded|corner/.test(lname)) {
      if (length !== null) out.radii.push(length);
      continue;
    }
    if (/line-height|leading/.test(lname)) continue;
    if (/^--(text|font-size|fs)-|font-?size|type-?scale|-size$/.test(lname)) {
      if (length !== null) out.fontSizes.push(length);
      continue;
    }
    if (/^--(spacing|space|spacing-unit|space-unit|base-unit|grid-unit)$/.test(lname)) {
      if (length !== null && length > 0) out.spacingUnit = length;
      continue;
    }
    if (/spac|gap|gutter|margin|padding|inset/.test(lname)) {
      if (length !== null) out.spacing.push(Math.abs(length));
      continue;
    }
    if (/font|family|typeface/.test(lname) && !/feature|variation|style|stretch|smoothing|display|optical/.test(lname)) {
      if (length === null && !/\d(px|rem|em|%)|\//.test(value) && !/^[\d.]+$/.test(value)) {
        const family = firstFamily(value);
        if (family && !["normal", "inherit", "initial", "unset", "italic", "bold"].includes(family)) out.families.add(family);
      }
    }
  }
  return out;
}

// ---------- shared helpers ----------

const rectOf = (r) => ({ x: r[0], y: r[1], w: r[2], h: r[3], right: r[0] + r[2], bottom: r[1] + r[3] });
const isInFlow = (box) => box.position !== "absolute" && box.position !== "fixed" && box.display !== "contents";

const makeCheck = (opts, id, status, measured, expected, offenders = [], values = {}) => {
  const meta = CHECKS[id];
  return {
    id,
    area: meta.area,
    category: checkCategory(id, status),
    title: meta.title,
    status,
    measured,
    expected,
    offenders: offenders.slice(0, opts.maxOffenders),
    offenderCount: offenders.length,
    values,
  };
};

const countBy = (items, keyOf) => {
  const counts = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!counts.has(key)) counts.set(key, []);
    counts.get(key).push(item);
  }
  return counts;
};

const examples = (items, n = 3) => [...new Set(items.map((i) => i.selector))].slice(0, n);

// Groups items into lines along an axis: items whose extents overlap on the other axis.
// "y" makes rows (vertical overlap), "x" makes columns (horizontal overlap).
const linesOf = (items, axis, tolerance) => {
  const start = (it) => (axis === "y" ? it.r.y : it.r.x);
  const end = (it) => (axis === "y" ? it.r.bottom : it.r.right);
  const sorted = [...items].sort((a, b) => start(a) - start(b));
  const lines = [];
  for (const item of sorted) {
    const line = lines[lines.length - 1];
    if (line && start(item) < line.end - tolerance) {
      line.items.push(item);
      line.end = Math.max(line.end, end(item));
    } else lines.push({ items: [item], end: end(item) });
  }
  return lines.map((l) => l.items);
};

// Items whose value is further than `tolerance` from the mode, when the mode has a strict
// majority. Returns null when there is no majority (no consistent value to compare with).
const deviants = (items, valueOf, tolerance) => {
  const values = items.map(valueOf);
  const mode = modeWithin(values, tolerance);
  if (mode.count < 2 || mode.count * 2 <= items.length) return null;
  return {
    mode: mode.value,
    off: items.filter((it, i) => Math.abs(values[i] - mode.value) > tolerance).map((it) => ({ it, value: valueOf(it), deviation: round2(Math.abs(valueOf(it) - mode.value)) })),
  };
};

const ancestry = (list, index) => {
  const seen = new Set();
  for (let i = list[index]?.parent; i >= 0 && !seen.has(i); i = list[i]?.parent) seen.add(i);
  return seen;
};

// ---------- typography ----------

function checkFontFamilies(ctx) {
  const { opts, texts, tokens, data } = ctx;
  const counted = texts.filter((t) => !CODE_TAGS.has(t.tag) && t.family);
  const groups = [...countBy(counted, (t) => t.family).entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const offenders = [];
  const listed = new Set();
  const offend = (family, items, extra) => {
    if (listed.has(family)) return;
    listed.add(family);
    offenders.push({ selector: items[0]?.selector ?? null, value: family, uses: items.length, examples: examples(items), ...extra });
  };
  if (tokens.families.size > 0) {
    for (const [family, items] of groups) if (!tokens.families.has(family)) offend(family, items, { reason: "not a font token" });
  }
  if (groups.length > opts.maxFontFamilies) {
    for (const [family, items] of groups.slice(opts.maxFontFamilies)) offend(family, items, { reason: `beyond the ${opts.maxFontFamilies} most used families` });
  }
  for (const [family, info] of Object.entries(data.fonts || {})) {
    if (info && info.available === false) {
      const items = counted.filter((t) => t.family === family);
      if (listed.has(family)) offenders.find((o) => o.value === family).reason += "; web font not loaded (the browser falls back)";
      else offend(family, items, { reason: "web font not loaded (the browser falls back)" });
    }
  }
  const measured = groups.length
    ? `${groups.length} famil${groups.length === 1 ? "y" : "ies"}: ${groups.map(([f, items]) => `${f} (${items.length})`).join(", ")}`
    : "no text";
  const expected = tokens.families.size
    ? `at most ${opts.maxFontFamilies}, all from the font tokens (${[...tokens.families].join(", ")})`
    : `at most ${opts.maxFontFamilies} families`;
  return makeCheck(opts, "typography.font-families", offenders.length ? "warn" : "pass", measured, expected, offenders, {
    families: Object.fromEntries(groups.map(([f, items]) => [f, items.length])),
  });
}

function checkFontSizes(ctx) {
  const { opts, texts, tokens } = ctx;
  const clusters = clusterValues(texts.filter((t) => t.size > 0), (t) => t.size, opts.fontSizeTolerancePx);
  const inTokens = (v) => tokens.fontSizes.some((s) => Math.abs(s - v) <= opts.fontSizeTolerancePx);
  // A size only headings use is the top of the scale; heading consistency is typography.headings' job.
  const oneOffs = clusters.filter((c) => c.count <= opts.oneOffMaxUses && !inTokens(c.value) && !c.items.every((t) => t.level));
  const offenders = oneOffs.map((c) => ({ selector: c.items[0].selector, value: `${fmt(c.value)}px`, uses: c.count, reason: "one-off size not in the tokens" }));
  const tooMany = clusters.length > opts.maxFontSizes;
  const measured = clusters.length ? `${clusters.length} sizes: ${clusters.map((c) => `${fmt(c.value)}px×${c.count}`).join(", ")}` : "no text";
  const expected = `at most ${opts.maxFontSizes} sizes; no size used by ${opts.oneOffMaxUses} element${opts.oneOffMaxUses === 1 ? "" : "s"} or fewer unless it is a token or a heading size`;
  return makeCheck(opts, "typography.font-sizes", offenders.length || tooMany ? "warn" : "pass", measured, expected, offenders, {
    sizes: clusters.map((c) => ({ px: c.value, uses: c.count })),
    tooMany,
  });
}

const roleKeyOf = (t) => (t.level ? `h${t.level}` : t.role || t.tag);

function checkFontWeights(ctx) {
  const { opts, texts } = ctx;
  const weighted = texts.filter((t) => t.weight > 0);
  const groups = [...countBy(weighted, (t) => t.weight).entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
  const offenders = [];
  if (groups.length > opts.maxFontWeights) {
    for (const [weight, items] of groups.slice(opts.maxFontWeights)) {
      offenders.push({ selector: items[0].selector, value: weight, uses: items.length, reason: `beyond the ${opts.maxFontWeights} most used weights` });
    }
  }
  for (const [role, items] of countBy(weighted, roleKeyOf)) {
    if (items.length < 2) continue;
    const byWeight = [...countBy(items, (t) => t.weight).entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
    const [modeWeight] = byWeight[0];
    for (const [weight, minority] of byWeight.slice(1)) {
      if (Math.abs(weight - modeWeight) > 100) continue;
      for (const t of minority) offenders.push({ selector: t.selector, value: weight, expected: modeWeight, role, reason: "weights 100 apart mixed for the same role" });
    }
  }
  const measured = groups.length ? `${groups.length} weights: ${groups.map(([w, items]) => `${w}×${items.length}`).join(", ")}` : "no text";
  return makeCheck(
    opts,
    "typography.font-weights",
    offenders.length ? "warn" : "pass",
    measured,
    `at most ${opts.maxFontWeights} weights; one weight per role (no 500 next to 600 for the same kind of element)`,
    offenders,
    { weights: Object.fromEntries(groups.map(([w, items]) => [w, items.length])) },
  );
}

function checkHeadings(ctx) {
  const { opts, texts } = ctx;
  const signature = (t) => `${fmt(Math.round(t.size * 2) / 2)}px ${t.weight} ${t.family}`;
  const offenders = [];
  const levels = {};
  for (const [level, items] of [...countBy(texts.filter((t) => t.level), (t) => t.level).entries()].sort((a, b) => a[0] - b[0])) {
    const bySig = [...countBy(items, signature).entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    levels[`h${level}`] = Object.fromEntries(bySig.map(([s, list]) => [s, list.length]));
    if (bySig.length < 2) continue;
    const [modeSig] = bySig[0];
    for (const [sig, list] of bySig.slice(1)) for (const t of list) offenders.push({ selector: t.selector, value: sig, expected: modeSig, level: `h${level}` });
  }
  const measured = Object.keys(levels).length
    ? Object.entries(levels).map(([lvl, sigs]) => `${lvl}: ${Object.keys(sigs).join(" | ")}`).join("; ")
    : "no headings";
  return makeCheck(opts, "typography.headings", offenders.length ? "warn" : "pass", measured, "one size, weight and family per heading level", offenders, { levels });
}

function checkLineHeight(ctx) {
  const { opts, texts } = ctx;
  const body = texts.filter((t) => !t.level && t.length >= opts.bodyTextMinLength && t.size > 0);
  const ratioOf = (t) => (t.lineHeight ? t.lineHeight / t.size : null);
  const numeric = body.filter((t) => ratioOf(t) !== null);
  const mode = modeWithin(numeric.map(ratioOf), 0.05);
  const offenders = [];
  for (const t of body) {
    const ratio = ratioOf(t);
    if (ratio === null) {
      offenders.push({ selector: t.selector, value: "normal", expected: `${opts.lineHeightMin}–${opts.lineHeightMax}`, reason: "line-height normal is about 1.2 in most fonts" });
    } else if (ratio < opts.lineHeightMin || ratio > opts.lineHeightMax) {
      offenders.push({ selector: t.selector, value: fmt(ratio), expected: `${opts.lineHeightMin}–${opts.lineHeightMax}`, reason: "outside the readable range" });
    } else if (mode.value !== null && mode.count * 2 > numeric.length && Math.abs(ratio - mode.value) > opts.lineHeightModeTolerance) {
      offenders.push({ selector: t.selector, value: fmt(ratio), expected: fmt(mode.value), reason: "differs from the page's usual body line-height" });
    }
  }
  const measured = body.length
    ? `${body.length} body text element${body.length === 1 ? "" : "s"}; usual ratio ${mode.value === null ? "n/a" : fmt(mode.value)}`
    : "no body text";
  return makeCheck(
    opts,
    "typography.line-height",
    offenders.length ? "warn" : "pass",
    measured,
    `body text line-height ${opts.lineHeightMin}–${opts.lineHeightMax} × font-size, within ${opts.lineHeightModeTolerance} of the usual ratio`,
    offenders,
    { usualRatio: mode.value === null ? null : round2(mode.value) },
  );
}

// ---------- alignment ----------

const REFERENCES = {
  y: { top: (it) => it.r.y, center: (it) => it.r.y + it.r.h / 2, bottom: (it) => it.r.bottom, baseline: (it) => it.box.baseline },
  x: { left: (it) => it.r.x, center: (it) => it.r.x + it.r.w / 2, right: (it) => it.r.right },
};
const preferredReference = (alignItems, axis) => {
  const a = String(alignItems || "");
  if (/center/.test(a)) return "center";
  if (/baseline/.test(a)) return axis === "y" ? "baseline" : "left";
  if (/end/.test(a)) return axis === "y" ? "bottom" : "right";
  return axis === "y" ? "top" : "left";
};

function checkEdges(ctx) {
  const { opts, boxes, children } = ctx;
  const tol = opts.alignTolerancePx;
  const offenders = [];
  let lines = 0;
  const checkLine = (container, line, axis) => {
    if (line.length < opts.minGroupSize) return;
    lines += 1;
    const preferred = preferredReference(container.layout.alignItems, axis);
    const refs = Object.entries(REFERENCES[axis]).filter(([name, fn]) => name !== "baseline" || line.every((it) => Number.isFinite(fn(it))));
    refs.sort((a, b) => (a[0] === preferred ? -1 : b[0] === preferred ? 1 : 0));
    let best = null;
    for (const [name, fn] of refs) {
      const mode = modeWithin(line.map(fn), tol);
      if (!best || mode.count > best.count) best = { name, fn, ...mode };
    }
    if (best.count === line.length || best.count < 2 || best.count * 2 <= line.length) return;
    for (const it of line) {
      if (it.box.alignSelf) continue;
      const v = best.fn(it);
      if (Math.abs(v - best.value) > tol) {
        offenders.push({
          selector: it.box.selector,
          value: `${best.name} ${fmt(v)}px`,
          expected: `${best.name} ${fmt(best.value)}px`,
          deviation: round2(Math.abs(v - best.value)),
          container: container.selector,
        });
      }
    }
  };
  boxes.forEach((container, index) => {
    if (!container.layout) return;
    const kids = (children.get(index) || []).filter(isInFlow).map((box) => ({ box, r: rectOf(box.rect) }));
    if (kids.length < opts.minGroupSize) return;
    const { type, direction, wrap } = container.layout;
    if (type === "grid") {
      for (const row of linesOf(kids, "y", tol)) checkLine(container, row, "y");
      for (const col of linesOf(kids, "x", tol)) checkLine(container, col, "x");
    } else if (String(direction).startsWith("row")) {
      for (const row of wrap === "nowrap" ? [kids] : linesOf(kids, "y", tol)) checkLine(container, row, "y");
    } else {
      for (const col of wrap === "nowrap" ? [kids] : linesOf(kids, "x", tol)) checkLine(container, col, "x");
    }
  });
  offenders.sort((a, b) => b.deviation - a.deviation);
  const maxDeviation = offenders.length ? offenders[0].deviation : 0;
  return makeCheck(
    opts,
    "alignment.edges",
    offenders.length ? "warn" : "pass",
    `${lines} flex/grid line${lines === 1 ? "" : "s"} of ${opts.minGroupSize}+ items; ${offenders.length} item${offenders.length === 1 ? "" : "s"} off the line's shared edge${offenders.length ? ` (up to ${fmt(maxDeviation)}px)` : ""}`,
    `items in one row share a top, centre, bottom or baseline (and in one column a left, centre or right edge) within ${tol}px`,
    offenders,
    { lines, maxDeviation },
  );
}

// Same-parent siblings with the same tag and classes, laid out in flow: list items, cards.
const repeatedGroups = (ctx) => {
  const groups = [];
  for (const [, kids] of ctx.children) {
    const usable = kids.filter((b) => isInFlow(b) && b.display !== "inline");
    for (const [, members] of countBy(usable, (b) => b.key)) {
      if (members.length >= ctx.opts.minGroupSize) groups.push(members.map((box) => ({ box, r: rectOf(box.rect) })));
    }
  }
  return groups;
};

function checkRepeatedSizes(ctx) {
  const { opts } = ctx;
  const tol = opts.sizeTolerancePx;
  const offenders = [];
  const groups = repeatedGroups(ctx);
  const compare = (items, dimension) => {
    if (items.length < opts.minGroupSize) return;
    const result = deviants(items, (it) => (dimension === "width" ? it.r.w : it.r.h), tol);
    if (!result) return;
    for (const { it, value, deviation } of result.off) {
      offenders.push({ selector: it.box.selector, value: `${fmt(value)}px ${dimension}`, expected: `${fmt(result.mode)}px`, deviation, group: it.box.key });
    }
  };
  for (const items of groups) {
    const rows = linesOf(items, "y", tol);
    const cols = linesOf(items, "x", tol);
    if (rows.length === 1) compare(items, "height");
    else if (cols.length === 1) compare(items, "width");
    else {
      compare(items, "width");
      for (const row of rows) compare(row, "height");
    }
  }
  offenders.sort((a, b) => b.deviation - a.deviation);
  const maxDeviation = offenders.length ? offenders[0].deviation : 0;
  return makeCheck(
    opts,
    "alignment.repeated-sizes",
    offenders.length ? "warn" : "pass",
    `${groups.length} repeated group${groups.length === 1 ? "" : "s"}; ${offenders.length} item${offenders.length === 1 ? "" : "s"} sized differently${offenders.length ? ` (up to ${fmt(maxDeviation)}px)` : ""}`,
    `repeated items in a row share a height, in a column a width (within ${tol}px)`,
    offenders,
    { groups: groups.length, maxDeviation },
  );
}

function checkTextAlign(ctx) {
  const { opts, texts, boxes } = ctx;
  const rtl = ctx.data.document?.dir === "rtl";
  const normal = (align) => {
    const a = String(align || "start").replace(/^-webkit-/, "");
    if (a === "start") return rtl ? "right" : "left";
    if (a === "end") return rtl ? "left" : "right";
    if (a === "match-parent" || a === "auto") return rtl ? "right" : "left";
    return a;
  };
  const offenders = [];
  let containers = 0;
  const eligible = texts.filter((t) => t.box >= 0 && boxes[t.box] && !["td", "th"].includes(t.tag) && /^(block|list-item|flow-root)$/.test(boxes[t.box].display));
  for (const [parentIndex, items] of countBy(eligible, (t) => boxes[t.box].parent)) {
    if (parentIndex < 0 || items.length < 2) continue;
    const parent = boxes[parentIndex];
    if (parent?.layout && (parent.layout.type === "grid" || String(parent.layout.direction).startsWith("row"))) continue;
    containers += 1;
    const byAlign = [...countBy(items, (t) => normal(t.align)).entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    if (byAlign.length < 2) continue;
    const [modeAlign] = byAlign[0];
    for (const [align, list] of byAlign.slice(1)) for (const t of list) offenders.push({ selector: t.selector, value: align, expected: modeAlign, container: parent?.selector ?? null });
  }
  return makeCheck(
    opts,
    "alignment.text-align",
    offenders.length ? "warn" : "pass",
    `${containers} container${containers === 1 ? "" : "s"} with stacked text; ${offenders.length} element${offenders.length === 1 ? "" : "s"} aligned unlike their siblings`,
    "stacked text blocks in one container share one text-align",
    offenders,
  );
}

// ---------- spacing ----------

const SIDES = ["top", "right", "bottom", "left"];

function checkSpacingScale(ctx) {
  const { opts, boxes, tokens } = ctx;
  const uses = [];
  for (const box of boxes) {
    for (const kind of ["margin", "padding"]) {
      (box[kind] || []).forEach((v, i) => {
        if (v !== null && Math.abs(v) > opts.spacingIgnoreBelowPx) uses.push({ value: round2(Math.abs(v)), property: `${kind}-${SIDES[i]}`, selector: box.selector });
      });
    }
    if (box.layout) {
      box.layout.gap.forEach((v, i) => {
        if (v !== null && v > opts.spacingIgnoreBelowPx) uses.push({ value: round2(v), property: i === 0 ? "row-gap" : "column-gap", selector: box.selector });
      });
    }
  }
  const base = inferBaseUnit(uses.map((u) => u.value), tokens, opts);
  if (!base.unit) {
    const measured = uses.length
      ? `no base unit explains ${Math.round(opts.baseUnitCoverage * 100)}% of ${uses.length} spacing values (best: ${base.best}px covers ${Math.round(base.coverage * 100)}%)`
      : "no spacing values";
    return makeCheck(opts, "spacing.scale", uses.length ? "warn" : "pass", measured, `spacing on one base unit (${opts.baseUnitCandidates.join(", ")}px tried)`, [], { base });
  }
  const tokenValue = (v) => tokens.spacing.some((s) => Math.abs(s - v) <= 0.5);
  const off = uses.filter((u) => Math.abs(u.value - Math.round(u.value / base.unit) * base.unit) > opts.spacingTolerancePx && !tokenValue(u.value));
  const offenders = [...countBy(off, (u) => u.value).entries()]
    .map(([value, list]) => ({ selector: list[0].selector, value: `${fmt(value)}px`, expected: `${fmt(Math.round(value / base.unit) * base.unit)}px`, uses: list.length, properties: [...new Set(list.map((u) => u.property))], examples: examples(list) }))
    .sort((a, b) => b.uses - a.uses || parseFloat(a.value) - parseFloat(b.value));
  const source = base.source === "values" ? `inferred from ${Math.round(base.coverage * 100)}% of the values` : base.source === "token" ? "from the spacing token" : "from the spacing tokens";
  return makeCheck(
    opts,
    "spacing.scale",
    offenders.length ? "warn" : "pass",
    `base unit ${fmt(base.unit)}px (${source}); ${off.length} of ${uses.length} spacing values off the scale`,
    `margins, paddings and gaps are multiples of ${fmt(base.unit)}px (±${opts.spacingTolerancePx}px) or spacing tokens`,
    offenders,
    { base, values: uses.length, offScale: off.length },
  );
}

function checkRepeatedGaps(ctx) {
  const { opts } = ctx;
  const tol = opts.sizeTolerancePx;
  const offenders = [];
  const groups = repeatedGroups(ctx);
  const gapsAlong = (items, axis) => {
    const sorted = [...items].sort((a, b) => (axis === "x" ? a.r.x - b.r.x : a.r.y - b.r.y));
    return sorted.slice(1).map((it, i) => ({ it, gap: round2(axis === "x" ? it.r.x - sorted[i].r.right : it.r.y - sorted[i].r.bottom) }));
  };
  const compare = (gaps) => {
    if (gaps.length < 2) return;
    const result = deviants(gaps, (g) => g.gap, tol);
    if (!result) return;
    for (const { it, value, deviation } of result.off) {
      offenders.push({ selector: it.it.box.selector, value: `${fmt(value)}px gap before`, expected: `${fmt(result.mode)}px`, deviation, group: it.it.box.key });
    }
  };
  for (const items of groups) {
    const rows = linesOf(items, "y", tol);
    const cols = linesOf(items, "x", tol);
    if (rows.length === 1) compare(gapsAlong(items, "x"));
    else if (cols.length === 1) compare(gapsAlong(items, "y"));
    else {
      for (const row of rows) compare(gapsAlong(row, "x"));
      for (const col of cols) compare(gapsAlong(col, "y"));
    }
  }
  offenders.sort((a, b) => b.deviation - a.deviation);
  const maxDeviation = offenders.length ? offenders[0].deviation : 0;
  return makeCheck(
    opts,
    "spacing.repeated-gaps",
    offenders.length ? "warn" : "pass",
    `${groups.length} repeated group${groups.length === 1 ? "" : "s"}; ${offenders.length} uneven gap${offenders.length === 1 ? "" : "s"}${offenders.length ? ` (up to ${fmt(maxDeviation)}px)` : ""}`,
    `repeated items are evenly spaced (within ${tol}px)`,
    offenders,
    { groups: groups.length, maxDeviation },
  );
}

// ---------- colour ----------

export function isLargeText(size, weight, options = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  return size >= opts.largeTextPx || (size >= opts.largeBoldTextPx && weight >= opts.largeBoldWeight);
}

const isBodyText = (t, opts) => !t.level && (BODY_TAGS.has(t.tag) || t.length >= opts.bodyTextMinLength);

function checkContrast(ctx) {
  const { opts, texts, data } = ctx;
  const failures = [];
  const unknown = [];
  let measuredCount = 0;
  let exempt = 0;
  let lowest = null;
  for (const t of texts) {
    if (t.disabled) {
      exempt += 1;
      continue;
    }
    const fg = parseColor(t.color);
    const bg = effectiveBackground(t.background, data.document?.canvasDark);
    if (!fg || bg.unknown) {
      unknown.push({ selector: t.selector, value: "unknown", reason: fg ? `background: ${bg.unknown}` : `text colour: ${t.color}`, foreground: fg ? toHex(fg) : t.color });
      continue;
    }
    const foreground = { ...fg, a: fg.a * (t.opacity ?? 1) };
    const ratio = contrastRatio(foreground, bg.color);
    measuredCount += 1;
    if (lowest === null || ratio < lowest) lowest = ratio;
    const large = isLargeText(t.size, t.weight, opts);
    const required = large ? opts.contrastLarge : opts.contrastNormal;
    if (ratio < required) {
      failures.push({
        selector: t.selector,
        value: `${ratio.toFixed(2)}:1`,
        expected: `${required}:1`,
        ratio: round2(ratio),
        required,
        foreground: toHex(composite(foreground, bg.color)),
        background: toHex(bg.color),
        size: t.size,
        weight: t.weight,
        large,
        body: isBodyText(t, opts),
      });
    }
  }
  failures.sort((a, b) => a.ratio - b.ratio);
  const status = failures.length ? "fail" : unknown.length ? "warn" : "pass";
  const measured =
    `${measuredCount} text element${measuredCount === 1 ? "" : "s"} measured, ${failures.length} below AA` +
    (lowest === null ? "" : `, lowest ${lowest.toFixed(2)}:1`) +
    (unknown.length ? `; ${unknown.length} on an unknown background` : "") +
    (exempt ? `; ${exempt} disabled (exempt)` : "");
  return makeCheck(
    opts,
    "colour.contrast",
    status,
    measured,
    `≥ ${opts.contrastNormal}:1, or ≥ ${opts.contrastLarge}:1 for large text (≥ ${opts.largeTextPx}px, or ≥ ${opts.largeBoldTextPx}px at weight ≥ ${opts.largeBoldWeight})`,
    [...failures, ...unknown],
    { failures: failures.length, bodyFailures: failures.filter((f) => f.body).length, unknown: unknown.length, lowest: lowest === null ? null : round2(lowest) },
  );
}

function checkPalette(ctx) {
  const { opts, texts, boxes, tokens } = ctx;
  const used = new Map();
  const note = (value, kind, selector) => {
    const color = parseColor(value);
    if (!color || color.a === 0) return;
    const key = toHex(color);
    if (!used.has(key)) used.set(key, { color, uses: 0, kinds: new Set(), selectors: [] });
    const entry = used.get(key);
    entry.uses += 1;
    entry.kinds.add(kind);
    if (entry.selectors.length < 3) entry.selectors.push(selector);
  };
  for (const t of texts) note(t.color, "text", t.selector);
  for (const b of boxes) {
    if (b.bg) note(b.bg, "background", b.selector);
    if (b.borderColor && b.border) note(b.borderColor, "border", b.selector);
  }
  const ignore = new Set(opts.paletteIgnore.map((h) => toHex(parseColor(h))));
  const entries = [...used.entries()].filter(([hex]) => !ignore.has(hex));
  const offenders = [];
  if (tokens.colors.length) {
    for (const [hex, entry] of entries) {
      if (tokens.colors.some((t) => sameColor(t.color, entry.color, opts.paletteTolerance))) continue;
      const nearest = tokens.colors.reduce((best, t) => (!best || colorDistance(t.color, entry.color) < colorDistance(best.color, entry.color) ? t : best), null);
      offenders.push({ selector: entry.selectors[0], value: hex, uses: entry.uses, kinds: [...entry.kinds], nearestToken: `${nearest.name} ${toHex(nearest.color)}`, examples: entry.selectors });
    }
  } else {
    for (const [hex, entry] of entries) {
      if (entry.uses > opts.oneOffMaxUses) continue;
      const near = entries
        .filter(([other, e]) => other !== hex && e.uses > entry.uses && colorDistance(e.color, entry.color) <= opts.nearColorDistance)
        .sort((a, b) => colorDistance(a[1].color, entry.color) - colorDistance(b[1].color, entry.color))[0];
      if (near) offenders.push({ selector: entry.selectors[0], value: hex, uses: entry.uses, kinds: [...entry.kinds], expected: near[0], reason: "near-duplicate of a more used colour" });
    }
  }
  offenders.sort((a, b) => b.uses - a.uses || a.value.localeCompare(b.value));
  const expected = tokens.colors.length
    ? `every text, background and border colour is a token colour (±${opts.paletteTolerance} per channel)`
    : `no one-off colour within ${opts.nearColorDistance} (RGB distance) of a more used colour`;
  return makeCheck(
    opts,
    "colour.palette",
    offenders.length ? "warn" : "pass",
    `${used.size} distinct colour${used.size === 1 ? "" : "s"} in use; ${tokens.colors.length} colour token${tokens.colors.length === 1 ? "" : "s"}`,
    expected,
    offenders,
    { colours: used.size, tokenColours: tokens.colors.length },
  );
}

// ---------- layout ----------

// Outermost boxes that extend past the viewport's left or right edge, unless an ancestor
// (other than html and body) clips or scrolls them horizontally.
const beyondViewport = (ctx) => {
  const { boxes, opts } = ctx;
  const vw = ctx.data.viewport.width;
  const tol = opts.viewportTolerancePx;
  const outside = boxes.map((b) => {
    const r = rectOf(b.rect);
    return Math.max(r.right - vw, -r.x);
  });
  const clipped = boxes.map(() => false);
  boxes.forEach((b, i) => {
    const p = b.parent;
    if (p >= 0) {
      const parent = boxes[p];
      clipped[i] = clipped[p] || (parent.overflow && parent.overflow[0] !== "visible" && parent.tag !== "html" && parent.tag !== "body");
    }
  });
  const result = [];
  boxes.forEach((b, i) => {
    if (outside[i] <= tol || clipped[i]) return;
    if (b.parent >= 0 && outside[b.parent] > tol && !clipped[b.parent]) return;
    result.push({ selector: b.selector, value: `${fmt(outside[i])}px beyond`, expected: `within 0–${vw}px`, overflow: round2(outside[i]), rect: b.rect });
  });
  return result.sort((a, b) => b.overflow - a.overflow);
};

function checkPageScroll(ctx) {
  const { opts, data } = ctx;
  const doc = data.document || {};
  const overflow = (doc.scrollWidth ?? 0) - (doc.clientWidth ?? 0);
  const scrollable = !["hidden", "clip"].includes(doc.overflowX);
  const fails = overflow > opts.viewportTolerancePx && scrollable;
  return makeCheck(
    opts,
    "layout.page-scroll",
    fails ? "fail" : "pass",
    `page ${doc.scrollWidth}px wide in a ${doc.clientWidth}px viewport${scrollable ? "" : ` (overflow-x ${doc.overflowX})`}`,
    "no horizontal page scroll",
    fails ? beyondViewport(ctx) : [],
    { overflow: round2(overflow), scrollable },
  );
}

function checkOutsideViewport(ctx, pageScroll) {
  const { opts } = ctx;
  if (pageScroll.status === "fail") {
    return makeCheck(opts, "layout.outside-viewport", "pass", "reported under layout.page-scroll", "nothing beyond the viewport width", [], { reportedUnder: "layout.page-scroll" });
  }
  const offenders = beyondViewport(ctx);
  return makeCheck(
    opts,
    "layout.outside-viewport",
    offenders.length ? "warn" : "pass",
    `${offenders.length} element${offenders.length === 1 ? "" : "s"} beyond the ${ctx.data.viewport.width}px viewport without a page scroll (cut off)`,
    "nothing beyond the viewport width unless inside a scrolling or clipping container",
    offenders,
  );
}

function checkTextOverflow(ctx) {
  const { opts, texts } = ctx;
  const spilling = texts.filter((t) => t.overflow === "overflow");
  const clipped = texts.filter((t) => t.overflow === "clipped");
  const truncated = texts.filter((t) => t.overflow === "ellipsis" || t.overflow === "clamped");
  const offenders = [
    ...spilling.map((t) => ({ selector: t.selector, value: "spills out of its box", expected: "text fits or wraps" })),
    ...clipped.map((t) => ({ selector: t.selector, value: "clipped without an ellipsis", expected: "text fits, wraps or ends in an ellipsis" })),
  ];
  return makeCheck(
    opts,
    "layout.text-overflow",
    spilling.length ? "fail" : clipped.length ? "warn" : "pass",
    `${spilling.length} spilling, ${clipped.length} clipped, ${truncated.length} truncated with an ellipsis or line clamp`,
    "text fits its box, wraps, or is truncated with an ellipsis",
    offenders,
    { spilling: spilling.length, clipped: clipped.length, truncated: truncated.length },
  );
}

const usableTargets = (interactive) =>
  interactive.map((t, index) => ({ t, index, r: rectOf(t.rect) })).filter(({ t, r }) => !t.hiddenVisually && r.w > 0 && r.h > 0);

const nested = (interactive, i, j) => ancestry(interactive, i).has(j) || ancestry(interactive, j).has(i);

function checkInteractiveOverlap(ctx) {
  const { opts, interactive } = ctx;
  const tol = opts.alignTolerancePx;
  const targets = usableTargets(interactive);
  const offenders = [];
  for (let a = 0; a < targets.length; a += 1) {
    for (let b = a + 1; b < targets.length; b += 1) {
      const A = targets[a];
      const B = targets[b];
      const w = Math.min(A.r.right, B.r.right) - Math.max(A.r.x, B.r.x);
      const h = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.y, B.r.y);
      if (w <= tol || h <= tol || nested(interactive, A.index, B.index)) continue;
      const share = (w * h) / Math.min(A.r.w * A.r.h, B.r.w * B.r.h);
      offenders.push({ selector: A.t.selector, value: `overlaps ${B.t.selector}`, other: B.t.selector, overlap: [round2(w), round2(h)], share: round2(share) });
    }
  }
  offenders.sort((a, b) => b.share - a.share);
  return makeCheck(
    opts,
    "layout.interactive-overlap",
    offenders.length ? "fail" : "pass",
    `${targets.length} visible interactive element${targets.length === 1 ? "" : "s"}; ${offenders.length} overlapping pair${offenders.length === 1 ? "" : "s"}`,
    "interactive elements don't overlap (nested ones aside)",
    offenders,
    { maxShare: offenders.length ? offenders[0].share : 0 },
  );
}

// ---------- visibility ----------

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Text and controls in the viewport that another element covers (the collector's
// elementFromPoint probe). A covered control fails: a click lands on the cover.
function checkOccluded(ctx) {
  const { opts, data } = ctx;
  const entries = data.occluded || [];
  const controls = entries.filter((e) => e.kind === "interactive");
  const texts = entries.filter((e) => e.kind !== "interactive");
  const offenders = [...controls, ...texts].map((e) => ({
    selector: e.selector,
    value: `covered by ${e.by}`,
    expected: e.kind === "interactive" ? "nothing on top of the control where it is clicked" : "nothing painted over the text",
    kind: e.kind,
    by: e.by,
  }));
  const probe = data.occlusion || {};
  return makeCheck(
    opts,
    "visibility.occluded",
    controls.length ? "fail" : texts.length ? "warn" : "pass",
    `${plural(probe.probed ?? 0, "element")} probed in the viewport; ${controls.length} interactive and ${texts.length} text covered` +
      (probe.outsideViewport ? `; ${probe.outsideViewport} outside the viewport not probed` : "") +
      (probe.notHitTestable ? `; ${probe.notHitTestable} with pointer-events: none not probed` : ""),
    "no element on top of a control or over text (probed at the centre and one inner point)",
    offenders,
    { interactive: controls.length, text: texts.length },
  );
}

// Text and controls cut off by an ancestor's overflow (by more than clipTolerancePx on a side),
// or collapsed to no width or height inside their own overflow clip, while still exposed.
function checkClipped(ctx) {
  const { opts, data } = ctx;
  const entries = (data.clipped || []).filter((e) => e.reason === "collapsed" || Math.max(...(e.cut || [0])) > opts.clipTolerancePx);
  const controls = entries.filter((e) => e.kind === "interactive");
  const texts = entries.filter((e) => e.kind !== "interactive");
  const offenders = [...controls, ...texts].map((e) => ({
    selector: e.selector,
    value: e.reason === "collapsed" ? "collapsed to no size inside its own overflow clip" : `cut off by ${e.by} (${Math.round((e.visible ?? 0) * 100)}% visible)`,
    expected: "shown whole, or hidden from everyone (display: none, visibility: hidden, aria-hidden or inert)",
    kind: e.kind,
    reason: e.reason,
    cut: e.cut ?? null,
    by: e.by,
  }));
  return makeCheck(
    opts,
    "visibility.clipped",
    controls.length ? "fail" : texts.length ? "warn" : "pass",
    `${controls.length} interactive and ${texts.length} text element${texts.length === 1 ? "" : "s"} cut off or collapsed`,
    `exposed content is not cut off by an ancestor's overflow (more than ${opts.clipTolerancePx}px) or collapsed to no size`,
    offenders,
    { interactive: controls.length, text: texts.length },
  );
}

// ---------- accessibility ----------

function checkDocument(ctx) {
  const { opts, data } = ctx;
  const doc = data.document || {};
  const offenders = [];
  if (!doc.lang) offenders.push({ selector: "html", value: "no lang attribute", expected: 'lang="…" (3.1.1)' });
  if (!doc.title) offenders.push({ selector: "title", value: "empty or missing title", expected: "a descriptive <title> (2.4.2)" });
  return makeCheck(opts, "a11y.document", offenders.length ? "fail" : "pass", `lang "${doc.lang || ""}", title "${doc.title || ""}"`, "html has lang; the document has a title", offenders);
}

function checkImagesAlt(ctx) {
  const { opts, data } = ctx;
  const images = data.images || [];
  const offenders = images
    .filter((img) => !img.decorative && !img.named && (img.tag === "img" || img.tag === "input" ? img.alt === null || img.alt === undefined : true))
    .map((img) => ({ selector: img.selector, value: img.tag === "img" || img.tag === "input" ? "no alt attribute" : `role="img" without a name`, expected: 'alt text, or alt="" if decorative' }));
  return makeCheck(
    opts,
    "a11y.images-alt",
    offenders.length ? "fail" : "pass",
    `${images.length} image${images.length === 1 ? "" : "s"}; ${offenders.length} without a text alternative`,
    'every image has alt (alt="" when decorative) or an accessible name',
    offenders,
  );
}

function checkFormLabels(ctx) {
  const { opts, data } = ctx;
  const controls = data.controls || [];
  const missing = controls.filter((c) => !c.label);
  const placeholderOnly = controls.filter((c) => c.label && c.labelSource === "placeholder");
  const offenders = [
    ...missing.map((c) => ({ selector: c.selector, value: "no label", expected: "a <label>, aria-label or aria-labelledby", control: c.type || c.tag })),
    ...placeholderOnly.map((c) => ({ selector: c.selector, value: `placeholder only ("${c.label}")`, expected: "a visible label; the placeholder disappears on input", control: c.type || c.tag })),
  ];
  return makeCheck(
    opts,
    "a11y.form-labels",
    missing.length ? "fail" : placeholderOnly.length ? "warn" : "pass",
    `${controls.length} form control${controls.length === 1 ? "" : "s"}; ${missing.length} unlabelled, ${placeholderOnly.length} labelled by placeholder only`,
    "every form control has a label",
    offenders,
    { missing: missing.length, placeholderOnly: placeholderOnly.length },
  );
}

const needsName = (t) =>
  ["a", "area", "button", "summary"].includes(t.tag) || (t.tag === "input" && BUTTON_INPUTS.has(t.type)) || NAMED_ROLES.has(t.role);

function checkAccessibleNames(ctx) {
  const { opts, interactive } = ctx;
  const subject = interactive.filter(needsName);
  const offenders = subject.filter((t) => !t.name).map((t) => ({ selector: t.selector, value: "no accessible name", expected: "text, aria-label, aria-labelledby, alt or title", element: t.role || t.tag }));
  return makeCheck(
    opts,
    "a11y.accessible-names",
    offenders.length ? "fail" : "pass",
    `${subject.length} button${subject.length === 1 ? "" : "s"}/link${subject.length === 1 ? "" : "s"}; ${offenders.length} without a name`,
    "every button and link has an accessible name",
    offenders,
  );
}

function checkHeadingOrder(ctx) {
  const { opts, data } = ctx;
  const headings = data.headings || [];
  const offenders = [];
  for (let i = 1; i < headings.length; i += 1) {
    const prev = headings[i - 1].level;
    const { level } = headings[i];
    if (level > prev + 1) offenders.push({ selector: headings[i].selector, value: `h${level} after h${prev}`, expected: `h${prev + 1} or higher`, text: headings[i].text });
  }
  if (!data.scope && headings.length && !headings.some((h) => h.level === 1)) {
    offenders.unshift({ selector: headings[0].selector, value: `no h1 (first heading h${headings[0].level})`, expected: "one h1 for the page" });
  }
  return makeCheck(
    opts,
    "a11y.heading-order",
    offenders.length ? "warn" : "pass",
    headings.length ? `levels in order: ${headings.map((h) => `h${h.level}`).join(" ")}` : "no headings",
    "headings start at h1 and go down one level at a time",
    offenders,
  );
}

// WCAG 2.2 SC 2.5.8: a target under 24×24 passes when a 24px circle centred on it meets no
// other target and no other undersized target's circle. Inline targets in text are exempt.
function checkTargetSize(ctx) {
  const { opts, interactive } = ctx;
  const size = opts.targetSizePx;
  const radius = size / 2;
  const targets = usableTargets(interactive).filter(({ t }) => !t.disabled);
  const subject = targets.filter(({ t }) => !t.inline);
  const small = (x) => x.r.w < size || x.r.h < size;
  const centre = (x) => ({ cx: x.r.x + x.r.w / 2, cy: x.r.y + x.r.h / 2 });
  const circleMeetsRect = ({ cx, cy }, r) => {
    const dx = Math.max(r.x - cx, 0, cx - r.right);
    const dy = Math.max(r.y - cy, 0, cy - r.bottom);
    return Math.hypot(dx, dy) < radius;
  };
  const offenders = [];
  let spaced = 0;
  for (const target of subject.filter(small)) {
    const c = centre(target);
    const conflict = targets.find((other) => {
      if (other === target || nested(interactive, target.index, other.index)) return false;
      if (circleMeetsRect(c, other.r)) return true;
      if (!small(other)) return false;
      const o = centre(other);
      return Math.hypot(c.cx - o.cx, c.cy - o.cy) < size;
    });
    if (conflict) {
      offenders.push({ selector: target.t.selector, value: `${fmt(target.r.w)}×${fmt(target.r.h)}px`, expected: `≥ ${size}×${size}px, or ${size}px clear of other targets`, tooCloseTo: conflict.t.selector });
    } else spaced += 1;
  }
  return makeCheck(
    opts,
    "a11y.target-size",
    offenders.length ? "fail" : "pass",
    `${subject.length} target${subject.length === 1 ? "" : "s"}; ${offenders.length + spaced} under ${size}×${size}px, ${spaced} of them pass by spacing`,
    `targets at least ${size}×${size} CSS px, or spaced so a ${size}px circle on each meets no other target`,
    offenders,
  );
}

function checkTabindex(ctx) {
  const { opts, interactive } = ctx;
  const offenders = interactive.filter((t) => t.tabindex > 0).map((t) => ({ selector: t.selector, value: `tabindex=${t.tabindex}`, expected: "tabindex 0 or -1" }));
  return makeCheck(opts, "a11y.tabindex", offenders.length ? "warn" : "pass", `${offenders.length} element${offenders.length === 1 ? "" : "s"} with a positive tabindex`, "no positive tabindex (it breaks the focus order)", offenders);
}

// An element made clickable only by cursor: pointer (a <div (click)>): no role, no tabindex, so
// a keyboard can't reach or press it (WCAG 2.1.1).
function checkKeyboard(ctx) {
  const { opts, interactive } = ctx;
  const offenders = interactive
    .filter((t) => t.pointerOnly && !t.disabled && !t.hiddenVisually)
    .map((t) => ({ selector: t.selector, value: `${t.tag} with cursor: pointer, no role and no tabindex`, expected: "a button or link, or role and tabindex=0 with Enter and Space handled" }));
  return makeCheck(
    opts,
    "a11y.keyboard",
    offenders.length ? "fail" : "pass",
    `${offenders.length} clickable element${offenders.length === 1 ? "" : "s"} only a pointer can use`,
    "every clickable element is reachable and operable by keyboard (2.1.1)",
    offenders,
  );
}

// ---------- components ----------

function checkRadius(ctx) {
  const { opts, boxes, tokens } = ctx;
  const rounded = [];
  let pills = 0;
  for (const b of boxes) {
    if (!b.radius) continue;
    const value = Math.max(...b.radius);
    if (value >= Math.min(b.rect[2], b.rect[3]) / 2 - 0.5) pills += 1;
    else rounded.push({ selector: b.selector, value });
  }
  const clusters = clusterValues(rounded, (r) => r.value, 0.5);
  const inTokens = (v) => tokens.radii.some((t) => Math.abs(t - v) <= 0.5);
  const offenders = clusters
    .filter((c) => c.count <= opts.oneOffMaxUses && !inTokens(c.value))
    .map((c) => ({ selector: c.items[0].selector, value: `${fmt(c.value)}px`, uses: c.count, reason: "one-off radius not in the tokens" }));
  const tooMany = clusters.length > opts.maxRadii;
  return makeCheck(
    opts,
    "components.border-radius",
    offenders.length || tooMany ? "warn" : "pass",
    `${clusters.length} radi${clusters.length === 1 ? "us" : "i"}: ${clusters.map((c) => `${fmt(c.value)}px×${c.count}`).join(", ") || "none"}; ${pills} pill${pills === 1 ? "" : "s"}/circle${pills === 1 ? "" : "s"}`,
    `at most ${opts.maxRadii} radii; no one-off radius unless it is a token`,
    offenders,
    { radii: clusters.map((c) => ({ px: c.value, uses: c.count })), pills, tooMany },
  );
}

function checkShadow(ctx) {
  const { opts, boxes, tokens, rootFontSize } = ctx;
  const used = boxes.filter((b) => b.shadow).map((b) => ({ selector: b.selector, value: normalizeShadow(b.shadow, rootFontSize) || b.shadow }));
  const groups = [...countBy(used, (u) => u.value).entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const offenders = groups
    .filter(([value, list]) => list.length <= opts.oneOffMaxUses && !tokens.shadows.has(value))
    .map(([value, list]) => ({ selector: list[0].selector, value, uses: list.length, reason: "one-off shadow not in the tokens" }));
  const tooMany = groups.length > opts.maxShadows;
  return makeCheck(
    opts,
    "components.box-shadow",
    offenders.length || tooMany ? "warn" : "pass",
    `${groups.length} distinct shadow${groups.length === 1 ? "" : "s"} on ${used.length} element${used.length === 1 ? "" : "s"}`,
    `at most ${opts.maxShadows} shadows; no one-off shadow unless it is a token`,
    offenders,
    { shadows: Object.fromEntries(groups.map(([v, list]) => [v, list.length])), tooMany },
  );
}

// ---------- states: contrast in a state ----------

const WHITE = { r: 255, g: 255, b: 255, a: 1 };
const round8 = (c) => ({ r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b), a: c.a });

// The text pixel and the background pixel next to it, from an ink's `stack` (the state probe's
// layers from the ink's node up to the root, nearest first: { bg?, image?, opacity? }). Each
// node paints its content over its own background, then its opacity applies to the whole
// group: so an opacity on an ancestor fades the background with the text, as browsers paint.
// The result is composited over the canvas (white) and rounded to 8 bits per channel like a
// rendered pixel. { text, back } or { unknown }.
function renderInk(fg, stack, canvasDark, context) {
  let text = { ...fg };
  let back = { r: 0, g: 0, b: 0, a: 0 };
  for (const layer of stack) {
    if (layer.image && (text.a < 1 || back.a < 1)) return { unknown: layer.image };
    if (layer.bg) {
      const bg = parseColor(layer.bg, context);
      if (!bg) return { unknown: "colour format" };
      text = composite(text, bg);
      back = composite(back, bg);
    }
    const o = layer.opacity ?? 1;
    if (o < 1) {
      text = { ...text, a: text.a * o };
      back = { ...back, a: back.a * o };
    }
  }
  if (back.a < 1 && canvasDark) return { unknown: "dark canvas" };
  return { text: round8(text.a < 1 ? composite(text, WHITE) : text), back: round8(back.a < 1 ? composite(back, WHITE) : back) };
}

// One text or icon ("ink") from the state probe against its background: the ratio and the
// ratio it needs (4.5:1, 3:1 for large text, 3:1 for icons, WCAG 1.4.3 and 1.4.11), or why it
// can't be measured. An ink with paint the probe can't compose (a pseudo-element fill, a
// positioned layer, an inset shadow, a filter or blend mode, a text effect) is `deferred`: the
// hover screenshot decides it. Inks without a `stack` (older collections, the tests' short
// form) use `background` (layers nearest first) with `opacity` applied to the text alone.
export function inkContrast(ink, options = {}, canvasDark = false) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const context = { dark: canvasDark };
  const required = ink.kind === "icon" || ink.kind === "image" ? opts.nonTextContrast : isLargeText(ink.size, ink.weight, opts) ? opts.contrastLarge : opts.contrastNormal;
  if (Array.isArray(ink.paints) && ink.paints.length) return { unknown: `paint the probe can't compose (${ink.paints.join(", ")})`, deferred: true, required };
  if (ink.kind === "image" || ink.color === null) return { unknown: "an image's colours", deferred: true, required };
  const fg = parseColor(ink.color, context);
  if (!fg) return { unknown: `colour: ${ink.color}`, required };
  if (Array.isArray(ink.stack)) {
    const pixels = renderInk(fg, ink.stack, canvasDark, context);
    if (pixels.unknown) return { unknown: `background: ${pixels.unknown}`, required };
    return { ratio: contrastRatio(pixels.text, pixels.back), required, foreground: toHex(pixels.text), background: toHex(pixels.back) };
  }
  const bg = effectiveBackground(ink.background, canvasDark);
  if (bg.unknown) return { unknown: `background: ${bg.unknown}`, required };
  const foreground = { ...fg, a: fg.a * (ink.opacity ?? 1) };
  const ratio = contrastRatio(foreground, bg.color);
  return { ratio, required, foreground: toHex(composite(foreground, bg.color)), background: toHex(bg.color) };
}

// Whether a hover record or states element shows content the DOM gave no colour for: pseudo-
// element content, an image, a placeholder, a control's own glyph.
const contentWithoutInk = (e) => !(e.inks || []).length && e.content && hasContent({ inks: [], content: e.content });

// A contrast check over elements, each { selector, order, inks, content?, notHovered?, hidden? }:
// the worst ink of each element below its threshold fails it; an element with visible content
// but no ink colour to measure fails high (`noInk`); an element whose inks can't be measured
// warns (with `pixels`, as deferred to the hover screenshot, severity low).
function contrastCheck(opts, id, elements, canvasDark, { measured, expectedState, pixels = false }) {
  const failures = [];
  const unknown = [];
  const deferred = [];
  const notHovered = [];
  const hidden = [];
  let lowest = null;
  let count = 0;
  let noInk = 0;
  for (const e of elements) {
    if (e.notHovered) {
      notHovered.push({ selector: e.selector, order: e.order, value: "not hovered", expected: "the MCP hover tool on the element right before its hover record" });
      continue;
    }
    if (e.hidden) {
      hidden.push({ selector: e.selector, order: e.order, value: "still hidden when recorded", expected: "hover what reveals it, then the element itself, then record it" });
      continue;
    }
    if (contentWithoutInk(e)) {
      noInk += 1;
      failures.push({ selector: e.selector, order: e.order, value: "no measurable text or icon colour", expected: "a measurable colour, or the screenshot's (states.hover-pixels)", ratio: 0, required: null, reason: "no-ink" });
      continue;
    }
    let worst = null;
    let blind = null;
    for (const ink of e.inks || []) {
      const c = inkContrast(ink, opts, canvasDark);
      if (c.unknown) {
        blind ??= { ink, reason: c.unknown, deferred: c.deferred };
        continue;
      }
      count += 1;
      if (lowest === null || c.ratio < lowest) lowest = c.ratio;
      if (!worst || c.ratio / c.required < worst.c.ratio / worst.c.required) worst = { ink, c };
    }
    if (worst && worst.c.ratio < worst.c.required) {
      failures.push({
        selector: e.selector,
        order: e.order,
        value: `${worst.c.ratio.toFixed(2)}:1`,
        expected: `${worst.c.required}:1`,
        ratio: round2(worst.c.ratio),
        required: worst.c.required,
        ink: worst.ink.selector,
        kind: worst.ink.kind,
        foreground: worst.c.foreground,
        background: worst.c.background,
        ...(worst.ink.text ? { text: worst.ink.text } : {}),
      });
    } else if (blind && (!worst || blind.deferred)) {
      const entry = { selector: e.selector, order: e.order, value: "unknown", expected: `measurable ${expectedState} colours`, ink: blind.ink.selector, reason: blind.reason };
      if (pixels || blind.deferred) deferred.push({ ...entry, value: pixels ? "the hover screenshot decides" : "check the screenshot", expected: pixels ? "states.hover-pixels" : entry.expected });
      else unknown.push(entry);
    }
  }
  failures.sort((a, b) => a.ratio - b.ratio);
  const critical = failures.filter((f) => f.reason !== "no-ink" && f.ratio < opts.invisibleContrast).length;
  return makeCheck(
    opts,
    id,
    failures.length ? "fail" : unknown.length || notHovered.length || hidden.length || deferred.length ? "warn" : "pass",
    `${plural(elements.length, "element")} ${measured}, ${plural(count, "text or icon", "texts or icons")} measured; ${failures.length} below the threshold` +
      (critical ? ` (${critical} below ${opts.invisibleContrast}:1, invisible)` : "") +
      (noInk ? `; ${noInk} showing content without a colour to measure` : "") +
      (lowest === null ? "" : `, lowest ${lowest.toFixed(2)}:1`) +
      (unknown.length ? `; ${unknown.length} on an unknown background` : "") +
      (deferred.length ? `; ${deferred.length} left to the ${pixels ? "hover screenshot" : "screenshot"} (paint or colours the probe can't compose)` : "") +
      (notHovered.length ? `; ${notHovered.length} not hovered` : "") +
      (hidden.length ? `; ${hidden.length} still hidden when recorded` : ""),
    `while ${expectedState}: ≥ ${opts.contrastNormal}:1 for text, ≥ ${opts.contrastLarge}:1 for large text, ≥ ${opts.nonTextContrast}:1 for icons`,
    [...failures, ...notHovered, ...hidden, ...unknown, ...deferred],
    { failures: failures.length - noInk, critical, noInk, unknown: unknown.length, deferred: deferred.length, notHovered: notHovered.length, hidden: hidden.length, lowest: lowest === null ? null : round2(lowest) },
  );
}

// ---------- states: the focus indicator ----------

const BOX_SIDES = ["border-top", "border-right", "border-bottom", "border-left"];
const isNone = (v) => v === undefined || v === null || v === "none";
// Whether an effective style (one part of the state probe's snapshot) paints anything.
const paintsPart = (p) => {
  if (!p || p.content === "none") return false;
  const bg = parseColor(p["background-color"]);
  const opacity = p.opacity === undefined || p.opacity === "" ? 1 : parseFloat(p.opacity);
  if (!(opacity > 0) || p.visibility === "hidden") return false;
  return (
    !isNone(p.outline) ||
    !isNone(p["box-shadow"]) ||
    BOX_SIDES.some((s) => !isNone(p[s])) ||
    Boolean(bg && bg.a > 0) ||
    !isNone(p["background-image"]) ||
    (p.content !== undefined && !/^(""|'')$/.test(p.content))
  );
};
// Whether the focus changes listed show: any change of the element itself or a descendant; a
// pseudo-element's when it paints before or after the change.
const visibleFocusChange = (focus) =>
  (focus.changes || []).some((c) => {
    if (c.part === "self" || c.part === "descendant") return c.property !== "content";
    const part = (focus.parts || {})[c.part];
    return Boolean(part) && (paintsPart(part.before) || paintsPart(part.after));
  });
const shadowColours = (value) =>
  splitTopLevel(String(value || ""), ",")
    .map((layer) => ({ inset: /\binset\b/.test(layer), color: parseColor((COLOR_IN_TEXT.exec(layer) || [])[0]) }))
    .filter((l) => l.color && l.color.a > 0);
const over = (color, base) => (color.a >= 1 ? color : composite(color, base));

// The focus indicator's contrast: the best ratio among the parts that changed (an outline,
// shadow or border against the colour next to it, a background or text colour against the
// one before). `ua` is true for the browser's own focus ring (outline-style auto), whose two
// tones are made to show on any background. ratio is null when nothing measurable changed.
export function indicatorContrast(focus, canvasDark = false) {
  const behind = effectiveBackground(focus.behind, canvasDark);
  const own = effectiveBackground(focus.own, canvasDark);
  const ratios = [];
  let ua = false;
  const against = (color, surface) => {
    if (color && surface.color) ratios.push(contrastRatio(over(color, surface.color), surface.color));
  };
  for (const c of focus.changes || []) {
    if (c.part === "descendant") continue;
    const self = c.part === "self";
    const next = self ? behind : own;
    const part = (focus.parts || {})[c.part] || {};
    if (c.property === "outline" && !isNone(c.after)) {
      if (c.after.style === "auto") ua = true;
      else against(parseColor(c.after.color), self && c.after.offset < 0 ? own : next);
    } else if (c.property === "box-shadow" && !isNone(c.after)) {
      for (const layer of shadowColours(c.after)) against(layer.color, layer.inset ? own : next);
    } else if (BOX_SIDES.includes(c.property) && !isNone(c.after)) {
      against(parseColor(c.after.color), next);
    } else if ((c.property === "background-color" || c.property === "opacity") && behind.color && own.color) {
      if (self && c.property === "background-color") {
        const a = parseColor(c.before);
        const b = parseColor(c.after);
        if (a && b) ratios.push(contrastRatio(over(b, behind.color), over(a, behind.color)));
      } else if (!self) {
        const fill = (p) => {
          const bg = p && p.content !== "none" ? parseColor(p["background-color"]) : null;
          const opacity = p && p.opacity !== undefined ? parseFloat(p.opacity) : 1;
          return bg ? { ...bg, a: bg.a * (Number.isFinite(opacity) ? opacity : 1) } : { r: 0, g: 0, b: 0, a: 0 };
        };
        ratios.push(contrastRatio(over(fill(part.after), own.color), over(fill(part.before), own.color)));
      }
    } else if (self && c.property === "color" && own.color) {
      const a = parseColor(c.before);
      const b = parseColor(c.after);
      if (a && b) ratios.push(contrastRatio(over(b, own.color), over(a, own.color)));
    } else if (c.property === "text-decoration" && !isNone(c.after)) {
      against(parseColor(c.after.color), own);
    }
  }
  return { ratio: ratios.length ? Math.max(...ratios) : null, ua };
}

// Offenders per interactive group: the first failing member stands for the group.
const byGroup = (items, describe) => {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.e.group)) groups.set(item.e.group, []);
    groups.get(item.e.group).push(item);
  }
  return [...groups.entries()].map(([group, list]) => ({ selector: list[0].e.selector, group, members: list.length, ...describe(list[0]) }));
};

function checkFocusVisible(ctx) {
  const { opts, data } = ctx;
  let unfocusable = 0;
  let unmeasured = 0;
  let measured = 0;
  const none = [];
  const weak = [];
  for (const e of data.elements || []) {
    if (!e.focus) continue;
    if (!e.focus.focused) {
      unfocusable += 1;
      continue;
    }
    if (e.focus.focusVisible === false) {
      unmeasured += 1;
      continue;
    }
    measured += 1;
    if (!visibleFocusChange(e.focus)) {
      none.push({ e });
      continue;
    }
    const { ratio, ua } = indicatorContrast(e.focus, data.canvasDark);
    if (!ua && ratio !== null && ratio < opts.nonTextContrast) weak.push({ e, ratio });
  }
  const offenders = [
    ...byGroup(none, () => ({ value: "no visible change on focus", expected: "a visible focus indicator (WCAG 2.4.7)", reason: "no-indicator" })),
    ...byGroup(weak, (x) => ({ value: `indicator ${x.ratio.toFixed(2)}:1`, expected: `≥ ${opts.nonTextContrast}:1 against the colour next to it (WCAG 1.4.11)`, ratio: round2(x.ratio), reason: "low-contrast" })),
  ];
  const noIndicator = offenders.filter((o) => o.reason === "no-indicator").length;
  return makeCheck(
    opts,
    "states.focus-visible",
    offenders.length ? "fail" : "pass",
    `${plural(measured, "element")} focused and measured; ${plural(noIndicator, "group")} with no visible change, ${plural(offenders.length - noIndicator, "group")} with a weak indicator` +
      (unmeasured ? `; ${unmeasured} not matching :focus-visible (not judged)` : "") +
      (unfocusable ? `; ${unfocusable} that wouldn't take focus` : ""),
    `focus changes how each control looks, with ≥ ${opts.nonTextContrast}:1 against the colour next to the indicator`,
    offenders,
    { noIndicator, lowContrast: offenders.length - noIndicator, measured, unmeasured, unfocusable },
  );
}

function checkFocusContrast(ctx) {
  const { opts, data } = ctx;
  const elements = (data.elements || []).filter((e) => e.focus && e.focus.focused).map((e) => ({ selector: e.selector, order: e.order, inks: e.focus.inks }));
  return contrastCheck(opts, "states.focus-contrast", elements, data.canvasDark, { measured: "focused", expectedState: "focused" });
}

// Predicted contrast from the stylesheet rules; at a width with a real hover measurement of the
// element, the real one wins and the prediction is left out.
function checkPredicted(ctx, id, state) {
  const { opts, data, hovered } = ctx;
  const elements = (data.elements || [])
    .filter((e) => e.predicted && e.predicted[state] && !(state === "hover" && hovered.has(e.selector)))
    .map((e) => ({ selector: e.selector, order: e.order, inks: e.predicted[state] }));
  const replaced = state === "hover" ? (data.elements || []).filter((e) => e.predicted && e.predicted.hover && hovered.has(e.selector)).length : 0;
  const check = contrastCheck(opts, id, elements, data.canvasDark, {
    measured: `with ${state === "hover" ? ":hover" : ":active"} colour rules${replaced ? ` (${replaced} more measured for real)` : ""}`,
    expectedState: state === "hover" ? "hovered" : "pressed",
  });
  check.values.replacedByReal = replaced;
  return check;
}

const moves = (e) => (e.transition && e.transition.duration > 0 && e.transition.property !== "none") || (e.animation && e.animation.name !== "none" && e.animation.duration > 0);
const sheetNote = (data) => {
  const n = (data.sheets?.unreadable || []).length;
  return n ? `; ${plural(n, "stylesheet")} couldn't be read (cross-origin), so their rules weren't seen` : "";
};

function checkHover(ctx) {
  const { opts, data } = ctx;
  const quiet = (e) => e.rules.hover.self + e.rules.hover.descendants === 0 && ["auto", "default", ""].includes(e.cursor) && !moves(e);
  const groups = countBy(data.elements || [], (e) => e.group);
  const offenders = [...groups.entries()]
    .filter(([, list]) => list.every(quiet))
    .map(([group, list]) => ({ selector: list[0].selector, group, members: list.length, value: "no :hover rule, cursor or transition", expected: "a visible response to the pointer" }));
  return makeCheck(
    opts,
    "states.hover",
    offenders.length ? "warn" : "pass",
    `${plural(groups.size, "interactive group")}; ${offenders.length} without any hover feedback${sheetNote(data)}`,
    "each kind of control responds to the pointer: a :hover rule, a pointer cursor or a transition",
    offenders,
    { groups: groups.size },
  );
}

function checkActive(ctx) {
  const { opts, data } = ctx;
  const quiet = (e) => e.rules.active.self + e.rules.active.descendants === 0 && !moves(e) && !e.ripple;
  const groups = countBy(data.elements || [], (e) => e.group);
  const offenders = [...groups.entries()]
    .filter(([, list]) => list.every(quiet))
    .map(([group, list]) => ({ selector: list[0].selector, group, members: list.length, value: "no :active rule, transition, animation or ripple", expected: "a visible response to a press" }));
  return makeCheck(
    opts,
    "states.active",
    offenders.length ? "warn" : "pass",
    `${plural(groups.size, "interactive group")}; ${offenders.length} without any click feedback${sheetNote(data)}`,
    "each kind of control responds to a press: an :active rule, a transition, an animation or a ripple",
    offenders,
    { groups: groups.size },
  );
}

function checkLayoutShift(ctx) {
  const { opts, data } = ctx;
  const items = [];
  for (const e of data.elements || []) {
    const focus = e.focus && e.focus.focused ? e.focus.layout || [] : [];
    const hover = e.rules.hover.layout || [];
    if (focus.length) items.push({ e, value: `focus changes ${focus.map((l) => `${l.property} ${l.before} → ${l.after}`).slice(0, 3).join(", ")}` });
    else if (hover.length) items.push({ e, value: `hover sets ${hover.map((l) => `${l.property} ${l.value} (now ${l.current})`).slice(0, 3).join(", ")}` });
  }
  const offenders = byGroup(items, (x) => ({ value: x.value, expected: "hover and focus change colour, outline, shadow or transform, not size or position" }));
  return makeCheck(
    opts,
    "states.layout-shift",
    offenders.length ? "warn" : "pass",
    `${plural(offenders.length, "group")} whose size, spacing or position changes on hover or focus`,
    "nothing moves or resizes when a control is hovered or focused",
    offenders,
  );
}

function checkReducedMotion(ctx) {
  const { opts, data } = ctx;
  const items = (data.elements || []).filter((e) => moves(e) && e.reducedMotion === false).map((e) => ({ e }));
  const offenders = byGroup(items, (x) => ({
    value: x.e.animation?.name !== "none" && x.e.animation?.duration > 0 ? `animation ${x.e.animation.name} ${x.e.animation.duration}s` : `transition ${x.e.transition.property} ${x.e.transition.duration}s`,
    expected: "a prefers-reduced-motion: reduce rule that removes it, or the motion only under no-preference",
  }));
  return makeCheck(
    opts,
    "states.reduced-motion",
    offenders.length ? "warn" : "pass",
    `${plural(offenders.length, "group")} with motion and no reduced-motion rule${data.prefersReducedMotion ? " (collected with reduced motion on)" : ""}${sheetNote(data)}`,
    "transitions and animations stop or shorten under prefers-reduced-motion: reduce",
    offenders,
  );
}

function analyseStatesCollection(data, opts, hovered) {
  const ctx = { data, opts, hovered };
  return [
    checkFocusVisible(ctx),
    checkFocusContrast(ctx),
    checkPredicted(ctx, "states.hover-contrast-predicted", "hover"),
    checkPredicted(ctx, "states.active-contrast-predicted", "active"),
    checkHover(ctx),
    checkActive(ctx),
    checkLayoutShift(ctx),
    checkReducedMotion(ctx),
  ];
}

const usableHover = (e) => !e.disabled;
// A record that should show its element: a hidden control's stand-in, or a revealed control,
// is visible when hovered; a record taken through a descendant or of a hidden control (not its
// stand-in) doesn't count as the element's.
const hiddenWhenRecorded = (e) => e.visible === false && e.hovered;

function analyseHoverCollection(data, opts) {
  const elements = (data.entries || [])
    .filter(usableHover)
    .map((e) => ({ selector: e.selector, order: e.order, inks: e.inks, content: e.content, notHovered: !e.hovered, hidden: hiddenWhenRecorded(e) }));
  return [
    contrastCheck(opts, "states.hover-contrast", elements, data.canvasDark, { measured: "hovered", expectedState: "hovered", pixels: true }),
    checkHoverPixels(data, opts),
  ];
}

// The hover screenshots: each usable record's PNG (data.shots[order] = { file, png } or
// { file, missing: true }) measured by lib/visual-pixels.mjs. No distinguishable ink where the
// element shows text or an icon, or a ratio below 1.5:1, is critical; below the WCAG
// threshold high; a missing, unreadable or mismatched screenshot is high (unmeasured).
function checkHoverPixels(data, opts) {
  const failures = [];
  const unmeasured = [];
  let measured = 0;
  let lowest = null;
  const records = (data.entries || []).filter((e) => usableHover(e) && e.hovered && !hiddenWhenRecorded(e));
  for (const e of records) {
    const shot = data.shots ? data.shots[e.order] : undefined;
    if (!shot || shot.missing || !shot.png) {
      unmeasured.push({ selector: e.selector, order: e.order, value: "no screenshot", expected: shot?.file ? `the element's screenshot ${path.basename(shot.file)}` : "a screenshot of the element right after its hover record", reason: "missing" });
      continue;
    }
    const result = analyseShot(shot.png, e, opts, (size, weight) => isLargeText(size, weight, opts));
    if (result.unmeasurable) {
      unmeasured.push({ selector: e.selector, order: e.order, value: "unmeasured", expected: "a screenshot of this element alone, while hovered", reason: result.unmeasurable, file: path.basename(shot.file) });
      continue;
    }
    measured += 1;
    const w = result.worst;
    if (!w) continue;
    const ratio = w.noInk ? 1 : w.ratio;
    if (lowest === null || ratio < lowest) lowest = ratio;
    if (w.noInk || ratio < w.required) {
      failures.push({
        selector: e.selector,
        order: e.order,
        value: w.noInk ? "no visible text or icon" : `${ratio.toFixed(2)}:1`,
        expected: `${w.required}:1`,
        ratio: round2(ratio),
        required: w.required,
        ink: w.ink ? w.ink.selector : null,
        kind: w.ink ? w.ink.kind : "content",
        foreground: w.noInk ? null : w.ink,
        background: w.background,
        ...(w.ink && w.ink.text ? { text: w.ink.text } : {}),
        file: path.basename(shot.file),
        ...(w.noInk ? { reason: "no-ink" } : {}),
      });
    }
  }
  failures.sort((a, b) => a.ratio - b.ratio);
  const critical = failures.filter((f) => f.reason === "no-ink" || f.ratio < opts.invisibleContrast).length;
  return makeCheck(
    opts,
    "states.hover-pixels",
    failures.length ? "fail" : unmeasured.length ? "warn" : "pass",
    `${plural(records.length, "element")} hovered, ${measured} screenshot${measured === 1 ? "" : "s"} measured; ${failures.length} below the threshold` +
      (critical ? ` (${critical} invisible: no distinguishable ink or below ${opts.invisibleContrast}:1)` : "") +
      (lowest === null ? "" : `, lowest ${lowest.toFixed(2)}:1`) +
      (unmeasured.length ? `; ${unmeasured.length} without a usable screenshot` : ""),
    `in the screenshot while hovered: ≥ ${opts.contrastNormal}:1 for text, ≥ ${opts.contrastLarge}:1 for large text, ≥ ${opts.nonTextContrast}:1 for icons`,
    [...failures, ...unmeasured],
    { failures: failures.length, critical, unmeasured: unmeasured.length, measured, lowest: lowest === null ? null : round2(lowest) },
  );
}

// Hover stores of one width are one measurement: entries by selector, the later file winning,
// each with its own file's screenshots.
const joinHovers = (list) => {
  const byWidth = new Map();
  for (const h of list) {
    const width = h.viewport.width;
    if (!byWidth.has(width)) byWidth.set(width, { ...h, entries: [], shots: undefined });
    const joined = byWidth.get(width);
    const entries = new Map(joined.entries.map((e) => [e.selector, e]));
    for (const e of h.entries || []) entries.set(e.selector, e);
    joined.entries = [...entries.values()].sort((a, b) => a.order - b.order);
    if (h.shots) {
      joined.shots = { ...(joined.shots || {}) };
      for (const e of h.entries || []) if (Object.hasOwn(h.shots, e.order)) joined.shots[e.order] = h.shots[e.order];
    }
  }
  return [...byWidth.values()];
};

// The screenshots of a hover file's records: { [order]: { file, png } or { file, missing } },
// read from disk next to the file (hoverShotPath).
export function loadHoverShots(hoverFile, data) {
  const shots = {};
  for (const e of data.entries || []) {
    const file = hoverShotPath(hoverFile, e.order);
    shots[e.order] = existsSync(file) ? { file, png: readFileSync(file) } : { file, missing: true };
  }
  return shots;
}

// The interactive groups of states collections: key -> { tag, count (the most in one
// collection), members: Set of selectors }. A group lists its first LIMITS.members members;
// every element of the collection counts as a member of its group too.
export function stateGroups(collections) {
  const groups = new Map();
  for (const c of collections) {
    for (const g of c.groups || []) {
      if (!groups.has(g.key)) groups.set(g.key, { tag: g.tag, count: 0, members: new Set() });
      const entry = groups.get(g.key);
      entry.count = Math.max(entry.count, g.count || 0);
      for (const m of g.members || []) entry.members.add(m);
    }
    for (const e of c.elements || []) if (e.group && groups.has(e.group)) groups.get(e.group).members.add(e.selector);
  }
  return groups;
}

// The elements of a states collection the hover stores of its width don't measure: not
// recorded, recorded without the pointer on it, recorded while it (or its stand-in) was still
// hidden, recorded through a descendant or a hidden control instead of the element or its
// stand-in, or (with `needShots`) without its screenshot. An element is matched by its
// selector, which the hover record takes from the states run, so a hover that changes the page
// doesn't move it.
export function hoverGaps(states, hovers, { needShots = false } = {}) {
  const recorded = new Map();
  const shots = new Map();
  for (const h of hovers) {
    for (const e of h.entries || []) {
      recorded.set(e.selector, e);
      if (h.shots && Object.hasOwn(h.shots, e.order)) shots.set(e.selector, h.shots[e.order]);
    }
  }
  const gaps = [];
  for (const e of states.elements || []) {
    const r = recorded.get(e.selector);
    const gap = (why) => gaps.push({ order: e.order, selector: e.selector, why });
    if (!r) gap("not recorded");
    else if (!r.hovered) gap("recorded without the pointer on it");
    else if (r.via === "descendant") gap(`recorded through ${r.through || "an element inside it"}; hover, record and screenshot it by its own uid${e.proxy ? ` or its stand-in's (${e.proxy})` : ""}`);
    else if (r.via === "hidden") gap(`recorded through the hidden control; hover and record its stand-in ${e.proxy || "(its label)"} instead`);
    else if (r.visible === false) gap(e.hidden === "revealed" ? `still hidden when recorded; hover ${e.revealer || "what reveals it"} first, then the element itself` : "not visible when recorded");
    else if (needShots) {
      const shot = shots.get(e.selector);
      if (!shot || shot.missing) gap(`no screenshot${shot?.file ? ` ${path.basename(shot.file)}` : ""}`);
    }
  }
  return gaps;
}

// ---------- analysis ----------

function assertStates(data) {
  if (data.version !== STATES_VERSION) throw new TypeError(`${data.kind} version ${data.version} is not ${STATES_VERSION}`);
  if (!data.viewport || !Number.isFinite(data.viewport.width)) throw new TypeError(`${data.kind} collection has no viewport width`);
  if (data.kind === STATES_KIND && !Array.isArray(data.elements)) throw new TypeError("states collection has no elements list");
  if (data.kind === HOVER_KIND && !Array.isArray(data.entries)) throw new TypeError("hover collection has no entries list");
}

function assertCollection(data) {
  if (!data || typeof data !== "object" || data.kind !== COLLECTION_KIND) {
    throw new TypeError(`not a visual-audit collection (expected kind "${COLLECTION_KIND}" from lib/visual-audit-page.js)`);
  }
  if (data.version !== COLLECTION_VERSION) throw new TypeError(`collection version ${data.version} is not ${COLLECTION_VERSION}`);
  if (!data.viewport || !Number.isFinite(data.viewport.width)) throw new TypeError("collection has no viewport width");
}

function analyseCollection(data, opts) {
  const boxes = data.boxes || [];
  const children = new Map();
  boxes.forEach((b) => {
    if (b.parent < 0) return;
    if (!children.has(b.parent)) children.set(b.parent, []);
    children.get(b.parent).push(b);
  });
  const rootFontSize = data.document?.rootFontSize || 16;
  const ctx = {
    data,
    opts,
    boxes,
    children,
    texts: data.texts || [],
    interactive: data.interactive || [],
    tokens: readTokens(data.tokens, rootFontSize),
    rootFontSize,
  };
  const pageScroll = checkPageScroll(ctx);
  return [
    checkFontFamilies(ctx),
    checkFontSizes(ctx),
    checkFontWeights(ctx),
    checkHeadings(ctx),
    checkLineHeight(ctx),
    checkEdges(ctx),
    checkRepeatedSizes(ctx),
    checkTextAlign(ctx),
    checkSpacingScale(ctx),
    checkRepeatedGaps(ctx),
    checkContrast(ctx),
    checkPalette(ctx),
    pageScroll,
    checkOutsideViewport(ctx, pageScroll),
    checkTextOverflow(ctx),
    checkInteractiveOverlap(ctx),
    checkOccluded(ctx),
    checkClipped(ctx),
    checkDocument(ctx),
    checkImagesAlt(ctx),
    checkFormLabels(ctx),
    checkAccessibleNames(ctx),
    checkHeadingOrder(ctx),
    checkTargetSize(ctx),
    checkTabindex(ctx),
    checkKeyboard(ctx),
    checkRadius(ctx),
    checkShadow(ctx),
  ];
}

// The same finding (selector, value, expected and what it is about) at several widths is
// one offender listing every width it appears at.
const mergeOffenders = (perWidth) => {
  const merged = new Map();
  for (const { width, offenders } of perWidth) {
    for (const o of offenders) {
      const key = JSON.stringify([o.selector, o.value, o.expected, o.check ?? null, o.other ?? null]);
      if (merged.has(key)) merged.get(key).viewports.push(width);
      else merged.set(key, { ...o, viewports: [width] });
    }
  }
  return [...merged.values()];
};

const worst = (statuses) => statuses.reduce((a, b) => (STATUS_RANK[b] > STATUS_RANK[a] ? b : a), "pass");
const maxSeverity = (list) => list.reduce((a, b) => ((SEVERITY_RANK[b] || 0) > (SEVERITY_RANK[a] || 0) ? b : a), null);

// One or more collections (one per viewport, e.g. 375, 768 and 1280 wide) → checks. Each
// offender carries `viewports`, the widths it was found at. With several viewports each
// check reports its worst status, `viewports` (status per width) and `onlyAt` when it
// flags some widths only; responsive.viewport-specific lists those checks.
// Per-viewport check lists of one kind -> one list: with one viewport each offender is tagged
// with its width; with several, each check takes its worst status, `viewports` (status per
// width) and `onlyAt` when it flags some widths only.
function mergeViewports(perViewport, opts) {
  if (perViewport.length === 0) return [];
  const widths = perViewport.map((v) => v.data.viewport.width);
  if (perViewport.length === 1) {
    return perViewport[0].checks.map((c) => ({
      ...c,
      offenders: c.offenders.slice(0, opts.maxOffenders).map((o) => ({ ...o, viewports: [widths[0]] })),
      severity: suggestedSeverity(c),
    }));
  }
  return perViewport[0].checks.map((first) => {
    const entries = perViewport.map((v) => v.checks.find((c) => c.id === first.id));
    const viewports = entries.map((c, i) => ({ width: widths[i], status: c.status, measured: c.measured, offenderCount: c.offenderCount, severity: suggestedSeverity(c), category: c.category }));
    const offenders = mergeOffenders(entries.map((c, i) => ({ width: widths[i], offenders: c.offenders })));
    const status = worst(entries.map((c) => c.status));
    const merged = {
      ...first,
      status,
      category: checkCategory(first.id, status),
      measured: viewports.map((v) => `${v.width}px: ${v.measured}`).join("; "),
      offenders: offenders.slice(0, opts.maxOffenders),
      offenderCount: offenders.length,
      values: Object.fromEntries(entries.map((c, i) => [widths[i], c.values])),
      viewports,
    };
    const flagged = viewports.filter((v) => v.status !== "pass").map((v) => v.width);
    if (flagged.length && flagged.length < viewports.length) merged.onlyAt = flagged;
    merged.severity = suggestedSeverity(merged);
    return merged;
  });
}

const KIND_SCRIPT = `"${COLLECTION_KIND}" from lib/visual-audit-page.js, or "${STATES_KIND}" or "${HOVER_KIND}" from lib/visual-audit-states.js`;

// Collections (audit, states and hover, in any mix; one per viewport) → checks. Each offender
// carries `viewports`, the widths it was found at. With several viewports of one kind each
// check reports its worst status, `viewports` (status per width) and `onlyAt` when it flags
// some widths only; responsive.viewport-specific lists those checks. Hover stores of one width
// are joined. A predicted hover contrast is left out where a hover store measured the element
// at the same width.
export function analyseVisual(input, options = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const parsed = typeof input === "string" ? JSON.parse(input) : input;
  const collections = (Array.isArray(parsed) ? parsed : [parsed]).map((c) => (typeof c === "string" ? JSON.parse(c) : c));
  if (collections.length === 0) throw new TypeError("no collections to analyse");
  const kindOf = (c) => (c && typeof c === "object" ? c.kind : undefined);
  for (const c of collections) {
    if (![COLLECTION_KIND, STATES_KIND, HOVER_KIND].includes(kindOf(c))) throw new TypeError(`not a visual-audit collection (expected kind ${KIND_SCRIPT})`);
  }
  const byWidth = (a, b) => a.viewport.width - b.viewport.width;
  const audits = collections.filter((c) => c.kind === COLLECTION_KIND);
  const states = collections.filter((c) => c.kind === STATES_KIND);
  audits.forEach(assertCollection);
  states.forEach(assertStates);
  collections.filter((c) => c.kind === HOVER_KIND).forEach(assertStates);
  const hovers = joinHovers(collections.filter((c) => c.kind === HOVER_KIND));
  [audits, states, hovers].forEach((list) => list.sort(byWidth));
  const unbounded = { ...opts, maxOffenders: Infinity };
  const hoveredAt = new Map(hovers.map((h) => [h.viewport.width, new Set((h.entries || []).filter((e) => e.hovered).map((e) => e.selector))]));
  const groups = [
    audits.map((data) => ({ data, checks: analyseCollection(data, unbounded) })),
    states.map((data) => ({ data, checks: analyseStatesCollection(data, unbounded, hoveredAt.get(data.viewport.width) || new Set()) })),
    hovers.map((data) => ({ data, checks: analyseHoverCollection(data, unbounded) })),
  ];
  const checks = groups.flatMap((perViewport) => mergeViewports(perViewport, opts));
  if (groups.some((g) => g.length > 1)) {
    const specific = checks
      .filter((c) => c.onlyAt)
      .map((c) => ({
        selector: null,
        check: c.id,
        value: `${c.status} at ${c.onlyAt.map((w) => `${w}px`).join(", ")}`,
        expected: `same result at ${c.viewports.map((v) => `${v.width}px`).join(", ")}`,
        failingAt: c.onlyAt,
        passingAt: c.viewports.map((v) => v.width).filter((w) => !c.onlyAt.includes(w)),
      }));
    const widths = [...new Set(groups.flat().map((v) => v.data.viewport.width))].sort((a, b) => a - b);
    const responsive = makeCheck(
      opts,
      "responsive.viewport-specific",
      specific.length ? "warn" : "pass",
      specific.length ? `${specific.length} check${specific.length === 1 ? "" : "s"} flag only some widths` : `every check gives the same status at ${widths.join(", ")}px`,
      "a finding at one width is looked at for the others (layout that breaks only on mobile)",
      specific,
    );
    responsive.severity = suggestedSeverity(responsive);
    checks.push(responsive);
  }

  const counts = { pass: 0, warn: 0, fail: 0 };
  const severities = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const c of checks) {
    counts[c.status] += 1;
    if (c.severity) severities[c.severity] += 1;
  }
  const capped = (list, source) =>
    list
      .filter((data) => Object.keys(data.truncated || {}).length)
      .map((data) => ({ viewport: data.viewport.width, lists: data.truncated, ...(source ? { source } : {}) }));
  const first = audits[0] || states[0] || hovers[0];
  const summary = {
    url: first.url ?? null,
    scope: audits[0]?.scope ?? null,
    viewports: audits.map((d) => ({ width: d.viewport.width, height: d.viewport.height })),
    states: states.map((d) => ({ width: d.viewport.width, height: d.viewport.height })),
    hover: hovers.map((d) => ({ width: d.viewport.width, height: d.viewport.height, entries: (d.entries || []).length, shots: d.shots ? Object.values(d.shots).filter((x) => x && x.png).length : 0 })),
    checks: checks.length,
    ...counts,
    severities,
    elements: Object.fromEntries(audits.map((d) => [d.viewport.width, d.counts || null])),
    truncated: [...capped(audits, null), ...capped(states, "states"), ...capped(hovers, "hover")],
  };
  return { summary, checks };
}

// The issue severity a check's findings suggest (critical, high, medium or low), or null
// for a pass and for responsive.viewport-specific (a cross-reference to other checks).
//   critical text or an icon below 1.5:1 while hovered, focused or pressed (real or predicted);
//           a hover screenshot with no distinguishable text or icon where the element shows
//           one, or below 1.5:1: invisible in that state
//   high    text contrast below AA on body text; horizontal page scroll; buttons or links
//           without a name; form controls without a label; a clickable only a pointer can use;
//           targets overlapping by ≥ 25%; a control covered by another element, or cut off or
//           collapsed; no visible focus indicator; text or icon contrast below its threshold
//           while hovered (real or in the screenshot), focused or pressed; a hovered control
//           showing content with no colour to measure, or still hidden when recorded; a hover
//           screenshot missing, unreadable or not of the element
//   medium  other contrast failures; content cut off beyond the viewport; text spilling out
//           of its box; images without alt; missing lang or title; targets under 24×24;
//           smaller overlaps; heading styles that differ within a level; stray font
//           families; alignment, size or gap deviations over 4px; covered, cut off or
//           collapsed text; a focus indicator under 3:1; layout that moves on hover or focus;
//           an element not hovered while hovered, or on an unknown background while focused
//   low     everything else that warns: one-off sizes, weights, radii, shadows, colours,
//           spacing off the scale, line-height, mixed text-align, heading order, positive
//           tabindex, clipped text, placeholder-only labels, unknown contrast backgrounds
//           (unknown predicted ones too), hover colours left to the hover screenshot, no hover
//           or click feedback, motion without a reduced-motion rule
export function suggestedSeverity(check, options = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  if (!check || check.status === "pass") return null;
  if (Array.isArray(check.viewports)) return maxSeverity(check.viewports.map((v) => v.severity));
  const values = check.values || {};
  const deviation = (v) => (v > opts.mediumDeviationPx ? "medium" : "low");
  switch (check.id) {
    case "visibility.occluded":
    case "visibility.clipped":
      return check.status === "fail" ? "high" : "medium";
    case "states.focus-visible":
      return values.noIndicator > 0 ? "high" : "medium";
    case "states.hover-contrast":
    case "states.focus-contrast":
    case "states.hover-contrast-predicted":
    case "states.active-contrast-predicted":
      if (values.critical > 0) return "critical";
      if (values.failures > 0 || values.noInk > 0 || values.hidden > 0) return "high";
      if (check.id === "states.hover-contrast") return values.notHovered > 0 ? "medium" : "low";
      if (check.id.endsWith("-predicted")) return "low";
      return values.unknown > 0 ? "medium" : "low";
    case "states.hover-pixels":
      if (values.critical > 0) return "critical";
      return "high";
    case "a11y.keyboard":
      return "high";
    case "states.layout-shift":
      return "medium";
    case "colour.contrast":
      if (values.bodyFailures > 0) return "high";
      return values.failures > 0 ? "medium" : "low";
    case "layout.page-scroll":
    case "a11y.accessible-names":
      return "high";
    case "a11y.form-labels":
      return check.status === "fail" ? "high" : "low";
    case "layout.interactive-overlap":
      return values.maxShare >= opts.overlapHighShare ? "high" : "medium";
    case "layout.text-overflow":
      return check.status === "fail" ? "medium" : "low";
    case "layout.outside-viewport":
    case "a11y.images-alt":
    case "a11y.document":
    case "a11y.target-size":
    case "typography.headings":
    case "typography.font-families":
      return "medium";
    case "alignment.edges":
    case "alignment.repeated-sizes":
    case "spacing.repeated-gaps":
      return deviation(values.maxDeviation || 0);
    case "responsive.viewport-specific":
      return null;
    default:
      return "low";
  }
}

// ---------- report ----------

const cell = (v) => {
  if (v === null || v === undefined) return "";
  const text = Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
};
const DETAIL_SKIP = new Set(["selector", "value", "expected", "viewports"]);

export function formatReport(result) {
  const { summary, checks } = result;
  const lines = [];
  lines.push(`# Visual audit${summary.url ? `: ${summary.url}` : ""}`);
  lines.push("");
  if (summary.scope) lines.push(`Scope: \`${summary.scope}\``);
  if (summary.viewports.length) lines.push(`Viewports: ${summary.viewports.map((v) => `${v.width}×${v.height}`).join(", ")}`);
  if (summary.states?.length) lines.push(`States: ${summary.states.map((v) => `${v.width}×${v.height}`).join(", ")}`);
  if (summary.hover?.length) lines.push(`Hover: ${summary.hover.map((v) => `${v.width}px (${v.entries} elements)`).join(", ")}`);
  lines.push(`Checks: ${summary.checks} (fail ${summary.fail}, warn ${summary.warn}, pass ${summary.pass})`);
  const sev = Object.entries(summary.severities).filter(([, n]) => n > 0);
  lines.push(`Suggested severities: ${sev.length ? sev.map(([s, n]) => `${s} ${n}`).join(", ") : "none"}`);
  for (const t of summary.truncated) {
    lines.push(`${t.source ? `${t.source[0].toUpperCase()}${t.source.slice(1)} collection` : "Collection"} capped at ${t.viewport}px: ${Object.entries(t.lists).map(([k, n]) => `${k} (${n} left out)`).join(", ")}`);
  }
  const flagged = checks
    .filter((c) => c.status !== "pass")
    .sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status] || (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0));
  lines.push("");
  lines.push("## Failures and warnings");
  if (!flagged.length) lines.push("", "None.");
  for (const c of flagged) {
    lines.push("");
    lines.push(`### ${c.status.toUpperCase()} ${c.id}: ${c.title}${c.severity ? ` (suggested severity: ${c.severity})` : ""}`);
    lines.push("");
    lines.push(`- Area: ${c.area}; category: ${c.category}`);
    lines.push(`- Measured: ${c.measured}`);
    lines.push(`- Expected: ${c.expected}`);
    if (c.onlyAt) lines.push(`- Only at: ${c.onlyAt.map((w) => `${w}px`).join(", ")}`);
    if (c.offenders.length) {
      lines.push("");
      lines.push("| Selector | Value | Expected | Viewports | Detail |");
      lines.push("|---|---|---|---|---|");
      for (const o of c.offenders) {
        const detail = Object.entries(o)
          .filter(([k]) => !DETAIL_SKIP.has(k))
          .map(([k, v]) => `${k}: ${cell(v)}`)
          .join("; ");
        lines.push(`| ${o.selector ? `\`${cell(o.selector)}\`` : ""} | ${cell(o.value)} | ${cell(o.expected)} | ${cell(o.viewports)} | ${detail} |`);
      }
      if (c.offenderCount > c.offenders.length) lines.push("", `${c.offenderCount - c.offenders.length} more not listed.`);
    }
  }
  const passed = checks.filter((c) => c.status === "pass");
  lines.push("");
  lines.push("## Passed");
  lines.push("");
  if (!passed.length) lines.push("None.");
  for (const c of passed) lines.push(`- ${c.id}: ${c.title}. ${c.measured}`);
  return `${lines.join("\n")}\n`;
}

// ---------- CLI ----------

const samePath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && samePath(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const files = args.filter((a) => a !== "--json");
  if (!files.length) {
    process.stderr.write("usage: node visual-audit.mjs <collection.json>... [--json]\n");
    process.exit(2);
  }
  try {
    const result = analyseVisual(
      files.map((f) => {
        const data = JSON.parse(readFileSync(f, "utf8"));
        if (data && data.kind === HOVER_KIND) Object.defineProperty(data, "shots", { value: loadHoverShots(f, data), enumerable: false });
        return data;
      }),
    );
    process.stdout.write(asJson ? `${JSON.stringify(result, null, 2)}\n` : formatReport(result));
  } catch (error) {
    process.stderr.write(`visual-audit: ${error.message}\n`);
    process.exit(2);
  }
}
