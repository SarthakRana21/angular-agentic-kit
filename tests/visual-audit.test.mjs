// Tests for plugins/angular-kit/lib/visual-audit.mjs (the analysis) and
// plugins/angular-kit/lib/visual-audit-page.js (the page collector, run here against a small
// fake DOM). Run: node --test tests/
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import {
  CHECKS,
  COLLECTION_KIND,
  COLLECTION_VERSION,
  COLLECTOR_PATH,
  DEFAULT_OPTIONS,
  analyseVisual,
  clusterValues,
  collectorSource,
  checkCategory,
  composite,
  contrastRatio,
  HOVER_KIND,
  hoverGaps,
  indicatorContrast,
  inkContrast,
  stateGroups,
  STATES_KIND,
  STATES_PATH,
  statesSource,
  UNDISMISSABLE_CRITICAL,
  effectiveBackground,
  formatReport,
  inferBaseUnit,
  isLargeText,
  modeWithin,
  normalizeShadow,
  parseColor,
  parseLength,
  readTokens,
  relativeLuminance,
  suggestedSeverity,
  toHex,
} from "../plugins/angular-kit/lib/visual-audit.mjs";
import { crc32, decodePng, PngError, pngSize } from "../plugins/angular-kit/lib/png.mjs";
import { canvas, encodePng } from "./png-fixtures.mjs";
import { analyseShot, shotSizeProblem } from "../plugins/angular-kit/lib/visual-pixels.mjs";

// ---------- synthetic collections ----------

const collection = (over = {}) => ({
  kind: COLLECTION_KIND,
  version: COLLECTION_VERSION,
  url: "http://localhost:4200/",
  viewport: { width: 1280, height: 800, dpr: 1 },
  scroll: { x: 0, y: 0 },
  scope: null,
  document: { lang: "en", title: "App", dir: "ltr", colorScheme: "normal", canvasDark: false, rootFontSize: 16, scrollWidth: 1280, clientWidth: 1280, scrollHeight: 800, overflowX: "visible" },
  tokens: {},
  fonts: {},
  headings: [],
  boxes: [],
  texts: [],
  interactive: [],
  images: [],
  controls: [],
  counts: {},
  truncated: {},
  ...over,
});
const WHITE_BG = { layers: ["rgb(255, 255, 255)"], unknown: null };
const text = (over = {}) => ({
  box: -1,
  selector: "p",
  tag: "p",
  role: "",
  family: "inter",
  size: 16,
  weight: 400,
  lineHeight: 24,
  letterSpacing: 0,
  color: "rgb(17, 17, 17)",
  background: WHITE_BG,
  length: 10,
  align: "start",
  ...over,
});
const box = (over = {}) => ({ selector: "div", key: "div", tag: "div", parent: -1, rect: [0, 0, 100, 20], display: "block", ...over });
const target = (over = {}) => ({ selector: "button", tag: "button", role: "", name: "Go", nameSource: "content", focusable: true, tabindex: null, rect: [0, 0, 40, 40], parent: -1, box: -1, ...over });
const run = (data, id, options) => {
  const found = analyseVisual(data, options).checks.find((c) => c.id === id);
  assert.ok(found, `check ${id} exists`);
  return found;
};
const values = (check, field = "value") => check.offenders.map((o) => o[field]);

// ---------- colour maths ----------

test("contrast ratio matches WCAG examples", () => {
  assert.equal(contrastRatio(parseColor("#767676"), parseColor("#ffffff")).toFixed(2), "4.54");
  assert.equal(contrastRatio(parseColor("#777777"), parseColor("#ffffff")).toFixed(2), "4.48");
  assert.equal(contrastRatio(parseColor("#000"), parseColor("#fff")), 21);
  assert.equal(contrastRatio(parseColor("#fff"), parseColor("#000")), 21);
  assert.equal(contrastRatio(parseColor("#808080"), parseColor("#808080")), 1);
  assert.equal(relativeLuminance(parseColor("#ffffff")), 1);
  assert.equal(relativeLuminance(parseColor("#000000")), 0);
  assert.equal(contrastRatio(parseColor("#949494"), parseColor("#fff")).toFixed(2), "3.03");
});

test("alpha compositing: source-over in sRGB, translucent text and stacked backgrounds", () => {
  const grey = composite(parseColor("rgba(0, 0, 0, 0.5)"), parseColor("#fff"));
  assert.deepEqual([grey.r, grey.g, grey.b, grey.a], [127.5, 127.5, 127.5, 1]);
  assert.equal(
    contrastRatio(parseColor("rgba(0, 0, 0, 0.5)"), parseColor("#fff")).toFixed(4),
    contrastRatio({ r: 127.5, g: 127.5, b: 127.5, a: 1 }, parseColor("#fff")).toFixed(4),
  );
  const stacked = effectiveBackground({ layers: ["rgba(0, 0, 255, 0.5)", "rgb(255, 255, 255)"], unknown: null });
  assert.deepEqual([stacked.color.r, stacked.color.g, stacked.color.b], [127.5, 127.5, 255]);
  const overCanvas = effectiveBackground({ layers: ["rgba(0, 0, 0, 0.2)"], unknown: null });
  assert.equal(toHex(overCanvas.color), "#cccccc");
  assert.equal(effectiveBackground({ layers: [], unknown: null }).color.r, 255);
  assert.equal(effectiveBackground({ layers: [], unknown: null }, true).unknown, "dark canvas");
  assert.equal(effectiveBackground({ layers: ["rgb(0, 0, 0)"], unknown: null }, true).unknown, null);
  assert.equal(effectiveBackground({ layers: [], unknown: "gradient" }).unknown, "gradient");
  assert.equal(effectiveBackground({ layers: ["currentcolor"], unknown: null }).unknown, "colour format");
  const twoTranslucent = composite(parseColor("rgba(255, 0, 0, 0.5)"), parseColor("rgba(0, 0, 255, 0.5)"));
  assert.equal(twoTranslucent.a, 0.75);
});

test("parseColor reads the formats Chrome computes and tokens use", () => {
  const hex = (v) => toHex(parseColor(v));
  assert.equal(hex("#abc"), "#aabbcc");
  assert.equal(hex("#abcd"), "#aabbccdd");
  assert.equal(hex("#112233"), "#112233");
  assert.equal(hex("rgb(17, 34, 51)"), "#112233");
  assert.equal(hex("rgba(17, 34, 51, 0.5)"), "#11223380");
  assert.equal(hex("rgb(17 34 51 / 50%)"), "#11223380");
  assert.equal(hex("rgb(100% 0% 0%)"), "#ff0000");
  assert.equal(hex("hsl(120 100% 25%)"), "#008000");
  assert.equal(hex("hsla(0, 0%, 100%, 1)"), "#ffffff");
  assert.equal(hex("oklch(1 0 0)"), "#ffffff");
  assert.equal(hex("oklch(0.637 0.237 25.331)"), "#fb2c36");
  assert.equal(hex("oklch(62.3% 0.214 259.815)"), "#2b7fff");
  assert.equal(hex("oklab(0 0 0)"), "#000000");
  assert.equal(hex("lab(50 0 0)"), "#777777");
  assert.equal(hex("lch(50% 0 0)"), "#777777");
  assert.equal(hex("color(srgb 1 0.5 0)"), "#ff8000");
  assert.equal(hex("color(display-p3 1 0 0)"), "#ff0000");
  assert.equal(hex("white"), "#ffffff");
  assert.deepEqual(parseColor("transparent"), { r: 0, g: 0, b: 0, a: 0 });
  assert.equal(parseColor("currentcolor"), null);
  assert.equal(parseColor("var(--x)"), null);
  assert.equal(parseColor("12px"), null);
  assert.equal(parseColor(""), null);
});

test("isLargeText follows WCAG: 24px, or 18.66px bold", () => {
  assert.equal(isLargeText(24, 400), true);
  assert.equal(isLargeText(23.9, 400), false);
  assert.equal(isLargeText(18.66, 700), true);
  assert.equal(isLargeText(18.66, 600), false);
  assert.equal(isLargeText(18, 700), false);
});

// ---------- numbers and tokens ----------

test("clusterValues merges values within the tolerance and names each cluster by its most used value", () => {
  const clusters = clusterValues([16, 16, 16.4, 14, 13, 24], (v) => v, 0.5);
  assert.deepEqual(clusters.map((c) => [c.value, c.count]), [[13, 1], [14, 1], [16, 3], [24, 1]]);
  assert.deepEqual(clusterValues([], (v) => v, 0.5), []);
});

test("modeWithin finds the value most others are within tolerance of", () => {
  assert.deepEqual(modeWithin([10, 10, 13], 1), { value: 10, count: 2 });
  assert.deepEqual(modeWithin([10, 10.8, 11.6, 20], 1), { value: 10.8, count: 3 });
  assert.deepEqual(modeWithin([], 1), { value: null, count: 0 });
});

test("inferBaseUnit: unit token, token GCD, then the largest candidate covering 80% of values", () => {
  assert.deepEqual(inferBaseUnit([5, 7], { spacingUnit: 4 }), { unit: 4, source: "token", coverage: null });
  assert.deepEqual(inferBaseUnit([5, 7], { spacing: [8, 16, 24, 32] }), { unit: 8, source: "tokens", coverage: null });
  assert.equal(inferBaseUnit([8, 16, 24], { spacing: [10, 8, 16] }).source, "values");
  assert.deepEqual(inferBaseUnit([8, 16, 24, 32, 12, 4, 20]), { unit: 4, source: "values", coverage: 1 });
  assert.deepEqual(inferBaseUnit([8, 16, 24, 32, 8, 40, 12]), { unit: 8, source: "values", coverage: 0.86 });
  assert.deepEqual(inferBaseUnit([8, 16, 24, 32, 8, 40, 16, 8, 48, 12]), { unit: 8, source: "values", coverage: 0.9 });
  assert.deepEqual(inferBaseUnit([12, 18, 24, 30, 6]), { unit: 6, source: "values", coverage: 1 });
  const none = inferBaseUnit([5, 7, 9, 11, 13]);
  assert.equal(none.unit, null);
  assert.equal(none.source, "none");
  assert.equal(inferBaseUnit([]).unit, null);
});

test("parseLength converts px, rem and em; unitless only for zero", () => {
  assert.equal(parseLength("4px"), 4);
  assert.equal(parseLength("0.25rem"), 4);
  assert.equal(parseLength("1.5em", 10), 15);
  assert.equal(parseLength("0"), 0);
  assert.equal(parseLength("4"), null);
  assert.equal(parseLength("calc(1rem + 2px)"), null);
});

test("normalizeShadow gives computed and authored shadows one spelling", () => {
  const authored = normalizeShadow("0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)");
  const computed = normalizeShadow("rgba(0, 0, 0, 0.1) 0px 1px 3px 0px, rgba(0, 0, 0, 0.1) 0px 1px 2px -1px");
  assert.equal(authored, "0 1 3 0 #0000001a, 0 1 2 -1 #0000001a");
  assert.equal(computed, authored);
  assert.equal(normalizeShadow("inset 0 0 0 1px #fff"), "inset 0 0 0 1 #ffffff");
  assert.equal(normalizeShadow("none"), null);
});

test("readTokens reads Tailwind v4 and Angular Material style tokens", () => {
  const tw = readTokens({
    "--font-sans": 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji"',
    "--font-mono": "ui-monospace, monospace",
    "--default-font-feature-settings": "normal",
    "--text-sm": "0.875rem",
    "--text-sm--line-height": "calc(1.25 / 0.875)",
    "--font-weight-semibold": "600",
    "--spacing": "0.25rem",
    "--radius-md": "0.375rem",
    "--color-red-500": "oklch(63.7% 0.237 25.331)",
    "--shadow-sm": "0 1px 3px 0 rgb(0 0 0 / 0.1)",
  });
  assert.deepEqual([...tw.families], ["ui-sans-serif", "ui-monospace"]);
  assert.deepEqual(tw.fontSizes, [14]);
  assert.deepEqual(tw.weights, [600]);
  assert.equal(tw.spacingUnit, 4);
  assert.deepEqual(tw.radii, [6]);
  assert.equal(tw.colors.length, 1);
  assert.equal(toHex(tw.colors[0].color), "#fb2c36");
  assert.deepEqual([...tw.shadows], ["0 1 3 0 #0000001a"]);
  const mat = readTokens({
    "--mat-sys-body-large-font": "Roboto",
    "--mat-sys-body-large-size": "1rem",
    "--mat-sys-body-large-weight": "400",
    "--mat-sys-body-large": "400 1rem / 1.5rem Roboto",
    "--mat-sys-corner-small": "8px",
    "--mat-sys-primary": "#005cbb",
    "--gap-lg": "24px",
  });
  assert.deepEqual([...mat.families], ["roboto"]);
  assert.deepEqual(mat.fontSizes, [16]);
  assert.deepEqual(mat.weights, [400]);
  assert.deepEqual(mat.radii, [8]);
  assert.deepEqual(mat.spacing, [24]);
  assert.equal(mat.colors[0].name, "--mat-sys-primary");
});

// ---------- typography ----------

test("typography.font-families: more than two families, families outside the tokens, unloaded fonts", () => {
  const many = run(
    collection({ texts: [...Array(5)].map(() => text()).concat([...Array(3)].map(() => text({ family: "roboto" })), [text({ family: "arial", selector: "button.x" })]) }),
    "typography.font-families",
  );
  assert.equal(many.status, "warn");
  assert.deepEqual(values(many), ["arial"]);
  assert.equal(many.offenders[0].selector, "button.x");

  const withCode = run(collection({ texts: [text(), text({ tag: "code", family: "jetbrains mono" }), text({ family: "roboto" })] }), "typography.font-families");
  assert.equal(withCode.status, "pass");

  const tokens = { "--font-sans": "Inter, sans-serif" };
  const offToken = run(collection({ tokens, texts: [text(), text({ family: "roboto" })] }), "typography.font-families");
  assert.deepEqual(values(offToken), ["roboto"]);
  assert.equal(offToken.offenders[0].reason, "not a font token");
  assert.equal(run(collection({ tokens, texts: [text(), text()] }), "typography.font-families").status, "pass");

  const unloaded = run(collection({ texts: [text()], fonts: { inter: { uses: 1, available: false } } }), "typography.font-families");
  assert.equal(unloaded.status, "warn");
  assert.match(unloaded.offenders[0].reason, /not loaded/);
});

test("typography.font-sizes: one-off sizes are flagged unless they are tokens", () => {
  const texts = [...Array(5)].map(() => text()).concat([...Array(3)].map(() => text({ size: 14 })), [text({ size: 13, selector: "span.odd" })]);
  const check = run(collection({ texts }), "typography.font-sizes");
  assert.equal(check.status, "warn");
  assert.deepEqual(values(check), ["13px"]);
  assert.equal(check.offenders[0].selector, "span.odd");
  assert.equal(run(collection({ texts, tokens: { "--text-xs": "0.8125rem" } }), "typography.font-sizes").status, "pass");
  const headingSizes = [...Array(4)].map(() => text()).concat([text({ tag: "h1", level: 1, size: 32 }), text({ tag: "h2", level: 2, size: 24 })]);
  assert.equal(run(collection({ texts: headingSizes }), "typography.font-sizes").status, "pass");
  const close = [...Array(4)].map(() => text()).concat([text({ size: 16.4 })]);
  assert.equal(run(collection({ texts: close }), "typography.font-sizes").status, "pass");
  const scale = [12, 14, 16, 18, 20].flatMap((size) => [text({ size }), text({ size })]);
  const tooMany = run(collection({ texts: scale }), "typography.font-sizes", { maxFontSizes: 4 });
  assert.equal(tooMany.status, "warn");
  assert.equal(tooMany.values.tooMany, true);
});

test("typography.font-weights: weights 100 apart for one role, and too many weights", () => {
  const buttons = [...Array(3)].map(() => text({ tag: "button", weight: 500 })).concat([text({ tag: "button", weight: 600, selector: "button.save" })]);
  const mixed = run(collection({ texts: buttons }), "typography.font-weights");
  assert.equal(mixed.status, "warn");
  assert.deepEqual(mixed.offenders.map((o) => [o.selector, o.value, o.expected, o.role]), [["button.save", 600, 500, "button"]]);

  const distinctRoles = run(collection({ texts: [text({ tag: "h1", level: 1, weight: 700 }), text({ weight: 400 }), text({ weight: 400 })] }), "typography.font-weights");
  assert.equal(distinctRoles.status, "pass");

  const many = [...Array(4)].map(() => text()).concat(
    [...Array(3)].map(() => text({ tag: "h1", level: 1, weight: 700 })),
    [...Array(2)].map(() => text({ tag: "h2", level: 2, weight: 600 })),
    [text({ tag: "small", weight: 300, selector: "small" })],
  );
  const tooMany = run(collection({ texts: many }), "typography.font-weights");
  assert.deepEqual(values(tooMany), [300]);
});

test("typography.headings: one style per heading level", () => {
  const h2 = (size, selector) => text({ tag: "h2", level: 2, size, weight: 600, selector });
  const check = run(collection({ texts: [h2(24, "h2.a"), h2(24, "h2.b"), h2(20, "h2.c")] }), "typography.headings");
  assert.equal(check.status, "warn");
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value, o.expected]), [["h2.c", "20px 600 inter", "24px 600 inter"]]);
  assert.equal(run(collection({ texts: [h2(24, "a"), h2(24, "b"), text({ tag: "h3", level: 3, size: 20 })] }), "typography.headings").status, "pass");
});

test("typography.line-height: body text outside 1.3–2, 'normal', and far from the usual ratio", () => {
  const body = (lineHeight, selector) => text({ length: 120, lineHeight, selector });
  const check = run(collection({ texts: [body(24, "a"), body(24, "b"), body(24, "c"), body(18, "tight"), body(null, "normal"), body(31, "loose")] }), "typography.line-height");
  assert.equal(check.status, "warn");
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value]), [["tight", "1.13"], ["normal", "normal"], ["loose", "1.94"]]);
  assert.match(check.offenders[2].reason, /usual/);
  assert.equal(run(collection({ texts: [body(24, "a"), body(25, "b"), text({ length: 5, lineHeight: 16 })] }), "typography.line-height").status, "pass");
});

// ---------- alignment ----------

const flexRow = (alignItems = "normal", wrap = "nowrap") =>
  box({ selector: "div.row", display: "flex", rect: [0, 0, 300, 60], layout: { type: "flex", direction: "row", wrap, alignItems, gap: [0, 8] } });

test("alignment.edges: an item off the row's shared top edge", () => {
  const boxes = [flexRow(), box({ parent: 0, selector: "a", rect: [0, 10, 50, 20] }), box({ parent: 0, selector: "b", rect: [60, 10, 50, 20] }), box({ parent: 0, selector: "c", rect: [120, 13, 50, 20] })];
  const check = run(collection({ boxes }), "alignment.edges");
  assert.equal(check.status, "warn");
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value, o.expected, o.deviation]), [["c", "top 13px", "top 10px", 3]]);
  assert.equal(suggestedSeverity(check), "low");

  boxes[3] = { ...boxes[3], alignSelf: "flex-end" };
  assert.equal(run(collection({ boxes }), "alignment.edges").status, "pass");
});

test("alignment.edges: different heights centred, or sharing a baseline, are aligned", () => {
  const centred = [flexRow("center"), box({ parent: 0, rect: [0, 10, 50, 30] }), box({ parent: 0, rect: [60, 15, 50, 20] }), box({ parent: 0, rect: [120, 5, 50, 40] })];
  assert.equal(run(collection({ boxes: centred }), "alignment.edges").status, "pass");
  const baseline = [
    flexRow("baseline"),
    box({ parent: 0, rect: [0, 10, 50, 30], baseline: 34 }),
    box({ parent: 0, rect: [60, 14, 50, 24], baseline: 34 }),
    box({ parent: 0, rect: [120, 18, 50, 20], baseline: 34 }),
  ];
  assert.equal(run(collection({ boxes: baseline }), "alignment.edges").status, "pass");
  const absolute = [flexRow(), box({ parent: 0, rect: [0, 10, 50, 20] }), box({ parent: 0, rect: [60, 10, 50, 20] }), box({ parent: 0, rect: [120, 30, 50, 20], position: "absolute" })];
  assert.equal(run(collection({ boxes: absolute }), "alignment.edges").status, "pass");
});

test("alignment.edges: grid rows and columns, and no flag without a majority", () => {
  const grid = box({ selector: "div.grid", display: "grid", rect: [0, 0, 330, 110], layout: { type: "grid", direction: "grid", wrap: "wrap", alignItems: "normal", gap: [10, 10] } });
  const cell = (x, y, selector) => box({ parent: 0, selector, rect: [x, y, 100, 50] });
  const boxes = [grid, cell(0, 0, "a"), cell(110, 0, "b"), cell(220, 0, "c"), cell(0, 60, "d"), cell(110, 63, "e"), cell(220, 60, "f")];
  const check = run(collection({ boxes }), "alignment.edges");
  assert.deepEqual(values(check, "selector"), ["e"]);
  const noMajority = [flexRow(), box({ parent: 0, rect: [0, 0, 50, 20] }), box({ parent: 0, rect: [60, 10, 50, 25] }), box({ parent: 0, rect: [120, 30, 50, 22] })];
  assert.equal(run(collection({ boxes: noMajority }), "alignment.edges").status, "pass");
});

test("alignment.repeated-sizes: widths in a column, heights in a row", () => {
  const list = box({ selector: "ul", tag: "ul" });
  const item = (y, w, selector) => box({ parent: 0, tag: "li", key: "li.item", selector, rect: [0, y, w, 30] });
  const column = run(collection({ boxes: [list, item(0, 200, "a"), item(40, 200, "b"), item(80, 180, "c")] }), "alignment.repeated-sizes");
  assert.equal(column.status, "warn");
  assert.deepEqual(column.offenders.map((o) => [o.selector, o.value, o.expected]), [["c", "180px width", "200px"]]);
  assert.equal(suggestedSeverity(column), "medium");
  const chip = (x, w, h) => box({ parent: 0, key: "span.chip", tag: "span", display: "inline-block", rect: [x, 0, w, h] });
  assert.equal(run(collection({ boxes: [list, chip(0, 40, 24), chip(50, 70, 24), chip(130, 55, 24)] }), "alignment.repeated-sizes").status, "pass");
  assert.equal(run(collection({ boxes: [list, chip(0, 40, 24), chip(50, 70, 24), chip(130, 55, 30)] }), "alignment.repeated-sizes").status, "warn");
});

test("alignment.text-align: stacked text blocks in one container disagree", () => {
  const boxes = [box({ selector: "section" }), box({ parent: 0, selector: "h2" }), box({ parent: 0, selector: "p.a" }), box({ parent: 0, selector: "p.b" })];
  const texts = [text({ box: 1, selector: "h2", align: "center" }), text({ box: 2, selector: "p.a", align: "start" }), text({ box: 3, selector: "p.b", align: "left" })];
  const check = run(collection({ boxes, texts }), "alignment.text-align");
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value, o.expected]), [["h2", "center", "left"]]);
  const row = [{ ...boxes[0], layout: { type: "flex", direction: "row", wrap: "nowrap", alignItems: "normal", gap: [0, 0] } }, ...boxes.slice(1)];
  assert.equal(run(collection({ boxes: row, texts }), "alignment.text-align").status, "pass");
});

// ---------- spacing ----------

test("spacing.scale: infers 8px from the values and flags values off the scale", () => {
  const boxes = [
    box({ selector: "a", padding: [8, 16, 8, 16] }),
    box({ selector: "b", margin: [24, null, 24, null] }),
    box({ selector: "c", padding: [16, 16, 16, 16] }),
    box({ selector: "d", layout: { type: "flex", direction: "row", wrap: "nowrap", alignItems: "normal", gap: [8, 8] } }),
    box({ selector: "e", padding: [10, 0, 10, 0], margin: [1, 1, 1, 1] }),
    box({ selector: "f", margin: [15, 0, 0, 0] }),
  ];
  const check = run(collection({ boxes }), "spacing.scale");
  assert.equal(check.values.base.unit, 8);
  assert.equal(check.status, "warn");
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value, o.expected, o.uses]), [["e", "10px", "8px", 2]]);
  assert.deepEqual(check.offenders[0].properties, ["padding-top", "padding-bottom"]);

  const tokenised = run(collection({ boxes, tokens: { "--gap-odd": "10px", "--space-a": "8px", "--space-b": "16px" } }), "spacing.scale");
  assert.equal(tokenised.status, "pass");
  const fromToken = run(collection({ boxes, tokens: { "--spacing": "0.25rem" } }), "spacing.scale");
  assert.equal(fromToken.values.base.source, "token");
  assert.deepEqual(values(fromToken), ["10px"]);

  const none = run(collection({ boxes: [5, 7, 9, 11, 13].map((v) => box({ padding: [v, 0, 0, 0] })) }), "spacing.scale");
  assert.equal(none.status, "warn");
  assert.equal(none.values.base.unit, null);
  assert.equal(none.offenders.length, 0);
  assert.equal(run(collection({ boxes: [box()] }), "spacing.scale").status, "pass");
});

test("spacing.repeated-gaps: uneven gaps between repeated items", () => {
  const parent = box({ selector: "nav" });
  const item = (x, selector) => box({ parent: 0, key: "a.tab", tag: "a", selector, rect: [x, 0, 50, 30] });
  const check = run(collection({ boxes: [parent, item(0, "1"), item(58, "2"), item(116, "3"), item(170, "4")] }), "spacing.repeated-gaps");
  assert.equal(check.status, "warn");
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value, o.expected]), [["4", "4px gap before", "8px"]]);
  assert.equal(run(collection({ boxes: [parent, item(0), item(58), item(116), item(174)] }), "spacing.repeated-gaps").status, "pass");
});

// ---------- colour ----------

test("colour.contrast: AA thresholds for normal and large text, opacity, exemptions and unknowns", () => {
  const check = (t) => run(collection({ texts: [t] }), "colour.contrast");
  assert.equal(check(text({ color: "rgb(118, 118, 118)" })).status, "pass");
  const fail = check(text({ color: "rgb(119, 119, 119)", length: 120 }));
  assert.equal(fail.status, "fail");
  assert.equal(fail.offenders[0].value, "4.48:1");
  assert.equal(fail.offenders[0].expected, "4.5:1");
  assert.equal(fail.offenders[0].body, true);
  assert.equal(suggestedSeverity(fail), "high");
  const label = check(text({ tag: "span", color: "rgb(119, 119, 119)", length: 5 }));
  assert.equal(suggestedSeverity(label), "medium");
  assert.equal(check(text({ color: "#949494", size: 24 })).status, "pass");
  assert.equal(check(text({ color: "#949494", size: 19, weight: 700 })).status, "pass");
  assert.equal(check(text({ color: "#949494", size: 19, weight: 400 })).status, "fail");
  const faded = check(text({ color: "rgb(0, 0, 0)", opacity: 0.5 }));
  assert.equal(faded.status, "fail");
  assert.equal(faded.offenders[0].foreground, "#808080");
  assert.equal(check(text({ color: "rgba(0, 0, 0, 0.5)" })).offenders[0].ratio, faded.offenders[0].ratio);
  assert.equal(check(text({ color: "rgb(200, 200, 200)", disabled: true })).status, "pass");
  const dark = check(text({ color: "rgb(230, 230, 230)", background: { layers: ["rgb(20, 20, 20)", "rgb(255, 255, 255)"], unknown: null } }));
  assert.equal(dark.status, "pass");
  const gradient = check(text({ background: { layers: [], unknown: "gradient" } }));
  assert.equal(gradient.status, "warn");
  assert.equal(gradient.offenders[0].reason, "background: gradient");
  assert.equal(suggestedSeverity(gradient), "low");
});

test("colour.palette: colours outside the tokens, or near-duplicates without tokens", () => {
  const tokens = { "--color-primary": "#3366ff", "--color-text": "#111111" };
  const texts = [text({ color: "rgb(17, 17, 17)" }), text({ color: "rgb(255, 0, 0)", selector: "span.err" }), text({ color: "rgb(255, 255, 255)" })];
  const boxes = [box({ bg: "rgb(51, 102, 255)" }), box({ bg: "rgb(52, 103, 254)" })];
  const check = run(collection({ tokens, texts, boxes }), "colour.palette");
  assert.equal(check.status, "warn");
  assert.deepEqual(values(check), ["#ff0000"]);
  assert.equal(check.offenders[0].nearestToken.startsWith("--color-"), true);

  const near = run(collection({ texts: [...Array(5)].map(() => text({ color: "rgb(51, 51, 51)" })).concat([text({ color: "rgb(52, 52, 52)", selector: "p.odd" }), text({ color: "rgb(255, 0, 0)" })]) }), "colour.palette");
  assert.deepEqual(near.offenders.map((o) => [o.selector, o.value, o.expected]), [["p.odd", "#343434", "#333333"]]);
});

// ---------- layout ----------

test("layout.page-scroll and layout.outside-viewport", () => {
  const doc = { ...collection().document, scrollWidth: 420, clientWidth: 375 };
  const boxes = [box({ selector: "div.wide", rect: [0, 0, 420, 10] }), box({ parent: 0, selector: "div.inner", rect: [0, 0, 410, 10] }), box({ selector: "div.ok", rect: [0, 20, 375, 10] })];
  const data = collection({ viewport: { width: 375, height: 812, dpr: 2 }, document: doc, boxes });
  const scroll = run(data, "layout.page-scroll");
  assert.equal(scroll.status, "fail");
  assert.deepEqual(scroll.offenders.map((o) => [o.selector, o.value]), [["div.wide", "45px beyond"]]);
  assert.equal(suggestedSeverity(scroll), "high");
  assert.equal(run(data, "layout.outside-viewport").status, "pass");

  const cutOff = collection({ viewport: { width: 375, height: 812, dpr: 2 }, document: { ...doc, overflowX: "hidden" }, boxes });
  assert.equal(run(cutOff, "layout.page-scroll").status, "pass");
  const outside = run(cutOff, "layout.outside-viewport");
  assert.equal(outside.status, "warn");
  assert.deepEqual(values(outside, "selector"), ["div.wide"]);

  const carousel = [box({ selector: "div.track", rect: [0, 0, 375, 100], overflow: ["auto", "hidden"] }), box({ parent: 0, rect: [300, 0, 200, 100] })];
  assert.equal(run(collection({ viewport: { width: 375, height: 812, dpr: 2 }, document: { ...doc, scrollWidth: 375 }, boxes: carousel }), "layout.outside-viewport").status, "pass");
});

test("layout.text-overflow: spilling fails, clipping warns, ellipsis passes", () => {
  assert.equal(run(collection({ texts: [text({ overflow: "overflow" })] }), "layout.text-overflow").status, "fail");
  assert.equal(run(collection({ texts: [text({ overflow: "clipped" })] }), "layout.text-overflow").status, "warn");
  const ellipsis = run(collection({ texts: [text({ overflow: "ellipsis" }), text({ overflow: "clamped" })] }), "layout.text-overflow");
  assert.equal(ellipsis.status, "pass");
  assert.equal(ellipsis.values.truncated, 2);
});

test("layout.interactive-overlap: overlapping targets, nested and touching ones aside", () => {
  const overlap = run(collection({ interactive: [target({ selector: "a" }), target({ selector: "b", rect: [30, 0, 40, 40] })] }), "layout.interactive-overlap");
  assert.equal(overlap.status, "fail");
  assert.deepEqual(overlap.offenders.map((o) => [o.selector, o.other, o.share]), [["a", "b", 0.25]]);
  assert.equal(suggestedSeverity(overlap), "high");
  const slight = run(collection({ interactive: [target(), target({ rect: [38, 0, 40, 40] })] }), "layout.interactive-overlap");
  assert.equal(suggestedSeverity(slight), "medium");
  assert.equal(run(collection({ interactive: [target({ rect: [0, 0, 200, 100] }), target({ parent: 0 })] }), "layout.interactive-overlap").status, "pass");
  assert.equal(run(collection({ interactive: [target(), target({ rect: [40, 0, 40, 40] })] }), "layout.interactive-overlap").status, "pass");
  assert.equal(run(collection({ interactive: [target(), target({ hiddenVisually: true })] }), "layout.interactive-overlap").status, "pass");
});

// ---------- accessibility ----------

test("a11y.document: lang and title", () => {
  assert.equal(run(collection(), "a11y.document").status, "pass");
  const missing = run(collection({ document: { ...collection().document, lang: "", title: "" } }), "a11y.document");
  assert.equal(missing.status, "fail");
  assert.equal(missing.offenders.length, 2);
});

test("a11y.images-alt: missing alt fails, empty alt and named images pass", () => {
  const img = (over) => ({ selector: "img", tag: "img", role: "", alt: "Logo", decorative: false, named: false, rect: [0, 0, 10, 10], ...over });
  assert.equal(run(collection({ images: [img(), img({ alt: "", decorative: true }), img({ tag: "svg", role: "img", alt: null, named: true })] }), "a11y.images-alt").status, "pass");
  const check = run(collection({ images: [img({ alt: null, selector: "img.hero" }), img({ tag: "svg", role: "img", alt: null, selector: "svg.icon" })] }), "a11y.images-alt");
  assert.equal(check.status, "fail");
  assert.deepEqual(values(check, "selector"), ["img.hero", "svg.icon"]);
});

test("a11y.form-labels: unlabelled fails, placeholder-only warns", () => {
  const control = (over) => ({ selector: "input", tag: "input", role: "", type: "text", label: "Email", labelSource: "label", ...over });
  assert.equal(run(collection({ controls: [control()] }), "a11y.form-labels").status, "pass");
  const placeholder = run(collection({ controls: [control({ label: "Search", labelSource: "placeholder" })] }), "a11y.form-labels");
  assert.equal(placeholder.status, "warn");
  assert.equal(suggestedSeverity(placeholder), "low");
  const missing = run(collection({ controls: [control({ label: "", labelSource: null })] }), "a11y.form-labels");
  assert.equal(missing.status, "fail");
  assert.equal(suggestedSeverity(missing), "high");
});

test("a11y.accessible-names: buttons and links need a name; form controls are left to form-labels", () => {
  const check = run(
    collection({ interactive: [target({ name: "", selector: "button.icon" }), target({ tag: "a", name: "Docs" }), target({ tag: "div", role: "button", name: "", selector: "div.fake" }), target({ tag: "input", type: "text", name: "" })] }),
    "a11y.accessible-names",
  );
  assert.equal(check.status, "fail");
  assert.deepEqual(values(check, "selector"), ["button.icon", "div.fake"]);
  assert.equal(suggestedSeverity(check), "high");
});

test("a11y.heading-order: skipped levels and a missing h1", () => {
  const h = (level, selector = `h${level}`) => ({ level, selector, text: "x", hiddenVisually: false });
  assert.equal(run(collection({ headings: [h(1), h(2), h(3), h(2)] }), "a11y.heading-order").status, "pass");
  const skipped = run(collection({ headings: [h(1), h(3)] }), "a11y.heading-order");
  assert.deepEqual(values(skipped), ["h3 after h1"]);
  const noH1 = run(collection({ headings: [h(2), h(3)] }), "a11y.heading-order");
  assert.deepEqual(values(noH1), ["no h1 (first heading h2)"]);
  assert.equal(run(collection({ scope: "app-card", headings: [h(2), h(3)] }), "a11y.heading-order").status, "pass");
});

test("a11y.target-size: 24×24 minimum with the WCAG 2.2 spacing and inline exceptions", () => {
  const small = (x, y, selector) => target({ selector, rect: [x, y, 20, 20] });
  const alone = run(collection({ interactive: [small(100, 100, "a")] }), "a11y.target-size");
  assert.equal(alone.status, "pass");
  assert.match(alone.measured, /1 under 24×24px, 1 of them pass by spacing/);
  const crowded = run(collection({ interactive: [small(100, 100, "a"), small(122, 100, "b")] }), "a11y.target-size");
  assert.equal(crowded.status, "fail");
  assert.deepEqual(crowded.offenders.map((o) => [o.selector, o.value, o.tooCloseTo]), [["a", "20×20px", "b"], ["b", "20×20px", "a"]]);
  assert.equal(run(collection({ interactive: [small(100, 100, "a"), target({ rect: [125, 100, 40, 40] })] }), "a11y.target-size").status, "pass");
  assert.equal(run(collection({ interactive: [small(100, 100, "a"), target({ rect: [120, 100, 40, 40] })] }), "a11y.target-size").status, "fail");
  assert.equal(run(collection({ interactive: [target({ rect: [0, 0, 30, 10], inline: true }), target({ rect: [0, 12, 30, 10], inline: true })] }), "a11y.target-size").status, "pass");
  assert.equal(run(collection({ interactive: [target({ rect: [0, 0, 24, 24] }), target({ rect: [24, 0, 24, 24] })] }), "a11y.target-size").status, "pass");
});

test("a11y.tabindex: positive tabindex warns", () => {
  assert.equal(run(collection({ interactive: [target({ tabindex: 0 }), target({ tabindex: -1 })] }), "a11y.tabindex").status, "pass");
  assert.deepEqual(values(run(collection({ interactive: [target({ tabindex: 3 })] }), "a11y.tabindex")), ["tabindex=3"]);
});

// ---------- components ----------

test("components.border-radius: one-off radii, pills left out, too many radii", () => {
  const r = (v, selector = "div", rect = [0, 0, 100, 60]) => box({ selector, rect, radius: [v, v, v, v] });
  const boxes = [r(8), r(8), r(8), r(4), r(4), r(6, "div.odd"), r(16, "button.pill", [0, 0, 100, 32])];
  const check = run(collection({ boxes }), "components.border-radius");
  assert.equal(check.status, "warn");
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value]), [["div.odd", "6px"]]);
  assert.equal(check.values.pills, 1);
  assert.equal(run(collection({ boxes, tokens: { "--radius-md": "6px" } }), "components.border-radius").status, "pass");
  const many = run(collection({ boxes: [2, 4, 6, 8, 10].flatMap((v) => [r(v), r(v)]) }), "components.border-radius");
  assert.equal(many.status, "warn");
  assert.equal(many.offenders.length, 0);
  assert.equal(many.values.tooMany, true);
});

test("components.box-shadow: one-off shadows unless they are tokens", () => {
  const card = "rgba(0, 0, 0, 0.1) 0px 1px 3px 0px";
  const odd = "rgba(0, 0, 0, 0.2) 0px 4px 8px 0px";
  const boxes = [box({ shadow: card }), box({ shadow: card }), box({ shadow: card }), box({ shadow: odd, selector: "div.odd" })];
  const check = run(collection({ boxes }), "components.box-shadow");
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value]), [["div.odd", "0 4 8 0 #00000033"]]);
  assert.equal(run(collection({ boxes, tokens: { "--shadow-card": "0 4px 8px 0 rgb(0 0 0 / 0.2)" } }), "components.box-shadow").status, "pass");
});

// ---------- the whole analysis ----------

test("analyseVisual on one viewport: every check, ids and areas from CHECKS, a summary", () => {
  const result = analyseVisual(collection({ texts: [text()] }));
  const ids = result.checks.map((c) => c.id);
  assert.deepEqual(ids, Object.keys(CHECKS).filter((id) => id !== "responsive.viewport-specific" && !id.startsWith("states.")));
  for (const c of result.checks) {
    assert.equal(c.area, CHECKS[c.id].area);
    assert.ok(["pass", "warn", "fail"].includes(c.status));
    assert.equal(typeof c.measured, "string");
    assert.equal(typeof c.expected, "string");
    assert.ok(Array.isArray(c.offenders));
  }
  assert.equal(result.summary.checks, ids.length);
  assert.equal(result.summary.pass + result.summary.warn + result.summary.fail, ids.length);
  assert.deepEqual(result.summary.viewports, [{ width: 1280, height: 800 }]);
});

test("analyseVisual across viewports: worst status, offenders tagged, onlyAt and responsive.viewport-specific", () => {
  const mobile = collection({
    viewport: { width: 375, height: 812, dpr: 2 },
    document: { ...collection().document, scrollWidth: 420, clientWidth: 375 },
    boxes: [box({ selector: "table.data", rect: [0, 0, 420, 100] })],
  });
  const tablet = collection({ viewport: { width: 768, height: 1024, dpr: 2 }, document: { ...collection().document, scrollWidth: 768, clientWidth: 768 } });
  const desktop = collection();
  const result = analyseVisual([desktop, mobile, tablet]);
  assert.deepEqual(result.summary.viewports.map((v) => v.width), [375, 768, 1280]);
  const scroll = result.checks.find((c) => c.id === "layout.page-scroll");
  assert.equal(scroll.status, "fail");
  assert.deepEqual(scroll.onlyAt, [375]);
  assert.deepEqual(scroll.viewports.map((v) => [v.width, v.status]), [[375, "fail"], [768, "pass"], [1280, "pass"]]);
  assert.deepEqual(scroll.offenders.map((o) => [o.selector, o.viewports]), [["table.data", [375]]]);
  assert.match(scroll.measured, /^375px: page 420px wide/);
  assert.equal(scroll.severity, "high");
  const responsive = result.checks.find((c) => c.id === "responsive.viewport-specific");
  assert.equal(responsive.status, "warn");
  assert.deepEqual(responsive.offenders.map((o) => [o.check, o.failingAt, o.passingAt]), [["layout.page-scroll", [375], [768, 1280]]]);
  assert.equal(suggestedSeverity(responsive), null);
  const lowContrast = { texts: [text({ selector: "p.faint", color: "rgb(153, 153, 153)" })] };
  const same = analyseVisual([collection(lowContrast), collection({ ...lowContrast, viewport: { width: 768, height: 1024, dpr: 1 } })]);
  assert.equal(same.checks.find((c) => c.id === "responsive.viewport-specific").status, "pass");
  const contrast = same.checks.find((c) => c.id === "colour.contrast");
  assert.deepEqual(contrast.offenders.map((o) => [o.selector, o.viewports]), [["p.faint", [768, 1280]]]);
  assert.equal(contrast.offenderCount, 1);
  assert.equal(contrast.onlyAt, undefined);
});

test("analyseVisual caps offenders but counts them all, and reports collector caps", () => {
  const texts = [...Array(5)].map((_, i) => text({ selector: `p.${i}`, overflow: "overflow" }));
  const check = run(collection({ texts }), "layout.text-overflow", { maxOffenders: 2 });
  assert.equal(check.offenders.length, 2);
  assert.equal(check.offenderCount, 5);
  const result = analyseVisual(collection({ truncated: { boxes: 12 } }));
  assert.deepEqual(result.summary.truncated, [{ viewport: 1280, lists: { boxes: 12 } }]);
  assert.match(formatReport(result), /Collection capped at 1280px: boxes \(12 left out\)/);
});

test("analyseVisual accepts JSON text and rejects anything that isn't a collection", () => {
  assert.equal(analyseVisual(JSON.stringify(collection())).summary.checks, 28);
  assert.throws(() => analyseVisual({}), /not a visual-audit collection/);
  assert.throws(() => analyseVisual({ ...collection(), version: 1 }), /collection version 1 is not 3/);
  assert.throws(() => analyseVisual([]), /no collections/);
});

test("suggestedSeverity: pass is null; the documented mapping otherwise", () => {
  const c = (id, status, values = {}) => ({ id, status, values });
  assert.equal(suggestedSeverity(c("colour.contrast", "pass")), null);
  assert.equal(suggestedSeverity(c("a11y.document", "fail")), "medium");
  assert.equal(suggestedSeverity(c("a11y.target-size", "fail")), "medium");
  assert.equal(suggestedSeverity(c("a11y.images-alt", "fail")), "medium");
  assert.equal(suggestedSeverity(c("a11y.heading-order", "warn")), "low");
  assert.equal(suggestedSeverity(c("a11y.tabindex", "warn")), "low");
  assert.equal(suggestedSeverity(c("layout.text-overflow", "fail")), "medium");
  assert.equal(suggestedSeverity(c("layout.text-overflow", "warn")), "low");
  assert.equal(suggestedSeverity(c("layout.outside-viewport", "warn")), "medium");
  assert.equal(suggestedSeverity(c("typography.headings", "warn")), "medium");
  assert.equal(suggestedSeverity(c("typography.font-families", "warn")), "medium");
  assert.equal(suggestedSeverity(c("typography.font-sizes", "warn")), "low");
  assert.equal(suggestedSeverity(c("spacing.scale", "warn")), "low");
  assert.equal(suggestedSeverity(c("spacing.repeated-gaps", "warn", { maxDeviation: 5 })), "medium");
  assert.equal(suggestedSeverity(c("components.box-shadow", "warn")), "low");
  assert.equal(suggestedSeverity({ id: "layout.page-scroll", status: "fail", viewports: [{ severity: "high" }, { severity: null }] }), "high");
});

test("formatReport writes markdown with failures first, escaped cells and passes listed", () => {
  const result = analyseVisual(
    collection({
      texts: [text({ selector: "p.a|b", color: "rgb(150, 150, 150)", length: 100 })],
      interactive: [target({ tabindex: 2 })],
    }),
  );
  const md = formatReport(result);
  assert.match(md, /^# Visual audit: http:\/\/localhost:4200\//);
  assert.match(md, /### FAIL colour\.contrast: Text contrast \(WCAG 2\.2 AA, 1\.4\.3\) \(suggested severity: high\)/);
  assert.match(md, /\| `p\.a\\\|b` \| 2\.96:1 \| 4\.5:1 \| 1280 \|/);
  assert.match(md, /\| Selector \| Value \| Expected \| Viewports \| Detail \|/);
  assert.ok(md.indexOf("FAIL colour.contrast") < md.indexOf("WARN a11y.tabindex"));
  assert.match(md, /## Passed\n\n- typography\.font-families: Font families\. 1 family: inter \(1\)/);
});

test("the CLI prints the report for collection files", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "visual-audit-"));
  try {
    const file = path.join(dir, "1280.json");
    writeFileSync(file, JSON.stringify(collection()));
    const cli = path.join(path.dirname(COLLECTOR_PATH), "visual-audit.mjs");
    const md = spawnSync(process.execPath, [cli, file], { encoding: "utf8" });
    assert.equal(md.status, 0, md.stderr);
    assert.match(md.stdout, /^# Visual audit/);
    const json = spawnSync(process.execPath, [cli, file, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(json.stdout).summary.checks, 28);
    const bad = spawnSync(process.execPath, [cli], { encoding: "utf8" });
    assert.equal(bad.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- the page collector against a fake DOM ----------

const INHERITED = new Set(["color", "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align", "visibility", "direction", "color-scheme"]);
const DEFAULT_STYLE = {
  display: "block",
  visibility: "visible",
  opacity: "1",
  "background-image": "none",
  "background-color": "rgba(0, 0, 0, 0)",
  color: "rgb(17, 17, 17)",
  "font-family": "Inter, sans-serif",
  "font-size": "16px",
  "font-weight": "400",
  "line-height": "24px",
  "letter-spacing": "normal",
  "text-align": "start",
  position: "static",
  "overflow-x": "visible",
  "overflow-y": "visible",
  "box-shadow": "none",
  "flex-direction": "row",
  "flex-wrap": "nowrap",
  "align-items": "normal",
  "row-gap": "normal",
  "column-gap": "normal",
  "align-self": "auto",
  clip: "auto",
  "clip-path": "none",
  "text-overflow": "clip",
  "-webkit-line-clamp": "none",
  "color-scheme": "normal",
  direction: "ltr",
};

class FakeText {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.parentNode = null;
  }
}

class FakeElement {
  constructor(tag, options = {}, kids = []) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = options.attrs || {};
    this.css = options.style || {};
    this.box = options.rect || [0, 0, 100, 20];
    this.scrollBox = options.scroll || null;
    Object.assign(this, options.props || {});
    this.childNodes = kids.map((k) => (typeof k === "string" ? new FakeText(k) : k));
    this.children = this.childNodes.filter((n) => n.nodeType === 1);
    this.parentElement = null;
    this.parentNode = null;
    for (const node of this.childNodes) {
      node.parentNode = this;
      if (node.nodeType === 1) node.parentElement = this;
    }
  }
  getAttribute(name) {
    return Object.hasOwn(this.attrs, name) ? String(this.attrs[name]) : null;
  }
  hasAttribute(name) {
    return Object.hasOwn(this.attrs, name);
  }
  get id() {
    return this.attrs.id || "";
  }
  get className() {
    return this.attrs.class || "";
  }
  get textContent() {
    return this.childNodes.map((n) => (n.nodeType === 3 ? n.nodeValue : n.textContent)).join("");
  }
  getBoundingClientRect() {
    const [x, y, width, height] = this.box;
    return { left: x, top: y, x, y, width, height, right: x + width, bottom: y + height };
  }
  get scrollWidth() {
    return this.scrollBox ? this.scrollBox[0] : Math.round(this.box[2]);
  }
  get clientWidth() {
    return this.scrollBox ? this.scrollBox[1] : Math.round(this.box[2]);
  }
  get scrollHeight() {
    return this.scrollBox ? this.scrollBox[2] : Math.round(this.box[3]);
  }
  get clientHeight() {
    return this.scrollBox ? this.scrollBox[3] : Math.round(this.box[3]);
  }
}

const el = (tag, options, ...kids) => new FakeElement(tag, options, kids);

function fakeStyle(element, rootCustom, enumerated) {
  const lookup = (name) => {
    for (let node = element; node; node = node.parentElement) {
      if (Object.hasOwn(node.css, name)) return node.css[name];
      if (!INHERITED.has(name)) break;
    }
    return DEFAULT_STYLE[name] ?? (/^(margin|padding)-|^border-.*-(width|radius)$/.test(name) ? "0px" : "");
  };
  const style = { getPropertyValue: (name) => (name.startsWith("--") ? rootCustom[name] ?? "" : lookup(name)) };
  const names = element.tagName === "HTML" ? enumerated : [];
  names.forEach((name, i) => {
    style[i] = name;
  });
  style.length = names.length;
  return style;
}

function fakePage(body, { title = "Fake page", lang = "en", width = 1280, height = 800, custom = {}, sheetTokens = {}, unloaded = [], extra = {} } = {}) {
  const html = el("html", { attrs: lang === null ? {} : { lang }, rect: [0, 0, width, height] }, body);
  const all = [];
  const walk = (node) => {
    all.push(node);
    node.children.forEach(walk);
  };
  walk(html);
  const rootCustom = { ...custom, ...sheetTokens };
  const document = {
    documentElement: html,
    body,
    title,
    scrollingElement: html,
    styleSheets: [
      { cssRules: [{ selectorText: ":root, :host", style: Object.assign(Object.keys(sheetTokens), {}) }] },
      {
        get cssRules() {
          throw new Error("cross-origin");
        },
      },
    ],
    fonts: { check: (font) => !unloaded.some((f) => font.includes(f)) },
    getElementById: (id) => all.find((n) => n.id === id) || null,
    createRange: () => {
      let node = null;
      return {
        selectNodeContents(n) {
          node = n;
        },
        getClientRects() {
          const [x, y, w] = node.parentNode.box;
          return [{ left: x, top: y, width: w, height: 20 }];
        },
      };
    },
  };
  Object.assign(document, extra);
  const window = { innerWidth: width, innerHeight: height, devicePixelRatio: 1, scrollX: 0, scrollY: 0, matchMedia: () => ({ matches: false }) };
  const location = { origin: "http://localhost:4200", pathname: "/home", hash: "" };
  const getComputedStyle = (element) => fakeStyle(element, rootCustom, Object.keys(custom));
  return { document, window, location, getComputedStyle };
}

// Evaluates the collector the way chrome-devtools-mcp 1.16.0 does: the source, trailing
// semicolon stripped, wrapped in parentheses, then called with the element arguments.
function runCollector(page, ...args) {
  const source = collectorSource().trimEnd().replace(/;$/, "");
  const factory = new Function("document", "window", "location", "getComputedStyle", `return (\n${source}\n);`);
  const collect = factory(page.document, page.window, page.location, page.getComputedStyle);
  return JSON.parse(JSON.stringify(collect(...args)));
}

function samplePage() {
  const header = el(
    "header",
    { attrs: { class: "app-header ng-star-inserted" }, style: { display: "flex", "align-items": "center", "row-gap": "8px", "column-gap": "8px", "background-color": "rgb(51, 102, 255)" }, rect: [0, 0, 1280, 64] },
    el("h1", { style: { "font-size": "32px", "font-weight": "700", color: "rgb(255, 255, 255)" }, rect: [16, 12, 200, 40] }, "Dashboard"),
    el("button", { attrs: { class: "icon-btn", "aria-label": "Menu" }, rect: [1240, 22, 20, 20], props: { tabIndex: 0 } }, el("svg", { attrs: { "aria-hidden": "true" }, rect: [1242, 24, 16, 16] })),
    el("a", { attrs: { href: "/docs" }, style: { display: "inline" }, rect: [1100, 22, 40, 20], props: { tabIndex: 0 } }, "Docs"),
  );
  const label = el("label", { attrs: { for: "email" }, rect: [16, 200, 60, 20] }, "Email");
  const input = el("input", { attrs: { id: "email", type: "email" }, rect: [16, 224, 300, 40], props: { tabIndex: 0, labels: [label], value: "" } });
  const main = el(
    "main",
    { style: { "padding-top": "24px", "padding-bottom": "24px", "padding-left": "16px", "padding-right": "16px" }, rect: [0, 64, 1280, 700] },
    el("p", { attrs: { class: "lead" }, rect: [16, 88, 600, 48] }, "A long paragraph of body text that wraps onto two lines here."),
    el("img", { attrs: { src: "/hero.png" }, rect: [16, 140, 200, 50] }),
    label,
    input,
    el("div", { style: { display: "none" } }, el("button", { props: { tabIndex: 0 } }, "Hidden")),
    el("div", { attrs: { "aria-hidden": "true" }, rect: [16, 280, 100, 20] }, el("span", { rect: [16, 280, 50, 20] }, "decor")),
    el("span", { attrs: { class: "sr-only" }, style: { position: "absolute", clip: "rect(0px, 0px, 0px, 0px)" }, rect: [0, 0, 1, 1] }, "Skip"),
    el("div", { style: { visibility: "hidden" }, rect: [16, 300, 300, 40] }, el("p", { style: { visibility: "visible" }, rect: [16, 300, 300, 20] }, "Shown child")),
    el("p", { style: { "overflow-x": "hidden", "text-overflow": "ellipsis" }, rect: [16, 330, 100, 20], scroll: [180, 100, 20, 20] }, "A title cut with an ellipsis"),
    el("p", { style: { "background-image": "linear-gradient(red, blue)" }, rect: [16, 360, 300, 20] }, "On a gradient"),
  );
  return { body: el("body", { style: { "background-color": "rgb(255, 255, 255)" }, rect: [0, 0, 1280, 800] }, header, main), main };
}

test("the collector file is one function expression that evaluate_script can run", () => {
  assert.equal(collectorSource(), readFileSync(COLLECTOR_PATH, "utf8"));
  const source = collectorSource().trimEnd().replace(/;$/, "");
  const fn = new Function(`return (\n${source}\n);`)();
  assert.equal(typeof fn, "function");
  assert.equal(fn.length, 1);
  assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|import\(|setTimeout|setInterval|Math\.random|Date\.now|performance\.now)\b/);
  assert.doesNotMatch(source, /\.(setAttribute|removeAttribute|appendChild|removeChild|insertBefore|focus|click)\(|\.innerHTML\s*=|\.style\.\w+\s*=/);
});

test("the collector returns the documented shape from a fake DOM", () => {
  const { body } = samplePage();
  const page = fakePage(body, { custom: { "--brand": "#3366ff" }, sheetTokens: { "--space-4": "1rem" }, unloaded: ["inter"] });
  const data = runCollector(page);
  assert.equal(data.kind, COLLECTION_KIND);
  assert.equal(data.version, COLLECTION_VERSION);
  assert.equal(data.url, "http://localhost:4200/home");
  assert.deepEqual(data.viewport, { width: 1280, height: 800, dpr: 1 });
  assert.equal(data.scope, null);
  assert.deepEqual(
    { lang: data.document.lang, title: data.document.title, rootFontSize: data.document.rootFontSize, scrollWidth: data.document.scrollWidth, clientWidth: data.document.clientWidth, overflowX: data.document.overflowX, canvasDark: data.document.canvasDark },
    { lang: "en", title: "Fake page", rootFontSize: 16, scrollWidth: 1280, clientWidth: 1280, overflowX: "visible", canvasDark: false },
  );
  assert.deepEqual(data.tokens, { "--brand": "#3366ff", "--space-4": "1rem" });
  assert.deepEqual(data.fonts, { inter: { uses: 7, available: false } });

  const textOf = (fragment) => data.texts.find((t) => t.selector.includes(fragment));
  assert.deepEqual(data.texts.map((t) => t.selector), [
    "header.app-header > h1",
    "header.app-header > a",
    "main > p.lead:nth-of-type(1)",
    "main > label",
    "main > div:nth-of-type(3) > p",
    "main > p:nth-of-type(2)",
    "main > p:nth-of-type(3)",
  ]);
  const h1 = textOf("h1");
  assert.deepEqual(
    { level: h1.level, size: h1.size, weight: h1.weight, family: h1.family, color: h1.color, background: h1.background, length: h1.length },
    { level: 1, size: 32, weight: 700, family: "inter", color: "rgb(255, 255, 255)", background: { layers: ["rgb(51, 102, 255)"], unknown: null }, length: 9 },
  );
  assert.deepEqual(textOf("lead").background, { layers: ["rgb(255, 255, 255)"], unknown: null });
  assert.equal(textOf("p:nth-of-type(2)").overflow, "ellipsis");
  assert.deepEqual(textOf("p:nth-of-type(3)").background, { layers: [], unknown: "gradient" });

  const header = data.boxes.find((b) => b.tag === "header");
  assert.deepEqual(header.layout, { type: "flex", direction: "row", wrap: "nowrap", alignItems: "center", gap: [8, 8] });
  assert.equal(header.key, "header.app-header");
  assert.equal(header.baseline, 28);
  const main = data.boxes.find((b) => b.tag === "main");
  assert.deepEqual(main.padding, [24, 16, 24, 16]);
  assert.equal(data.boxes.find((b) => b.tag === "h1").parent, data.boxes.indexOf(header));
  assert.ok(!data.boxes.some((b) => b.selector.includes("sr-only")));

  assert.deepEqual(
    data.interactive.map((t) => [t.selector, t.name, t.nameSource, t.focusable, t.rect[2], t.rect[3], Boolean(t.inline)]),
    [
      ["header.app-header > button.icon-btn", "Menu", "aria-label", true, 20, 20, false],
      ["header.app-header > a", "Docs", "content", true, 40, 20, false],
      ["#email", "Email", "label", true, 300, 40, false],
    ],
  );
  assert.deepEqual(data.controls, [{ selector: "#email", tag: "input", role: "", type: "email", label: "Email", labelSource: "label" }]);
  assert.deepEqual(data.images.map((i) => [i.selector, i.alt, i.decorative, i.named]), [["main > img", null, false, false]]);
  assert.deepEqual(data.headings, [{ level: 1, selector: "header.app-header > h1", text: "Dashboard", hiddenVisually: false }]);
  assert.deepEqual(data.truncated, {});
  assert.equal(data.counts.texts, data.texts.length);

  const result = analyseVisual(data);
  assert.equal(result.checks.length, 28);
  assert.equal(result.checks.find((c) => c.id === "a11y.images-alt").status, "fail");
  assert.equal(result.checks.find((c) => c.id === "colour.contrast").offenders.some((o) => o.reason === "background: gradient"), true);
});

test("the collector audits only the subtree of an element passed as the argument", () => {
  const { body, main } = samplePage();
  const data = runCollector(fakePage(body), main);
  assert.equal(data.scope, "main");
  assert.deepEqual(data.headings, []);
  assert.ok(data.boxes.every((b) => b.tag !== "header"));
  assert.equal(data.boxes[0].tag, "main");
  assert.deepEqual(data.texts.find((t) => t.selector.includes("lead")).background, { layers: ["rgb(255, 255, 255)"], unknown: null });
});

test("the collector reports missing lang and title, and names from aria-labelledby, alt and placeholder", () => {
  const body = el(
    "body",
    { rect: [0, 0, 800, 600] },
    el("span", { attrs: { id: "lbl" }, rect: [0, 0, 50, 20] }, "Search"),
    el("input", { attrs: { "aria-labelledby": "lbl" }, rect: [0, 30, 200, 30], props: { tabIndex: 0 } }),
    el("input", { attrs: { placeholder: "Name" }, rect: [0, 70, 200, 30], props: { tabIndex: 0 } }),
    el("a", { attrs: { href: "/" }, rect: [0, 110, 40, 40], props: { tabIndex: 0 } }, el("img", { attrs: { alt: "Home" }, rect: [0, 110, 40, 40] })),
    el("button", { rect: [0, 160, 40, 40], props: { tabIndex: 0 } }),
    el("div", { attrs: { tabindex: "3", role: "button" }, rect: [0, 210, 40, 40], props: { tabIndex: 3 } }, "Go"),
  );
  const data = runCollector(fakePage(body, { title: "", lang: null, width: 800, height: 600 }));
  assert.equal(data.document.lang, "");
  assert.equal(data.document.title, "");
  assert.deepEqual(data.interactive.map((t) => [t.tag, t.name, t.nameSource, t.tabindex]), [
    ["input", "Search", "aria-labelledby", null],
    ["input", "Name", "placeholder", null],
    ["a", "Home", "content", null],
    ["button", "", null, null],
    ["div", "Go", "content", 3],
  ]);
  const result = analyseVisual(data);
  const status = (id) => result.checks.find((c) => c.id === id).status;
  assert.equal(status("a11y.document"), "fail");
  assert.equal(status("a11y.accessible-names"), "fail");
  assert.equal(status("a11y.form-labels"), "warn");
  assert.equal(status("a11y.tabindex"), "warn");
});

test("the collector caps its lists and the nodes it visits", () => {
  const many = [...Array(2000)].map((_, i) => el("div", { attrs: { class: "row" }, rect: [0, i * 10, 100, 10] }, `Row ${i}`));
  const data = runCollector(fakePage(el("body", { rect: [0, 0, 1280, 20000] }, ...many)));
  assert.equal(data.boxes.length, 1500);
  assert.equal(data.truncated.boxes, 501);
  assert.equal(data.texts.length, 800);
  assert.equal(data.truncated.texts, 1200);
  assert.equal(data.counts.visited, 2001);
  assert.equal(data.boxes[1].selector, "div.row:nth-of-type(1)");

  const huge = [...Array(20005)].map(() => el("i", { rect: [0, 0, 0, 0] }));
  const capped = runCollector(fakePage(el("body", { rect: [0, 0, 1280, 800] }, ...huge)));
  assert.equal(capped.counts.visited, 20000);
  assert.equal(capped.truncated.nodes, 6);
});

// ---------- visibility ----------

test("visibility.occluded: a covered control fails (functional), covered text warns (visual), nothing covered passes", () => {
  const covered = (kind) => ({ selector: kind === "interactive" ? "button.save" : "p.note", kind, by: "div.overlay", rect: [0, 0, 10, 10] });
  const pass = run(collection({ occluded: [], occlusion: { probed: 4, outsideViewport: 2, notHitTestable: 1 } }), "visibility.occluded");
  assert.equal(pass.status, "pass");
  assert.match(pass.measured, /4 elements probed in the viewport; 0 interactive and 0 text covered; 2 outside the viewport not probed; 1 with pointer-events: none not probed/);
  const warn = run(collection({ occluded: [covered("text")] }), "visibility.occluded");
  assert.deepEqual([warn.status, warn.category, warn.severity], ["warn", "visual", "medium"]);
  const fail = run(collection({ occluded: [covered("text"), covered("interactive")] }), "visibility.occluded");
  assert.deepEqual([fail.status, fail.category, fail.severity], ["fail", "functional", "high"]);
  assert.deepEqual(fail.offenders.map((o) => [o.selector, o.value]), [["button.save", "covered by div.overlay"], ["p.note", "covered by div.overlay"]]);
  assert.equal(checkCategory("visibility.occluded", "warn"), "visual");
  assert.equal(checkCategory("visibility.occluded", "fail"), "functional");
  // Across widths the merged check takes the category of its worst status.
  const merged = analyseVisual([collection({ occluded: [covered("text")] }), collection({ viewport: { width: 375, height: 800, dpr: 2 }, occluded: [covered("interactive")] })]).checks.find((c) => c.id === "visibility.occluded");
  assert.deepEqual([merged.status, merged.category, merged.onlyAt], ["fail", "functional", undefined]);
});

test("visibility.clipped: cut off by more than 2 px or collapsed; controls fail, text warns", () => {
  const entry = (over) => ({ selector: "p", kind: "text", reason: "clipped", cut: [0, 0, 1, 0], visible: 0.95, by: "div.card", ...over });
  assert.equal(run(collection({ clipped: [entry()] }), "visibility.clipped").status, "pass", "1 px is within the tolerance");
  const warn = run(collection({ clipped: [entry({ cut: [0, 0, 12, 0], visible: 0.4 })] }), "visibility.clipped");
  assert.deepEqual([warn.status, warn.severity, warn.offenders[0].value], ["warn", "medium", "cut off by div.card (40% visible)"]);
  const fail = run(collection({ clipped: [entry({ selector: "button.more", kind: "interactive", reason: "collapsed", cut: null, visible: 0, by: "button.more" })] }), "visibility.clipped");
  assert.deepEqual([fail.status, fail.severity, fail.category, fail.offenders[0].value], ["fail", "high", "visual", "collapsed to no size inside its own overflow clip"]);
  assert.equal(run(collection({ clipped: [entry({ cut: [0, 0, 3, 0] })] }), "visibility.clipped", { clipTolerancePx: 4 }).status, "pass");
});

test("the collector finds covered, clipped and collapsed content, and leaves hidden content alone", () => {
  const overlay = el("div", { attrs: { class: "overlay" }, style: { position: "absolute", "background-color": "rgb(255, 255, 255)" }, rect: [0, 0, 300, 100] });
  const button = el("button", { attrs: { class: "save" }, rect: [10, 10, 80, 30], props: { tabIndex: 0 } }, "Save");
  const note = el("p", { attrs: { class: "note" }, rect: [10, 60, 100, 20] }, "Covered note");
  const free = el("p", { attrs: { class: "free" }, rect: [10, 300, 100, 20] }, "Free text");
  const clipped = el("button", { attrs: { class: "cut" }, rect: [0, 440, 80, 30], props: { tabIndex: 0 } }, "Cut");
  const escaped = el("span", { attrs: { class: "badge" }, style: { position: "absolute" }, rect: [0, 480, 40, 20] }, "9");
  const card = el("div", { attrs: { class: "card" }, style: { "overflow-x": "hidden", "overflow-y": "hidden" }, rect: [0, 400, 100, 50] }, clipped, escaped);
  const collapsed = el("button", { attrs: { class: "more" }, style: { "overflow-y": "hidden" }, rect: [0, 600, 80, 0], props: { tabIndex: 0 } }, "More");
  const srOnly = el("span", { attrs: { class: "sr" }, style: { position: "absolute", "overflow-x": "hidden", "overflow-y": "hidden" }, rect: [0, 0, 1, 1] }, "Skip");
  const hidden = el("p", { attrs: { "aria-hidden": "true" }, style: { "overflow-y": "hidden" }, rect: [0, 700, 80, 0] }, "Hidden");
  const body = el("body", { rect: [0, 0, 1280, 800] }, overlay, button, note, free, card, collapsed, srOnly, hidden);
  const inside = (x, y, r) => x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3];
  const pointAt = (x, y) => (inside(x, y, overlay.box) ? overlay : [button, note, free, clipped, escaped].find((n) => inside(x, y, n.box)) || body);
  const data = runCollector(fakePage(body, { extra: { elementFromPoint: pointAt } }));
  assert.deepEqual(data.occluded.map((o) => [o.selector, o.kind, o.by]), [
    ["button.save:nth-of-type(1)", "interactive", "div.overlay:nth-of-type(1)"],
    ["p.note:nth-of-type(1)", "text", "div.overlay:nth-of-type(1)"],
  ]);
  assert.deepEqual(data.clipped.map((c) => [c.selector, c.kind, c.reason, c.by]), [
    ["div.card:nth-of-type(2) > button.cut", "interactive", "clipped", "div.card:nth-of-type(2)"],
    ["button.more:nth-of-type(2)", "interactive", "collapsed", "button.more:nth-of-type(2)"],
  ]);
  assert.deepEqual(data.clipped[0].cut, [0, 0, 20, 0]);
  assert.equal(data.clipped[0].visible, 0.33);
  const result = analyseVisual(data);
  assert.equal(result.checks.find((c) => c.id === "visibility.occluded").status, "fail");
  assert.equal(result.checks.find((c) => c.id === "visibility.clipped").status, "fail");
});

// ---------- states: the analysis ----------

const BLACK = { layers: ["rgb(0, 0, 0)"], unknown: null };
const ink = (over = {}) => ({ selector: "button.save", kind: "text", color: "rgb(255, 255, 255)", size: 16, weight: 400, length: 4, background: BLACK, opacity: 1, ...over });
const outline = (color = "rgb(0, 0, 0)", style = "solid") => ({ part: "self", property: "outline", before: "none", after: { style, width: 2, color, offset: 2 } });
const stateEl = (over = {}) => ({
  order: 0,
  selector: "button.save",
  group: "button.save",
  tag: "button",
  role: "",
  rect: [0, 0, 80, 32],
  cursor: "pointer",
  transition: { property: "all", duration: 0 },
  animation: { name: "none", duration: 0 },
  ripple: false,
  rules: { hover: { self: 1, descendants: 0, properties: ["color"], layout: [] }, active: { self: 1, descendants: 0, properties: ["color"] }, focusVisible: { self: 0, descendants: 0, properties: [] } },
  reducedMotion: null,
  focus: { focused: true, focusVisible: true, changes: [outline()], parts: {}, layout: [], behind: WHITE_BG, own: BLACK, inks: [ink()] },
  predicted: { hover: null, active: null },
  ...over,
});
const states = (elements = [stateEl()], over = {}) => ({
  kind: STATES_KIND,
  version: 2,
  url: "http://localhost:4200/",
  viewport: { width: 1280, height: 800, dpr: 1 },
  canvasDark: false,
  primed: { selector: "a", focusVisible: true },
  prefersReducedMotion: false,
  sheets: { read: 1, rules: 3, unreadable: [] },
  groups: [],
  elements,
  counts: {},
  truncated: {},
  ...over,
});
const hoverStore = (entries, width = 1280) => ({ kind: HOVER_KIND, version: 2, url: "http://localhost:4200/", viewport: { width, height: 800, dpr: 1 }, canvasDark: false, entries, truncated: {} });
const hovered = (inks = [ink()], over = {}) => ({ order: 0, selector: "button.save", group: "button.save", tag: "button", hovered: true, disabled: false, drawn: true, visible: true, via: "element", shot: SHOT, inks, content: { text: true }, ...over });
const stateCheck = (input, id, options) => {
  const found = analyseVisual(input, options).checks.find((c) => c.id === id);
  assert.ok(found, `check ${id} exists`);
  return found;
};

// ---------- PNG fixtures: hover screenshots painted pixel by pixel ----------

// The element every pixel fixture is of: an 80x32 button at (100, 50), text in the middle
// (56x12 at (112, 60), so 12..68 x 10..22 in the screenshot).
const SHOT = { rect: [100, 50, 80, 32], dpr: 1, border: [0, 0, 0, 0], padding: [8, 12, 8, 12], radius: 4 };
const TEXT_RECT = [112, 60, 56, 12];
const textInk = (over = {}) => ink({ rect: TEXT_RECT, ...over });
const shotStore = (entries, pngs, width = 1280) => ({ ...hoverStore(entries, width), shots: Object.fromEntries(entries.map((e, i) => [e.order, pngs[i] ? { file: `S-1_hover-${width}.e${e.order}.png`, png: pngs[i] } : { file: `S-1_hover-${width}.e${e.order}.png`, missing: true }])) });
const button = (background, text) => canvas(80, 32, background).glyphs(12, 10, 68, 22, text);
// White text on black, hovered to stay that way: every states check passes.
const GOOD = () => button("#000000", "#ffffff").png();

test("the states checks all pass for a control with a visible focus ring, readable states, feedback and no motion", () => {
  const result = analyseVisual([collection(), states(), shotStore([hovered([textInk()])], [GOOD()])]);
  const own = result.checks.filter((c) => c.id.startsWith("states."));
  assert.deepEqual(own.map((c) => c.id).sort(), Object.keys(CHECKS).filter((id) => id.startsWith("states.")).sort());
  for (const c of own) assert.equal(c.status, "pass", `${c.id}: ${c.measured}`);
  assert.deepEqual(result.summary.states, [{ width: 1280, height: 800 }]);
  assert.deepEqual(result.summary.hover, [{ width: 1280, height: 800, entries: 1, shots: 1 }]);
  for (const id of ["states.focus-visible", "states.focus-contrast", "states.hover-contrast", "states.hover-pixels", "states.hover-contrast-predicted", "states.active-contrast-predicted"]) assert.equal(CHECKS[id].category, "accessibility");
  for (const id of ["states.hover", "states.active", "states.layout-shift", "states.reduced-motion"]) assert.equal(CHECKS[id].category, "visual");
});

test("states.hover-contrast: white text on a white background while hovered is a critical fail; below the threshold high; unknown and not hovered warn medium", () => {
  const white = hoverStore([hovered([ink({ background: WHITE_BG })])]);
  const check = stateCheck(white, "states.hover-contrast");
  assert.deepEqual([check.status, check.severity, check.category], ["fail", "critical", "accessibility"]);
  assert.deepEqual(check.offenders.map((o) => [o.selector, o.value, o.expected, o.foreground, o.background]), [["button.save", "1.00:1", "4.5:1", "#ffffff", "#ffffff"]]);
  assert.match(check.measured, /1 below the threshold \(1 below 1\.5:1, invisible\)/);
  assert.ok(UNDISMISSABLE_CRITICAL.includes("states.hover-contrast"));
  const grey = stateCheck(hoverStore([hovered([ink({ color: "rgb(150, 150, 150)", background: WHITE_BG })])]), "states.hover-contrast");
  assert.deepEqual([grey.status, grey.severity, grey.offenders[0].value], ["fail", "high", "2.96:1"]);
  const largeGrey = stateCheck(hoverStore([hovered([ink({ color: "rgb(150, 150, 150)", background: WHITE_BG, size: 24 })])]), "states.hover-contrast");
  assert.deepEqual([largeGrey.status, largeGrey.offenders[0].expected], ["fail", "3:1"]);
  const icon = stateCheck(hoverStore([hovered([ink({ kind: "icon", color: "rgb(140, 140, 140)", background: WHITE_BG })])]), "states.hover-contrast");
  assert.deepEqual([icon.status, icon.severity], ["pass", null], "an icon needs 3:1 (1.4.11), and #8c8c8c on white has 3.36:1");
  const transparent = stateCheck(hoverStore([hovered([ink({ color: "rgba(0, 0, 0, 0)" })])]), "states.hover-contrast");
  assert.deepEqual([transparent.status, transparent.severity], ["fail", "critical"], "transparent text is invisible");
  // An unknown background is left to the hover screenshot (states.hover-pixels decides it).
  const unknown = stateCheck(hoverStore([hovered([ink({ background: { layers: [], unknown: "gradient" } })])]), "states.hover-contrast");
  assert.deepEqual([unknown.status, unknown.severity, unknown.offenders[0].reason, unknown.offenders[0].value], ["warn", "low", "background: gradient", "the hover screenshot decides"]);
  const missed = stateCheck(hoverStore([hovered([], { hovered: false })]), "states.hover-contrast");
  assert.deepEqual([missed.status, missed.severity, missed.offenders[0].value], ["warn", "medium", "not hovered"]);
  assert.equal(stateCheck(hoverStore([hovered([ink({ background: WHITE_BG })], { disabled: true })]), "states.hover-contrast").status, "pass", "a disabled control is exempt");
  // Two hover stores of one width are one measurement; the later file wins for an element.
  const joined = analyseVisual([white, hoverStore([hovered()])]);
  assert.equal(joined.checks.find((c) => c.id === "states.hover-contrast").status, "pass");
  assert.equal(joined.checks.find((c) => c.id === "responsive.viewport-specific"), undefined);
});

// ---------- the hover screenshots ----------

test("decodePng reads the five filter types, RGB, RGBA, grey, grey and alpha, palette and 16-bit images, and refuses what it can't read", () => {
  const w = 7;
  const h = 6;
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) px.set([(i * 37) % 256, (i * 91) % 256, (i * 53) % 256, i % 3 === 0 ? 128 : 255], i * 4);
  const rgba = decodePng(encodePng(w, h, px, { colorType: 6 }));
  assert.deepEqual([rgba.width, rgba.height, Array.from(rgba.data)], [w, h, Array.from(px)], "RGBA, every filter type in turn");
  const rgb = decodePng(encodePng(w, h, px, { colorType: 2 }));
  assert.deepEqual(Array.from(rgb.data).filter((_, i) => i % 4 !== 3), Array.from(px).filter((_, i) => i % 4 !== 3));
  assert.ok(Array.from(rgb.data).every((v, i) => i % 4 !== 3 || v === 255), "RGB is opaque");
  for (const filter of [0, 1, 2, 3, 4]) assert.deepEqual(Array.from(decodePng(encodePng(w, h, px, { filters: [filter] })).data), Array.from(px), `filter ${filter} alone`);
  // Hand-built images of the other colour types: 2x2, filter None.
  const build = (colorType, depth, rows, extra = [], interlace = 0, filter = 0) => {
    const chunk = (type, data) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(body));
      return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0);
    ihdr.writeUInt32BE(2, 4);
    ihdr[8] = depth;
    ihdr[9] = colorType;
    ihdr[12] = interlace;
    const raw = Buffer.concat(rows.map((r) => Buffer.from([filter, ...r])));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), ...extra.map(([t, d]) => chunk(t, d)), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  };
  assert.deepEqual(Array.from(decodePng(build(0, 8, [[0, 255], [128, 64]])).data.subarray(0, 8)), [0, 0, 0, 255, 255, 255, 255, 255], "grey");
  assert.deepEqual(Array.from(decodePng(build(4, 8, [[10, 20, 30, 40], [0, 0, 0, 0]])).data.subarray(0, 8)), [10, 10, 10, 20, 30, 30, 30, 40], "grey and alpha");
  const palette = build(3, 8, [[0, 1], [1, 0]], [["PLTE", Buffer.from([255, 0, 0, 0, 0, 255])], ["tRNS", Buffer.from([255, 0])]]);
  assert.deepEqual(Array.from(decodePng(palette).data.subarray(0, 8)), [255, 0, 0, 255, 0, 0, 255, 0], "palette with transparency");
  assert.deepEqual(Array.from(decodePng(build(2, 16, [[255, 0, 0, 0, 128, 0, 1, 0, 2, 0, 3, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]])).data.subarray(0, 4)), [255, 0, 128, 255], "16-bit, high bytes kept");
  assert.deepEqual(pngSize(GOOD()), { width: 80, height: 32 });
  // Refused: never treated as measured.
  const good = GOOD();
  const corrupt = Buffer.from(good);
  corrupt[40] ^= 0xff;
  assert.throws(() => decodePng(corrupt), (e) => e instanceof PngError && /bad CRC|doesn't inflate/.test(e.message));
  assert.throws(() => decodePng(good.subarray(0, good.length - 20)), PngError);
  assert.throws(() => decodePng(Buffer.from("not a png at all")), /bad signature/);
  assert.throws(() => decodePng(build(0, 4, [[0], [0]])), /bit depth 4 with colour type 0 is not supported/);
  assert.throws(() => decodePng(build(0, 8, [[0, 0], [0, 0]], [], 1)), /interlaced PNGs are not supported/);
  assert.throws(() => decodePng(build(3, 8, [[0, 1], [1, 0]])), /palette image without PLTE/);
  assert.throws(() => decodePng(build(0, 8, [[0, 0], [0, 0]], [], 0, 7)), /unknown filter type 7 on row 0/);
});

test("states.hover-pixels: a button whose hover turns its text white on white is critical in the screenshot, and can't be dismissed", () => {
  const record = hovered([textInk({ background: WHITE_BG })]);
  const result = analyseVisual(shotStore([record], [button("#ffffff", "#ffffff").png()]));
  const pixels = result.checks.find((c) => c.id === "states.hover-pixels");
  assert.deepEqual([pixels.status, pixels.severity, pixels.category], ["fail", "critical", "accessibility"]);
  assert.deepEqual(pixels.offenders.map((o) => [o.selector, o.value, o.expected, o.reason, o.file]), [["button.save", "no visible text or icon", "4.5:1", "no-ink", "S-1_hover-1280.e0.png"]]);
  assert.match(pixels.measured, /1 invisible: no distinguishable ink/);
  assert.ok(UNDISMISSABLE_CRITICAL.includes("states.hover-pixels"));
  // The computed check agrees: two checks, each critical.
  assert.equal(result.checks.find((c) => c.id === "states.hover-contrast").severity, "critical");
  // Nearly white (#f0f0f0 on white, 1.14:1) is still ink, and below 1.5:1: critical too.
  const faint = stateCheck(shotStore([record], [button("#ffffff", "#f0f0f0").png()]), "states.hover-pixels");
  assert.deepEqual([faint.status, faint.severity, faint.offenders[0].value], ["fail", "critical", "1.14:1"]);
});

test("states.hover-pixels: a ::before fill sliding in on hover that leaves white text on white is critical by its pixels; the computed check leaves it to them", () => {
  // The DOM says white text on the blue button; a ::before fill (white) covers the blue.
  const sliding = hovered([textInk({ stack: [{ bg: "rgb(29, 78, 216)" }, { bg: "rgb(255, 255, 255)" }], paints: ["::before fill"] })]);
  const result = analyseVisual(shotStore([sliding], [button("#ffffff", "#ffffff").png()]));
  const computed = result.checks.find((c) => c.id === "states.hover-contrast");
  assert.deepEqual([computed.status, computed.severity, computed.offenders[0].value], ["warn", "low", "the hover screenshot decides"], "no false critical, no false pass: the pixels decide");
  assert.match(computed.offenders[0].reason, /paint the probe can't compose \(::before fill\)/);
  const pixels = result.checks.find((c) => c.id === "states.hover-pixels");
  assert.deepEqual([pixels.status, pixels.severity], ["fail", "critical"]);
  // The reverse: a dark fill behind white text, which the DOM alone would call white on white.
  const darkFill = hovered([textInk({ stack: [{ bg: "rgb(255, 255, 255)" }], paints: ["::before fill"] })]);
  const fine = analyseVisual(shotStore([darkFill], [button("#1d4ed8", "#ffffff").png()]));
  assert.equal(fine.checks.find((c) => c.id === "states.hover-contrast").severity, "low", "not critical: a layer the DOM chain doesn't hold");
  assert.equal(fine.checks.find((c) => c.id === "states.hover-pixels").status, "pass");
});

test("opacity: a black button with white text at opacity 0.5 over a white page is 3.95:1, not 5.28:1, and fails", () => {
  // The state probe's stack: the button's black background and its 0.5 opacity, then the page.
  const half = textInk({ stack: [{ bg: "rgb(0, 0, 0)", opacity: 0.5 }, { bg: "rgb(255, 255, 255)" }] });
  const c = inkContrast(half);
  assert.deepEqual([c.ratio.toFixed(2), c.required, c.foreground, c.background], ["3.95", 4.5, "#ffffff", "#808080"]);
  const computed = stateCheck(hoverStore([hovered([half])]), "states.hover-contrast");
  assert.deepEqual([computed.status, computed.severity, computed.offenders[0].value], ["fail", "high", "3.95:1"]);
  // The screenshot: the group's opacity blends background and text with the page alike.
  const pixels = stateCheck(shotStore([hovered([half])], [button("#808080", "#ffffff").png()]), "states.hover-pixels");
  assert.deepEqual([pixels.status, pixels.severity, pixels.offenders[0].value, pixels.offenders[0].expected], ["fail", "high", "3.95:1", "4.5:1"]);
  // Opacity on the text alone fades only the text: white at 0.5 over black, #808080 on black.
  const textOnly = inkContrast(textInk({ stack: [{ opacity: 0.5 }, { bg: "rgb(0, 0, 0)" }, { bg: "rgb(255, 255, 255)" }] }));
  assert.deepEqual([textOnly.ratio.toFixed(2), textOnly.foreground, textOnly.background], ["5.32", "#808080", "#000000"]);
  // A gradient under translucent paint is unknown; under an opaque background it is hidden.
  assert.equal(inkContrast(textInk({ stack: [{ bg: "rgba(0, 0, 0, 0.5)" }, { image: "gradient" }] })).unknown, "background: gradient");
  assert.equal(inkContrast(textInk({ stack: [{ bg: "rgb(0, 0, 0)" }, { image: "gradient" }] })).ratio, 21);
});

test("states.hover-pixels: an icon-font button (a ::before glyph, no DOM text) whose hover makes the icon invisible is critical; zero DOM inks with visible content fail high", () => {
  const icon = { selector: "button.icon > i.fa", kind: "icon", pseudo: "before", color: "rgb(255, 255, 255)", size: 16, weight: 400, length: 1, text: "\uf1f8", stack: [{ bg: "rgb(255, 255, 255)" }], paints: [], rect: [132, 58, 16, 16] };
  const record = hovered([icon], { content: { icon: true, pseudo: true } });
  const whiteIcon = canvas(80, 32, "#ffffff").glyphs(32, 8, 48, 24, "#ffffff").png();
  const pixels = stateCheck(shotStore([record], [whiteIcon]), "states.hover-pixels");
  assert.deepEqual([pixels.status, pixels.severity, pixels.offenders[0].expected], ["fail", "critical", "3:1"], "an icon needs 3:1 (1.4.11)");
  const visible = stateCheck(shotStore([record], [canvas(80, 32, "#ffffff").glyphs(32, 8, 48, 24, "#333333").png()]), "states.hover-pixels");
  assert.equal(visible.status, "pass");
  // A control whose content the DOM gives no colour for (an image icon, CSS content) used to pass.
  const imageOnly = hovered([], { content: { image: true } });
  const computed = stateCheck(hoverStore([imageOnly]), "states.hover-contrast");
  assert.deepEqual([computed.status, computed.severity, computed.offenders[0].value], ["fail", "high", "no measurable text or icon colour"]);
  const blank = stateCheck(shotStore([imageOnly], [canvas(80, 32, "#ffffff").png()]), "states.hover-pixels");
  assert.deepEqual([blank.status, blank.severity], ["fail", "critical"], "the content box shows nothing");
  // An empty input without a placeholder shows nothing to measure: no requirement.
  const empty = stateCheck(shotStore([hovered([], { content: { text: false } })], [canvas(80, 32, "#ffffff").png()]), "states.hover-pixels");
  assert.equal(empty.status, "pass");
});

test("states.hover-pixels: readable text on a gradient passes; text that vanishes over the light end of a gradient fails at its worst spot", () => {
  const onGradient = hovered([textInk({ stack: [{ image: "gradient" }] })]);
  const dark = canvas(80, 32).gradient(0, 0, 80, 32, "#1e3a8a", "#312e81").glyphs(12, 10, 68, 22, "#ffffff").png();
  const ok = analyseVisual(shotStore([onGradient], [dark]));
  const okPixels = ok.checks.find((c) => c.id === "states.hover-pixels");
  assert.equal(okPixels.status, "pass", okPixels.measured);
  assert.ok(okPixels.values.lowest > 9, `white on deep blue: ${okPixels.values.lowest}`);
  assert.equal(ok.checks.find((c) => c.id === "states.hover-contrast").severity, "low", "the computed check can't read a gradient and leaves it to the screenshot");
  const fading = canvas(80, 32).gradient(0, 0, 80, 32, "#ffffff", "#1d4ed8").glyphs(12, 10, 68, 22, "#ffffff").png();
  const bad = stateCheck(shotStore([onGradient], [fading]), "states.hover-pixels");
  assert.equal(bad.status, "fail");
  assert.ok(bad.offenders[0].ratio < 1.5, `the worst spot, over the white end: ${bad.offenders[0].ratio}`);
  assert.equal(bad.severity, "critical");
});

test("states.hover-pixels: a good button passes; a missing screenshot, one of another size, or one that can't be decoded measures nothing", () => {
  const good = stateCheck(shotStore([hovered([textInk()])], [GOOD()]), "states.hover-pixels");
  assert.deepEqual([good.status, good.offenders, good.values.lowest], ["pass", [], 21]);
  const missing = stateCheck(shotStore([hovered([textInk()])], [null]), "states.hover-pixels");
  assert.deepEqual([missing.status, missing.severity, missing.offenders[0].value], ["warn", "high", "no screenshot"]);
  const wrong = stateCheck(shotStore([hovered([textInk()])], [canvas(120, 40, "#000000").png()]), "states.hover-pixels");
  assert.deepEqual([wrong.status, wrong.offenders[0].value], ["warn", "unmeasured"]);
  assert.match(wrong.offenders[0].reason, /the screenshot is 120x40 px, and the element recorded is 80x32 device px .* it isn't a screenshot of that element alone/);
  const broken = stateCheck(shotStore([hovered([textInk()])], [Buffer.from("nope")]), "states.hover-pixels");
  assert.match(broken.offenders[0].reason, /the screenshot can't be decoded: not a PNG file/);
  // At 2x the screenshot has twice the pixels; a pixel or two of rounding is the same element.
  assert.equal(shotSizeProblem({ width: 161, height: 64 }, { ...SHOT, dpr: 2 }), null);
  assert.match(shotSizeProblem({ width: 80, height: 32 }, { ...SHOT, dpr: 2 }), /isn't a screenshot of that element alone/);
  // Rounded corners show the page behind them: a dark pill on white with white text passes.
  const pill = canvas(80, 32, "#ffffff").fill(16, 0, 64, 32, "#111111").fill(4, 4, 76, 28, "#111111").glyphs(12, 10, 68, 22, "#ffffff").png();
  assert.equal(analyseShot(pill, hovered([textInk()], { shot: { ...SHOT, radius: 16 } }), DEFAULT_OPTIONS, () => false).worst.noInk, false);
});

test("color-mix() and light-dark() are read, so a modern colour isn't an unknown", () => {
  const mix = parseColor("color-mix(in srgb, red 50%, blue)");
  assert.deepEqual([mix.r.toFixed(1), mix.g, mix.b.toFixed(1), mix.a], ["127.5", 0, "127.5", 1]);
  assert.deepEqual(toHex(parseColor("color-mix(in srgb, #000 25%, #fff)")), "#bfbfbf");
  assert.equal(parseColor("color-mix(in srgb, red 30%, blue 30%)").a.toFixed(2), "0.60", "a sum under 100% scales the alpha");
  assert.equal(toHex(parseColor("color-mix(in oklab, white, black)")), "#636363");
  assert.equal(parseColor("color-mix(in oklch, red, blue)"), null, "hue spaces aren't read");
  assert.deepEqual(parseColor("light-dark(#ffffff, #000000)"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor("light-dark(#ffffff, #000000)", { dark: true }), { r: 0, g: 0, b: 0, a: 1 });
  assert.equal(inkContrast(ink({ color: "light-dark(#000, #fff)", background: WHITE_BG })).ratio, 21);
});

test("a11y.keyboard: an element clickable only by cursor: pointer fails high; buttons, links and hidden ones don't", () => {
  const data = collection({ interactive: [target({ selector: "div.card", tag: "div", pointerOnly: true, focusable: false }), target(), target({ selector: "div.ghost", tag: "div", pointerOnly: true, hiddenVisually: true })] });
  const check = run(data, "a11y.keyboard");
  assert.deepEqual([check.status, check.severity, check.category, check.offenders.map((o) => o.selector)], ["fail", "high", "accessibility", ["div.card"]]);
  assert.equal(run(collection({ interactive: [target()] }), "a11y.keyboard").status, "pass");
});

test("hoverGaps: a revealed control recorded while still hidden, a hidden control recorded instead of its stand-in, and a missing screenshot are gaps", () => {
  const s = states([
    stateEl({ order: 0, selector: "tr > button.delete", hidden: "revealed", revealer: "tr.row" }),
    stateEl({ order: 1, selector: "label > input.sr-only", hidden: "proxy", proxy: "label.toggle" }),
    stateEl({ order: 2, selector: "button.save" }),
  ]);
  const records = [
    hovered([], { order: 0, selector: "tr > button.delete", visible: false }),
    hovered([], { order: 1, selector: "label > input.sr-only", via: "hidden" }),
    hovered([], { order: 2, selector: "button.save" }),
  ];
  const gaps = hoverGaps(s, [shotStore(records, [GOOD(), GOOD(), null])], { needShots: true });
  assert.deepEqual(gaps.map((g) => [g.order, g.why]), [
    [0, "still hidden when recorded; hover tr.row first, then the element itself"],
    [1, "recorded through the hidden control; hover and record its stand-in label.toggle instead"],
    [2, "no screenshot S-1_hover-1280.e2.png"],
  ]);
  assert.deepEqual(hoverGaps(s, [shotStore(records, [GOOD(), GOOD(), null])]).map((g) => g.order), [0, 1], "screenshots are checked only when asked");
});

test("inkContrast: thresholds for text, large text and icons, opacity, and unknown colours", () => {
  assert.equal(inkContrast(ink()).ratio, 21);
  assert.equal(inkContrast(ink()).required, 4.5);
  assert.equal(inkContrast(ink({ size: 19, weight: 700 })).required, 3);
  assert.equal(inkContrast(ink({ kind: "icon" })).required, 3);
  assert.equal(inkContrast(ink({ opacity: 0 })).ratio, 1);
  assert.equal(inkContrast(ink({ color: "currentcolor" })).unknown, "colour: currentcolor");
  assert.equal(inkContrast(ink({ background: { layers: [], unknown: null } }), {}, true).unknown, "background: dark canvas");
});

test("states.focus-visible: no visible change fails high; a weak indicator fails medium; the browser's ring passes; unmeasured focus isn't judged", () => {
  const none = stateCheck(states([stateEl({ focus: { ...stateEl().focus, changes: [] } }), stateEl({ order: 1, selector: "button.save:nth-of-type(2)" })]), "states.focus-visible");
  assert.deepEqual([none.status, none.severity, none.offenders.length, none.offenders[0].value, none.offenders[0].members], ["fail", "high", 1, "no visible change on focus", 1]);
  const pale = stateCheck(states([stateEl({ focus: { ...stateEl().focus, changes: [outline("rgb(230, 230, 230)")] } })]), "states.focus-visible");
  assert.deepEqual([pale.status, pale.severity, pale.offenders[0].value], ["fail", "medium", "indicator 1.25:1"]);
  assert.equal(stateCheck(states([stateEl({ focus: { ...stateEl().focus, changes: [outline("rgb(230, 230, 230)", "auto")] } })]), "states.focus-visible").status, "pass");
  const unprimed = stateCheck(states([stateEl({ focus: { ...stateEl().focus, focusVisible: false, changes: [] } })]), "states.focus-visible");
  assert.equal(unprimed.status, "pass");
  assert.match(unprimed.measured, /1 not matching :focus-visible \(not judged\)/);
  // A pseudo-element that appears but paints nothing is no indicator.
  const empty = { content: '""', outline: "none", "box-shadow": "none", "border-top": "none", "border-right": "none", "border-bottom": "none", "border-left": "none", "background-color": "transparent", "background-image": "none", opacity: "1" };
  const ghost = { ...stateEl().focus, changes: [{ part: "::after", property: "content", before: "none", after: '""' }], parts: { "::after": { before: { content: "none" }, after: empty } } };
  assert.equal(stateCheck(states([stateEl({ focus: ghost })]), "states.focus-visible").offenders[0].value, "no visible change on focus");
  // A pseudo-element overlay of 12% black over a white control: it shows, but under 3:1.
  const overlay = { ...empty, "background-color": "rgb(0, 0, 0)", opacity: "0.12" };
  const ripple = { ...stateEl().focus, own: WHITE_BG, changes: [{ part: "::before", property: "opacity", before: "0", after: "0.12" }], parts: { "::before": { before: { ...overlay, opacity: "0" }, after: overlay } } };
  const weak = stateCheck(states([stateEl({ focus: ripple })]), "states.focus-visible");
  assert.deepEqual([weak.status, weak.offenders[0].reason], ["fail", "low-contrast"]);
});

test("indicatorContrast: outline, inset shadow, border and background changes against the colour next to them", () => {
  const focus = (changes) => ({ behind: WHITE_BG, own: BLACK, changes, parts: {} });
  assert.equal(indicatorContrast(focus([outline("rgb(0, 0, 0)")])).ratio, 21);
  assert.equal(Math.round(indicatorContrast(focus([{ part: "self", property: "box-shadow", before: "none", after: "rgb(255, 255, 255) 0px 0px 0px 2px inset" }])).ratio), 21, "an inset shadow sits on the control's own black");
  assert.equal(indicatorContrast(focus([{ part: "self", property: "border-top", before: "none", after: { width: 2, style: "solid", color: "rgb(255, 255, 255)" } }])).ratio, 1);
  assert.equal(indicatorContrast(focus([{ part: "self", property: "background-color", before: "rgb(255, 255, 255)", after: "rgb(0, 0, 0)" }])).ratio, 21);
  assert.deepEqual(indicatorContrast(focus([{ part: "self", property: "transform", before: "none", after: "scale(1.1)" }])), { ratio: null, ua: false });
  assert.equal(indicatorContrast(focus([outline("x", "auto")])).ua, true);
});

test("states.focus-contrast: text contrast while focused, with the same thresholds and severities", () => {
  const focus = (inks) => states([stateEl({ focus: { ...stateEl().focus, inks } })]);
  assert.equal(stateCheck(focus([ink()]), "states.focus-contrast").status, "pass");
  const invisible = stateCheck(focus([ink({ background: WHITE_BG })]), "states.focus-contrast");
  assert.deepEqual([invisible.status, invisible.severity, invisible.category], ["fail", "critical", "accessibility"]);
  assert.equal(stateCheck(focus([ink({ color: "rgb(130, 130, 130)", background: WHITE_BG })]), "states.focus-contrast").severity, "high");
  assert.equal(stateCheck(focus([ink({ background: { layers: [], unknown: "image" } })]), "states.focus-contrast").severity, "medium");
});

test("predicted hover and active contrast: fail from the stylesheet prediction; a real hover measurement at the same width replaces it", () => {
  const predicted = states([stateEl({ predicted: { hover: [ink({ background: WHITE_BG })], active: [ink({ color: "rgb(150, 150, 150)", background: WHITE_BG })] } })]);
  const hover = stateCheck(predicted, "states.hover-contrast-predicted");
  assert.deepEqual([hover.status, hover.severity], ["fail", "critical"]);
  const active = stateCheck(predicted, "states.active-contrast-predicted");
  assert.deepEqual([active.status, active.severity, active.offenders[0].value], ["fail", "high", "2.96:1"]);
  assert.ok(!UNDISMISSABLE_CRITICAL.includes("states.active-contrast-predicted"), "the pressed state can't be measured for real, so it may be dismissed with a reason");
  const replaced = analyseVisual([predicted, hoverStore([hovered()])]);
  const real = replaced.checks.find((c) => c.id === "states.hover-contrast-predicted");
  assert.equal(real.status, "pass");
  assert.match(real.measured, /1 more measured for real/);
  // At 375 px the prediction stays: the hover store is at 1280.
  const phone = analyseVisual([predicted, { ...predicted, viewport: { width: 375, height: 800, dpr: 2 } }, hoverStore([hovered()])]);
  const both = phone.checks.find((c) => c.id === "states.hover-contrast-predicted");
  assert.deepEqual([both.status, both.onlyAt, both.severity], ["fail", [375], "critical"]);
  assert.equal(stateCheck(states([stateEl({ predicted: { hover: [ink({ color: "color-mix(in oklch, red 50%, blue)" })], active: null } })]), "states.hover-contrast-predicted").severity, "low", "a mix in a hue space isn't read");
});

test("states.hover, states.active, states.layout-shift and states.reduced-motion", () => {
  const quiet = stateEl({ cursor: "default", rules: { hover: { self: 0, descendants: 0, properties: [], layout: [] }, active: { self: 0, descendants: 0, properties: [] }, focusVisible: { self: 0, descendants: 0, properties: [] } } });
  const hover = stateCheck(states([quiet]), "states.hover");
  assert.deepEqual([hover.status, hover.severity, hover.offenders[0].group], ["warn", "low", "button.save"]);
  assert.equal(stateCheck(states([{ ...quiet, cursor: "pointer" }]), "states.hover").status, "pass", "a pointer cursor responds");
  assert.equal(stateCheck(states([quiet]), "states.active").status, "warn");
  assert.equal(stateCheck(states([{ ...quiet, ripple: true }]), "states.active").status, "pass", "a ripple responds");
  assert.match(stateCheck(states([quiet], { sheets: { read: 1, rules: 1, unreadable: ["https://cdn.example/x.css"] } }), "states.hover").measured, /1 stylesheet couldn't be read \(cross-origin\)/);

  const shifts = stateEl({ focus: { ...stateEl().focus, layout: [{ property: "border-top-width", before: "1px", after: "3px" }] } });
  const shift = stateCheck(states([shifts]), "states.layout-shift");
  assert.deepEqual([shift.status, shift.severity, shift.offenders[0].value], ["warn", "medium", "focus changes border-top-width 1px → 3px"]);
  const bold = stateEl({ rules: { ...stateEl().rules, hover: { self: 1, descendants: 0, properties: ["font-weight"], layout: [{ property: "font-weight", value: "700", current: "400", part: "self" }] } } });
  assert.equal(stateCheck(states([bold]), "states.layout-shift").offenders[0].value, "hover sets font-weight 700 (now 400)");
  assert.equal(stateCheck(states(), "states.layout-shift").status, "pass");

  const moving = stateEl({ transition: { property: "background-color", duration: 0.2 }, reducedMotion: false });
  const motion = stateCheck(states([moving]), "states.reduced-motion");
  assert.deepEqual([motion.status, motion.severity, motion.offenders[0].value], ["warn", "low", "transition background-color 0.2s"]);
  assert.equal(stateCheck(states([{ ...moving, reducedMotion: true }]), "states.reduced-motion").status, "pass");
});

test("suggestedSeverity for the visibility and states checks", () => {
  const c = (id, status, values = {}) => ({ id, status, values });
  assert.equal(suggestedSeverity(c("visibility.occluded", "fail")), "high");
  assert.equal(suggestedSeverity(c("visibility.clipped", "warn")), "medium");
  assert.equal(suggestedSeverity(c("states.focus-visible", "fail", { noIndicator: 1 })), "high");
  assert.equal(suggestedSeverity(c("states.focus-visible", "fail", { noIndicator: 0 })), "medium");
  assert.equal(suggestedSeverity(c("states.hover-contrast", "fail", { critical: 1, failures: 1 })), "critical");
  assert.equal(suggestedSeverity(c("states.focus-contrast", "fail", { critical: 0, failures: 1 })), "high");
  assert.equal(suggestedSeverity(c("states.hover-contrast", "warn", { notHovered: 1 })), "medium");
  assert.equal(suggestedSeverity(c("states.hover-contrast", "warn", { deferred: 1 })), "low");
  assert.equal(suggestedSeverity(c("states.hover-contrast", "fail", { critical: 0, failures: 0, noInk: 1 })), "high");
  assert.equal(suggestedSeverity(c("states.focus-contrast", "warn", { unknown: 1 })), "medium");
  assert.equal(suggestedSeverity(c("states.hover-pixels", "fail", { critical: 1 })), "critical");
  assert.equal(suggestedSeverity(c("states.hover-pixels", "warn", { critical: 0, unmeasured: 1 })), "high");
  assert.equal(suggestedSeverity(c("a11y.keyboard", "fail")), "high");
  assert.equal(suggestedSeverity(c("states.active-contrast-predicted", "warn", { unknown: 1 })), "low");
  assert.equal(suggestedSeverity(c("states.layout-shift", "warn")), "medium");
  assert.equal(suggestedSeverity(c("states.hover", "warn")), "low");
  assert.equal(suggestedSeverity(c("states.reduced-motion", "warn")), "low");
});

test("hoverGaps and stateGroups: elements matched by selector; groups joined across collections", () => {
  const s = states([stateEl(), stateEl({ order: 3, selector: "a.more", group: "a.more" }), stateEl({ order: 4, selector: "a.next", group: "a" })]);
  // The order an element had in the states run doesn't matter: a hover that inserted an element
  // before it moved its order, and the record still names it by its states-run selector.
  const gaps = hoverGaps(s, [hoverStore([hovered(), hovered([], { order: 5, selector: "a.more" }), hovered([], { order: 3, selector: "a.other" }), hovered([], { order: 4, selector: "a.next", hovered: false })])]);
  assert.deepEqual(gaps.map((g) => [g.order, g.why]), [[4, "recorded without the pointer on it"]]);
  assert.deepEqual(hoverGaps(s, []).map((g) => g.why), ["not recorded", "not recorded", "not recorded"]);
  const groups = stateGroups([
    { groups: [{ key: "button.save", tag: "button", count: 2, members: ["a > button.save", "b > button.save"] }] },
    { groups: [{ key: "button.save", tag: "button", count: 1, members: ["a > button.save"] }, { key: "a", tag: "a", count: 1, members: ["nav > a"] }] },
  ]);
  assert.deepEqual([...groups.keys()], ["button.save", "a"]);
  assert.deepEqual([groups.get("button.save").count, [...groups.get("button.save").members]], [2, ["a > button.save", "b > button.save"]]);
  // A group lists ten members; an eleventh element of it is a member too.
  const many = Array.from({ length: 11 }, (_, i) => ({ selector: `li:nth-of-type(${i + 1}) > a`, group: "a" }));
  const big = stateGroups([{ groups: [{ key: "a", tag: "a", count: 11, members: many.slice(0, 10).map((e) => e.selector) }], elements: many }]);
  assert.ok(big.get("a").members.has("li:nth-of-type(11) > a"));
});

test("analyseVisual reads states and hover files alone or with audits, and checks their kind and version", () => {
  assert.equal(analyseVisual(states()).checks.length, 8);
  assert.deepEqual(analyseVisual(hoverStore([])).checks.map((c) => c.id), ["states.hover-contrast", "states.hover-pixels"]);
  assert.throws(() => analyseVisual({ ...states(), version: 1 }), /angular-kit\/visual-states version 1 is not 2/);
  assert.throws(() => analyseVisual({ ...hoverStore([]), entries: undefined }), /hover collection has no entries list/);
  assert.throws(() => analyseVisual({ kind: "x" }), /not a visual-audit collection \(expected kind "angular-kit\/visual-audit" from lib\/visual-audit-page\.js, or "angular-kit\/visual-states" or "angular-kit\/visual-hover"/);
  const md = formatReport(analyseVisual([collection(), states(), hoverStore([hovered([ink({ background: WHITE_BG })])])]));
  assert.match(md, /States: 1280×800\nHover: 1280px \(1 elements\)/);
  assert.match(md, /### FAIL states\.hover-contrast: Text contrast while hovered \(1\.4\.3, 1\.4\.11\) \(suggested severity: critical\)/);
});

// ---------- the state probe against a fake DOM ----------

// An element the state probe can focus and match: `selectors` are the selectors a fake
// querySelectorAll finds it by, `focusStyle` the styles it takes while focused, `hoverStyle`
// those while it is in the page's hover chain.
class ProbeElement extends FakeElement {
  constructor(tag, options = {}, kids = []) {
    super(tag, options, kids);
    const base = this.css;
    delete this.css;
    this.selectors = options.selectors || [];
    this.inline = options.inline || null;
    Object.defineProperty(this, "css", {
      get: () => ({ ...base, ...(this.page?.hovered.includes(this) ? options.hoverStyle : {}), ...(this.page?.active === this ? options.focusStyle : {}) }),
    });
    // ::before and ::after styles, and those while the element is hovered.
    this.pseudoCss = (pseudo) => ({ ...(options.pseudo?.[pseudo] || {}), ...(this.page?.hovered.includes(this) ? options.hoverPseudo?.[pseudo] : {}) });
  }
  get style() {
    const inline = this.inline;
    return inline ? { getPropertyValue: (name) => inline[name] ?? "", getPropertyPriority: () => "" } : undefined;
  }
  matches(selector) {
    if (selector === ":focus-visible") return this.page.active === this && this.page.keyboard;
    return this.selectors.includes(selector);
  }
  focus() {
    this.page.active = this;
  }
  blur() {
    if (this.page.active === this) this.page.active = null;
  }
}
const pel = (tag, options, ...kids) => new ProbeElement(tag, options, kids);
const decl = (values) => Object.assign(Object.keys(values), { getPropertyValue: (name) => values[name] ?? "" });

function probePage(body, sheets) {
  const page = fakePage(body, { custom: { "--color-white": "rgb(255, 255, 255)" } });
  const state = { active: null, keyboard: true, hovered: [], queried: [] };
  const all = [];
  const walk = (node) => {
    all.push(node);
    node.page = state;
    node.children.forEach(walk);
  };
  walk(page.document.documentElement);
  page.document.styleSheets = sheets;
  page.document.querySelectorAll = (selector) => {
    state.queried.push(selector);
    if (selector === ":hover") return state.hovered;
    return all.filter((n) => (n.selectors || []).includes(selector));
  };
  Object.defineProperty(page.document, "activeElement", { get: () => state.active || body });
  const style = page.getComputedStyle;
  page.getComputedStyle = (element, pseudo) =>
    pseudo ? { getPropertyValue: (name) => (element.pseudoCss ? element.pseudoCss(pseudo)[name] : undefined) ?? (name === "content" ? "none" : "") } : style(element);
  return { page, state };
}
// Evaluates the state probe the way chrome-devtools-mcp does, as runCollector does the collector.
function runStates(page, ...args) {
  const source = statesSource().trimEnd().replace(/;$/, "");
  const factory = new Function("document", "window", "location", "getComputedStyle", `return (\n${source}\n);`);
  return JSON.parse(JSON.stringify(factory(page.document, page.window, page.location, page.getComputedStyle)(...args)));
}

test("the state probe file is one function expression that evaluate_script can run, and loads nothing", () => {
  assert.equal(statesSource(), readFileSync(STATES_PATH, "utf8"));
  const source = statesSource().trimEnd().replace(/;$/, "");
  const fn = new Function(`return (\n${source}\n);`)();
  assert.equal(typeof fn, "function");
  assert.equal(fn.length, 1);
  assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|import\(|setTimeout|setInterval|Math\.random|Date\.now|performance\.now)\b/);
  assert.doesNotMatch(source, /\.(setAttribute|removeAttribute|appendChild|removeChild|insertBefore|click)\(|\.innerHTML\s*=|\.style\.\w+\s*=/);
});

// A Tailwind v4 style sheet: utilities in a layer, hover variants nested and inside
// @media (hover: hover), and a cross-origin sheet the browser won't let scripts read.
const tailwindSheets = () => [
  {
    cssRules: [
      {
        name: "utilities",
        cssRules: [
          { selectorText: ".btn", style: decl({ color: "rgb(255, 255, 255)" }), cssRules: [] },
          {
            selectorText: ".hover\\:text-white",
            style: decl({}),
            cssRules: [{ selectorText: "&:hover", style: decl({}), cssRules: [{ media: { mediaText: "(hover: hover)" }, cssRules: [{ style: decl({ color: "var(--color-white)" }) }] }] }],
          },
          { media: { mediaText: "(hover: hover)" }, cssRules: [{ selectorText: ".hover\\:bg-white:hover", style: decl({ "background-color": "rgb(255, 255, 255)" }) }] },
          { selectorText: ".btn:active", style: decl({ "background-color": "rgb(200, 200, 200)" }) },
          { selectorText: ".btn:not(:hover)", style: decl({ opacity: "1" }) },
          { selectorText: ".card:hover .title, :hover > .icon::after", style: decl({ color: "red" }) },
          { selectorText: ".btn:hover", style: decl({ "font-weight": "700" }) },
          { media: { mediaText: "(prefers-reduced-motion: reduce)" }, cssRules: [{ selectorText: ".btn", style: decl({ "transition-duration": "0s" }) }] },
        ],
      },
    ],
  },
  {
    href: "https://fonts.example/x.css",
    get cssRules() {
      throw new Error("cross-origin");
    },
  },
];

function probeSample() {
  const label = el("span", { rect: [20, 20, 40, 20] }, "Save");
  const save = pel(
    "button",
    {
      attrs: { class: "btn" },
      selectors: [".btn", ".hover\\:text-white", ".hover\\:bg-white", ".btn:not(:hover)"],
      style: { "background-color": "rgb(0, 0, 0)", color: "rgb(255, 255, 255)", "font-weight": "400", "transition-property": "background-color", "transition-duration": "0.2s", cursor: "pointer" },
      focusStyle: { "outline-style": "solid", "outline-width": "2px", "outline-color": "rgb(0, 0, 0)", "outline-offset": "2px" },
      hoverStyle: { "background-color": "rgb(255, 255, 255)" },
      rect: [10, 10, 80, 32],
      props: { tabIndex: 0 },
    },
    label,
  );
  const plain = pel("a", { attrs: { href: "/x", class: "plain" }, rect: [10, 60, 60, 20], props: { tabIndex: 0 } }, "Plain");
  const off = pel("button", { attrs: { class: "off" }, rect: [10, 100, 60, 20], props: { tabIndex: 0, disabled: true } }, "Off");
  const ghost = pel("button", { attrs: { class: "ghost" }, style: { opacity: "0" }, rect: [10, 130, 60, 20], props: { tabIndex: 0 } }, "Ghost");
  const body = el("body", { style: { "background-color": "rgb(255, 255, 255)" }, rect: [0, 0, 1280, 800] }, off, ghost, save, plain);
  return { body, save, plain, label };
}

test("the state probe reads Tailwind v4 rules (layers, nesting, @media (hover: hover)), strips the states and predicts hover colours", () => {
  const { body, save } = probeSample();
  const { page, state } = probePage(body, tailwindSheets());
  state.active = save; // the real Tab focused the button
  const data = runStates(page);
  assert.equal(data.kind, STATES_KIND);
  assert.deepEqual(data.primed, { selector: "button.btn:nth-of-type(3)", focusVisible: true });
  assert.deepEqual(data.sheets.unreadable, ["https://fonts.example/x.css"]);
  for (const selector of [".hover\\:text-white", ".hover\\:bg-white", ".btn", ".card .title", "* > .icon"]) assert.ok(state.queried.includes(selector), `queried ${selector}: ${state.queried.join(" | ")}`);
  assert.ok(!state.queried.some((q) => q.includes(":hover") && q !== ".btn:not(:hover)" && q !== ":hover"), "only :not(:hover) keeps its :hover");
  assert.deepEqual(data.elements.map((e) => [e.order, e.selector, e.group]), [
    [2, "button.btn:nth-of-type(3)", "button.btn"],
    [3, "a.plain", "a.plain"],
  ], "disabled and invisible controls are counted in the order but not listed");
  const [btn, plain] = data.elements;
  assert.deepEqual([btn.rules.hover.self, btn.rules.active.self], [3, 1]);
  assert.deepEqual(btn.rules.hover.layout, [{ property: "font-weight", value: "700", current: "400", part: "self" }]);
  assert.equal(btn.reducedMotion, true, "a prefers-reduced-motion rule matches it");
  const WHITE_LAYER = { bg: "rgb(255, 255, 255)" };
  assert.deepEqual(btn.predicted.hover.map((i) => [i.selector, i.color, i.stack]), [["button.btn:nth-of-type(3) > span", "rgb(255, 255, 255)", [WHITE_LAYER, WHITE_LAYER]]]);
  assert.deepEqual(btn.predicted.active[0].stack, [{ bg: "rgb(200, 200, 200)" }, WHITE_LAYER]);
  assert.equal(plain.predicted.hover, null, "no rule applies");
  assert.deepEqual(data.groups.map((g) => [g.key, g.count, g.members]), [["button.btn", 1, ["button.btn:nth-of-type(3)"]], ["a.plain", 1, ["a.plain"]]]);
  // Focus measured for real: the outline appears; focus goes back to the button.
  assert.deepEqual(btn.focus.changes.map((c) => [c.part, c.property]), [["self", "outline"]]);
  assert.equal(btn.focus.focusVisible, true);
  assert.deepEqual(plain.focus.changes, []);
  assert.equal(state.active, save);
  const result = analyseVisual(data);
  assert.equal(result.checks.find((c) => c.id === "states.hover-contrast-predicted").severity, "critical", "white on white, predicted");
  assert.equal(result.checks.find((c) => c.id === "states.focus-visible").offenders[0].group, "a.plain");
});

test("the state probe's hover record: the hovered element's real colours, kept in a store per width across calls and matched by selector", () => {
  const { body, save, plain, label } = probeSample();
  const { page, state } = probePage(body, []);
  runStates(page); // a states run starts a fresh store
  state.hovered = [body, save, label];
  // Through the label inside the button: recorded, but the screenshot would be of the label,
  // so it counts as no measurement of the button.
  const through = runStates(page, label);
  assert.deepEqual([through.targetIs, through.entries[0].through], ["descendant", "button.btn:nth-of-type(3) > span"]);
  assert.match(hoverGaps(runStates(page), [through])[0].why, /^recorded through button\.btn:nth-of-type\(3\) > span; hover, record and screenshot it by its own uid/);
  const first = runStates(page, save);
  assert.equal(first.kind, HOVER_KIND);
  assert.deepEqual(first.entries.map((e) => [e.order, e.selector, e.hovered, e.hoveredSelector]), [[2, "button.btn:nth-of-type(3)", true, "button.btn:nth-of-type(3) > span"]], "the later record of the same element replaces the first");
  assert.deepEqual(first.entries[0].inks.map((i) => [i.color, i.stack]), [["rgb(255, 255, 255)", [{ bg: "rgb(255, 255, 255)" }, { bg: "rgb(255, 255, 255)" }]]]);
  assert.deepEqual([first.targetIs, first.target, first.entries[0].shot], ["element", 2, { rect: [10, 10, 80, 32], dpr: 1, border: [0, 0, 0, 0], padding: [0, 0, 0, 0], radius: 0 }]);
  assert.deepEqual(first.entries[0].inks[0].rect, [20, 20, 40, 20], "the text's own box (the fake DOM's range gives the span's)");
  state.hovered = [body];
  const second = runStates(page, plain);
  assert.deepEqual(second.entries.map((e) => [e.order, e.hovered]), [[2, true], [3, false]], "the store keeps the first; the link wasn't under the pointer");
  const check = analyseVisual(second).checks.find((c) => c.id === "states.hover-contrast");
  assert.deepEqual([check.status, check.severity], ["fail", "critical"]);
  const statesData = runStates(page);
  assert.deepEqual(hoverGaps(statesData, [second]).map((g) => [g.order, g.why]), [[3, "recorded without the pointer on it"]]);
  assert.deepEqual(runStates(page, plain).entries.map((e) => e.order), [3], "the states run emptied the store");
  state.hovered = [body, save, label];
  page.window.innerWidth = 375;
  const phone = runStates(page, save);
  assert.deepEqual([phone.viewport.width, phone.entries.map((e) => e.order)], [375, [2]], "another width starts its own store");
});

const sheet = (...rules) => [{ cssRules: rules.map(([selectorText, values]) => ({ selectorText, style: decl(values) })) }];
const WHITE_RGB = "rgb(255, 255, 255)";
const BLACK_RGB = "rgb(0, 0, 0)";

test("the state probe names every element by a unique path: twin components deeper than four levels, a repeated id", () => {
  const card = (n) =>
    el("section", { rect: [0, n * 100, 400, 90] }, el("div", { attrs: { class: "wrap" }, rect: [0, n * 100, 400, 90] }, el("app-card", { rect: [0, n * 100, 400, 90] }, pel("button", { attrs: { class: "save" }, rect: [10, n * 100 + 10, 80, 32], props: { tabIndex: 0 } }, "Save"))));
  const dupA = pel("button", { attrs: { id: "go" }, rect: [500, 10, 60, 30], props: { tabIndex: 0 } }, "Go");
  const dupB = pel("button", { attrs: { id: "go" }, rect: [500, 60, 60, 30], props: { tabIndex: 0 } }, "Go too");
  const body = el("body", { style: { "background-color": WHITE_RGB }, rect: [0, 0, 1280, 800] }, card(0), card(1), el("div", { rect: [500, 0, 100, 100] }, dupA, dupB));
  const { page, state } = probePage(body, []);
  state.active = dupA;
  const data = runStates(page);
  const selectors = data.elements.map((e) => e.selector);
  assert.deepEqual(selectors, [
    "section:nth-of-type(1) > div.wrap > app-card > button.save",
    "section:nth-of-type(2) > div.wrap > app-card > button.save",
    "#go",
    "div > button:nth-of-type(2)",
  ]);
  assert.equal(new Set(selectors).size, selectors.length, "no selector names two elements");
});

test("the state probe lists hover-revealed controls with their revealer, hidden native controls with their stand-in, and pointer-only clickables", () => {
  const del = pel("button", { attrs: { class: "delete" }, selectors: [".row .delete"], style: { opacity: "0", "background-color": WHITE_RGB, color: WHITE_RGB }, hoverStyle: { opacity: "1" }, rect: [300, 12, 60, 24], props: { tabIndex: 0 } }, "Delete");
  const row = pel("div", { attrs: { class: "row" }, selectors: [".row"], rect: [0, 0, 400, 48] }, el("span", { rect: [8, 12, 100, 24] }, "Item"), del);
  const srInput = pel("input", { attrs: { type: "checkbox", class: "sr-only" }, style: { position: "absolute", clip: "rect(0px, 0px, 0px, 0px)" }, rect: [0, 60, 1, 1], props: { tabIndex: 0 } });
  const toggle = el("label", { attrs: { class: "toggle" }, rect: [0, 60, 120, 24] }, srInput, el("span", { rect: [30, 60, 60, 24] }, "Wi-Fi"));
  srInput.labels = [toggle];
  const matInput = pel("input", { attrs: { type: "checkbox", class: "native" }, style: { opacity: "0" }, rect: [0, 100, 40, 40], props: { tabIndex: 0 } });
  const mat = el("div", { attrs: { class: "mdc-checkbox" }, rect: [0, 100, 40, 40] }, matInput, el("div", { attrs: { class: "box" }, rect: [11, 111, 18, 18] }));
  const card = pel("div", { attrs: { class: "card" }, style: { cursor: "pointer" }, rect: [0, 160, 300, 80] }, "Open the report");
  const tile = pel("div", { attrs: { class: "tile" }, style: { cursor: "pointer" }, rect: [0, 260, 300, 80] }, pel("a", { attrs: { href: "/t" }, rect: [10, 270, 60, 20], props: { tabIndex: 0 } }, "Tile"));
  const body = el("body", { style: { "background-color": WHITE_RGB }, rect: [0, 0, 1280, 800] }, row, toggle, mat, card, tile);
  const { page, state } = probePage(body, sheet([".row:hover .delete", { opacity: "1" }]));
  state.active = card;
  const data = runStates(page);
  const byClass = Object.fromEntries(data.elements.map((e) => [e.group, e]));
  assert.deepEqual(data.elements.map((e) => [e.selector, e.hidden, e.proxy ?? e.revealer ?? null, Boolean(e.pointerOnly)]), [
    ["div.row:nth-of-type(1) > button.delete", "revealed", "div.row:nth-of-type(1)", false],
    ["label.toggle > input.sr-only", "proxy", "label.toggle", false],
    ["div.mdc-checkbox:nth-of-type(2) > input.native", "proxy", "div.mdc-checkbox:nth-of-type(2) > input.native", false],
    ["div.card:nth-of-type(3)", null, null, true],
    ["div.tile:nth-of-type(4) > a", null, null, false],
  ], "the tile has a link inside, so the link is the control");
  assert.equal(byClass["div.card"].focus, null, "a pointer-only clickable takes no keyboard focus, so it isn't focused");
  // The pointer on the row but not on the button: no measurement of it yet.
  runStates(page);
  state.hovered = [body, row];
  const early = runStates(page, del);
  assert.deepEqual(hoverGaps(data, [early]).map((g) => g.why), ["recorded without the pointer on it", "not recorded", "not recorded", "not recorded", "not recorded"]);
  assert.equal(early.entries[0].visible, false);
  state.hovered = [body, row, del];
  const revealed = runStates(page, del);
  assert.equal(revealed.entries[0].visible, true);
  // The sr-only checkbox is hovered and recorded through its label; through the input itself it's refused.
  state.hovered = [body, toggle];
  assert.equal(runStates(page, srInput).targetIs, "hidden");
  const viaLabel = runStates(page, toggle);
  assert.deepEqual([viaLabel.targetIs, viaLabel.targetSelector], ["proxy", "label.toggle > input.sr-only"]);
  assert.deepEqual(viaLabel.entries.find((e) => e.selector === "label.toggle > input.sr-only").shot.rect, [0, 60, 120, 24], "the screenshot is of the label");
  state.hovered = [body, mat, matInput];
  const inPlace = runStates(page, matInput);
  assert.deepEqual([inPlace.targetIs, inPlace.entries.find((e) => e.selector.includes("native")).visible], ["element", true], "a native control under opacity 0 is hovered in place");
  // The pointer-only clickable fails a11y.keyboard in the page collection.
  const collected = runCollector(page);
  assert.deepEqual(collected.interactive.filter((t) => t.pointerOnly).map((t) => t.selector), ["div.card:nth-of-type(3)"]);
  assert.deepEqual(analyseVisual(collected).checks.find((c) => c.id === "a11y.keyboard").offenders.map((o) => o.selector), ["div.card:nth-of-type(3)"]);
});

test("the state probe collects a page with more elements than a batch in batches, and a hover keeps the name an element had in the states run", () => {
  const buttons = Array.from({ length: 305 }, (_, i) => pel("button", { rect: [0, i * 2, 40, 2], props: { tabIndex: 0 } }, `B${i}`));
  const body = el("body", { style: { "background-color": WHITE_RGB }, rect: [0, 0, 1280, 800] }, ...buttons);
  const { page, state } = probePage(body, []);
  state.active = buttons[0];
  const first = runStates(page);
  assert.deepEqual([first.elements.length, first.batch], [300, { index: 0, from: 0, to: 300, total: 305, size: 300, next: 300 }]);
  state.hovered = [body, buttons[302]];
  runStates(page, buttons[302]);
  const second = runStates(page);
  assert.deepEqual([second.elements.map((e) => e.order), second.batch.next], [[300, 301, 302, 303, 304], null]);
  assert.equal(runStates(page, buttons[302]).entries.length, 1, "the second batch keeps the hover store");
  assert.equal(runStates(page).batch.from, 0, "after the last batch, the next run starts again");
  // A hover that inserts an element before the button moves its order and :nth-of-type; the
  // record names it as the states run did.
  const inserted = pel("button", { rect: [0, 0, 1, 1], props: { tabIndex: 0 } }, "Tip");
  inserted.parentElement = body;
  inserted.parentNode = body;
  inserted.page = state;
  body.children.unshift(inserted);
  body.childNodes.unshift(inserted);
  state.hovered = [body, buttons[0]];
  const moved = runStates(page, buttons[0]);
  const record = moved.entries.find((e) => e.now.order === 1);
  assert.deepEqual([record.order, record.selector, record.now.selector], [0, "button:nth-of-type(1)", "button:nth-of-type(2)"]);
});

test("the state probe predicts with the cascade: specificity, !important, inline styles; stroke icons; ::before colours and fills", () => {
  const a = pel("button", { attrs: { class: "a x" }, selectors: [".a", "body .a.x"], style: { "background-color": WHITE_RGB, color: BLACK_RGB }, rect: [0, 0, 80, 32], props: { tabIndex: 0 } }, "Spec");
  const b = pel("button", { attrs: { class: "b y z" }, selectors: [".b", ".b.y.z"], style: { "background-color": WHITE_RGB, color: BLACK_RGB }, rect: [0, 40, 80, 32], props: { tabIndex: 0 } }, "Important");
  const c = pel("button", { attrs: { class: "c" }, selectors: [".c"], inline: { color: BLACK_RGB }, style: { "background-color": WHITE_RGB, color: BLACK_RGB }, rect: [0, 80, 80, 32], props: { tabIndex: 0 } }, "Inline");
  const path = pel("path", { selectors: [".d path"], style: { fill: "none", stroke: BLACK_RGB, color: BLACK_RGB }, rect: [4, 124, 16, 16] });
  const d = pel("button", { attrs: { class: "d", "aria-label": "Close" }, selectors: [".d"], style: { "background-color": WHITE_RGB, color: BLACK_RGB }, rect: [0, 120, 32, 32], props: { tabIndex: 0 } }, el("svg", { rect: [4, 124, 16, 16] }, path));
  const icon = pel("i", { attrs: { class: "fa" }, selectors: [".icon i"], style: { color: BLACK_RGB }, pseudo: { "::before": { content: '"\uf1f8"', "font-family": '"Font Awesome 6 Free"', color: BLACK_RGB } }, rect: [4, 164, 16, 16] });
  const e = pel("button", { attrs: { class: "icon", "aria-label": "Delete" }, selectors: [".icon"], style: { "background-color": WHITE_RGB, color: BLACK_RGB }, rect: [0, 160, 32, 32], props: { tabIndex: 0 } }, icon);
  const f = pel("button", { attrs: { class: "fill" }, selectors: [".fill"], style: { "background-color": "rgb(29, 78, 216)", color: WHITE_RGB }, rect: [0, 200, 80, 32], props: { tabIndex: 0 } }, "Slide");
  const body = el("body", { style: { "background-color": WHITE_RGB }, rect: [0, 0, 1280, 800] }, a, b, c, d, e, f);
  const sheets = sheet(
    [".a:hover", { color: WHITE_RGB }],
    ["body .a.x", { color: BLACK_RGB }],
    [".b:hover", { color: `${WHITE_RGB} !important` }],
    [".b.y.z", { color: BLACK_RGB }],
    [".c:hover", { color: WHITE_RGB }],
    [".d:hover path", { stroke: WHITE_RGB }],
    [".icon:hover i::before", { color: WHITE_RGB }],
    [".fill:hover::before", { "background-color": WHITE_RGB }],
  );
  const { page, state } = probePage(body, sheets);
  state.active = a;
  const data = runStates(page);
  const by = Object.fromEntries(data.elements.map((x) => [x.group.split(".")[1] || x.group, x]));
  assert.equal(by.a.predicted.hover, null, "body .a.x (0,2,1) beats .a:hover (0,2,0): no change on hover");
  assert.equal(by.b.predicted.hover[0].color, WHITE_RGB, "!important wins over a more specific rule");
  assert.equal(by.c.predicted.hover, null, "the inline style beats a normal :hover rule");
  assert.deepEqual(by.d.predicted.hover.map((i) => [i.kind, i.color]), [["icon", WHITE_RGB]], "a line icon's stroke is predicted");
  assert.deepEqual(by.icon.predicted.hover.map((i) => [i.kind, i.pseudo, i.color]), [["icon", "before", WHITE_RGB]], "a ::before glyph's colour is predicted");
  assert.deepEqual(by.fill.predicted.hover[0].paints, ["::before fill on hover"]);
  const result = analyseVisual(data);
  const predicted = result.checks.find((x) => x.id === "states.hover-contrast-predicted");
  assert.deepEqual(predicted.offenders.filter((o) => o.ratio !== undefined).map((o) => o.selector), ["button.b.y:nth-of-type(2)", "button.d:nth-of-type(4)", "button.icon:nth-of-type(5)"]);
  assert.ok(predicted.offenders.some((o) => o.selector === "button.fill:nth-of-type(6)" && o.value === "check the screenshot"), "a ::before fill leaves the prediction to the screenshot");
});

test("the state probe's hover record: an icon-font glyph is an ink, and opacity on the button fades its background with its text (3.95:1)", () => {
  const icon = pel("i", { attrs: { class: "fa" }, style: { color: BLACK_RGB }, pseudo: { "::before": { content: '"\uf1f8"', "font-family": '"Font Awesome 6 Free"', color: BLACK_RGB } }, hoverPseudo: { "::before": { color: WHITE_RGB } }, rect: [4, 4, 16, 16] });
  const iconButton = pel("button", { attrs: { class: "icon", "aria-label": "Delete" }, style: { "background-color": WHITE_RGB }, rect: [0, 0, 24, 24], props: { tabIndex: 0 } }, icon);
  const half = pel("button", { attrs: { class: "half" }, style: { "background-color": BLACK_RGB, color: WHITE_RGB, opacity: "0.5" }, rect: [0, 40, 80, 32], props: { tabIndex: 0 } }, "Half");
  const body = el("body", { style: { "background-color": WHITE_RGB }, rect: [0, 0, 1280, 800] }, iconButton, half);
  const { page, state } = probePage(body, []);
  runStates(page);
  state.hovered = [body, iconButton, icon];
  const first = runStates(page, iconButton);
  const glyph = first.entries[0];
  assert.deepEqual([glyph.content.icon, glyph.content.pseudo, glyph.inks.map((i) => [i.kind, i.pseudo, i.color])], [true, true, [["icon", "before", WHITE_RGB]]]);
  assert.equal(analyseVisual(first).checks.find((c) => c.id === "states.hover-contrast").severity, "critical", "white glyph on the white button");
  state.hovered = [body, half];
  const second = runStates(page, half);
  const text = second.entries.find((e) => e.selector === "button.half:nth-of-type(2)").inks[0];
  assert.deepEqual(text.stack, [{ bg: BLACK_RGB, opacity: 0.5 }, { bg: WHITE_RGB }]);
  assert.equal(inkContrast(text).ratio.toFixed(2), "3.95");
});
